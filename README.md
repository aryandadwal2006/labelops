# LabelOps

A small human-in-the-loop annotation app for response labeling, pairwise preference collection, review, and preference dataset export.

## Run

```bash
docker compose up --build
```

Open `http://localhost:5173`. The API is available at `http://localhost:8000/docs`.

## Workflow

Create tasks with a prompt and two candidate responses. Assign tasks to annotators, collect a label and pairwise preference, review submissions, inspect disagreement counts, and export annotations as CSV.

## Stack

FastAPI, React, PostgreSQL, Redis, and Docker.
