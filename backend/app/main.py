import csv
import io
import json
import os
from datetime import datetime

import redis
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship, sessionmaker

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql+psycopg2://labelops:labelops@localhost:5432/labelops")
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False)
cache = redis.Redis.from_url(REDIS_URL, decode_responses=True)


class Base(DeclarativeBase):
    pass


class Task(Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    prompt: Mapped[str] = mapped_column(Text)
    response_a: Mapped[str] = mapped_column(Text)
    response_b: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(24), default="open")
    assigned_to: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    annotations: Mapped[list["Annotation"]] = relationship(back_populates="task", cascade="all, delete-orphan")


class Annotation(Base):
    __tablename__ = "annotations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id"))
    annotator: Mapped[str] = mapped_column(String(120))
    label: Mapped[str] = mapped_column(String(80))
    preference: Mapped[str] = mapped_column(String(8))
    rationale: Mapped[str] = mapped_column(Text, default="")
    score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_reviewed: Mapped[bool] = mapped_column(Boolean, default=False)
    reviewer: Mapped[str | None] = mapped_column(String(120), nullable=True)
    accepted: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    review_note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    task: Mapped[Task] = relationship(back_populates="annotations")


class TaskInput(BaseModel):
    prompt: str = Field(min_length=1)
    response_a: str = Field(min_length=1)
    response_b: str = Field(min_length=1)


class AssignmentInput(BaseModel):
    user: str = Field(min_length=1)


class AnnotationInput(BaseModel):
    annotator: str = Field(min_length=1)
    label: str = Field(min_length=1)
    preference: str
    rationale: str = ""
    score: int | None = Field(default=None, ge=1, le=5)


class ReviewInput(BaseModel):
    reviewer: str = Field(min_length=1)
    accepted: bool
    note: str = ""


app = FastAPI(title="LabelOps", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def startup():
    Base.metadata.create_all(bind=engine)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def clear_analytics():
    try:
        cache.delete("labelops:analytics")
    except redis.RedisError:
        pass


def serialize_task(task: Task):
    return {
        "id": task.id,
        "prompt": task.prompt,
        "response_a": task.response_a,
        "response_b": task.response_b,
        "status": task.status,
        "assigned_to": task.assigned_to,
        "created_at": task.created_at.isoformat(),
        "annotations": [
            {
                "id": item.id,
                "annotator": item.annotator,
                "label": item.label,
                "preference": item.preference,
                "rationale": item.rationale,
                "score": item.score,
                "is_reviewed": item.is_reviewed,
                "reviewer": item.reviewer,
                "accepted": item.accepted,
                "review_note": item.review_note,
            }
            for item in task.annotations
        ],
    }


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/tasks")
def list_tasks(db: Session = Depends(get_db)):
    tasks = db.query(Task).order_by(Task.created_at.desc()).all()
    return [serialize_task(task) for task in tasks]


@app.post("/api/tasks")
def create_task(payload: TaskInput, db: Session = Depends(get_db)):
    task = Task(**payload.model_dump())
    db.add(task)
    db.commit()
    db.refresh(task)
    try:
        cache.lpush("labelops:queue", str(task.id))
    except redis.RedisError:
        pass
    clear_analytics()
    return serialize_task(task)


@app.post("/api/tasks/{task_id}/assign")
def assign_task(task_id: int, payload: AssignmentInput, db: Session = Depends(get_db)):
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    task.assigned_to = payload.user
    if task.status == "open":
        task.status = "assigned"
    db.commit()
    db.refresh(task)
    try:
        cache.lrem("labelops:queue", 0, str(task_id))
    except redis.RedisError:
        pass
    clear_analytics()
    return serialize_task(task)


@app.post("/api/tasks/{task_id}/annotations")
def add_annotation(task_id: int, payload: AnnotationInput, db: Session = Depends(get_db)):
    if payload.preference not in {"A", "B", "tie"}:
        raise HTTPException(status_code=422, detail="Preference must be A, B, or tie")
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    annotation = Annotation(task_id=task_id, **payload.model_dump())
    db.add(annotation)
    task.status = "annotated"
    db.commit()
    db.refresh(task)
    clear_analytics()
    return serialize_task(task)


@app.post("/api/annotations/{annotation_id}/review")
def review_annotation(annotation_id: int, payload: ReviewInput, db: Session = Depends(get_db)):
    annotation = db.get(Annotation, annotation_id)
    if annotation is None:
        raise HTTPException(status_code=404, detail="Annotation not found")
    annotation.is_reviewed = True
    annotation.reviewer = payload.reviewer
    annotation.accepted = payload.accepted
    annotation.review_note = payload.note
    db.commit()
    task = db.get(Task, annotation.task_id)
    if all(item.is_reviewed for item in task.annotations):
        task.status = "reviewed"
        db.commit()
    db.refresh(task)
    clear_analytics()
    return serialize_task(task)


@app.get("/api/analytics")
def analytics(db: Session = Depends(get_db)):
    try:
        saved = cache.get("labelops:analytics")
        if saved:
            return json.loads(saved)
    except (redis.RedisError, json.JSONDecodeError):
        pass
    tasks = db.query(Task).all()
    annotations = db.query(Annotation).all()
    votes = {}
    for item in annotations:
        votes.setdefault(item.task_id, set()).add(item.preference)
    result = {
        "tasks": len(tasks),
        "annotations": len(annotations),
        "pending": sum(task.status in {"open", "assigned"} for task in tasks),
        "reviewed": sum(item.is_reviewed for item in annotations),
        "disagreements": sum(len(values) > 1 for values in votes.values()),
    }
    try:
        cache.setex("labelops:analytics", 30, json.dumps(result))
    except redis.RedisError:
        pass
    return result


@app.get("/api/export")
def export_annotations(db: Session = Depends(get_db)):
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "task_id", "prompt", "response_a", "response_b", "annotator",
        "label", "preference", "rationale", "score", "reviewer", "accepted", "review_note"
    ])
    annotations = db.query(Annotation).join(Task).order_by(Annotation.id).all()
    for item in annotations:
        writer.writerow([
            item.task_id, item.task.prompt, item.task.response_a, item.task.response_b,
            item.annotator, item.label, item.preference, item.rationale, item.score,
            item.reviewer, item.accepted, item.review_note
        ])
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=labelops-preferences.csv"},
    )
