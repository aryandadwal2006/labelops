import { useEffect, useState } from "react"

async function api(path, options = {}) {
  const response = await fetch("/api" + path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers }
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(error.detail || "Request failed")
  }
  return response.json()
}

export default function App() {
  const [tasks, setTasks] = useState([])
  const [selected, setSelected] = useState(null)
  const [stats, setStats] = useState({ tasks: 0, annotations: 0, pending: 0, reviewed: 0, disagreements: 0 })
  const [draft, setDraft] = useState({ prompt: "", response_a: "", response_b: "" })
  const [annotator, setAnnotator] = useState("annotator")
  const [reviewer, setReviewer] = useState("reviewer")
  const [label, setLabel] = useState("helpful")
  const [preference, setPreference] = useState("A")
  const [score, setScore] = useState(4)
  const [rationale, setRationale] = useState("")
  const [reviewNote, setReviewNote] = useState("")
  const [error, setError] = useState("")

  async function refresh() {
    const [items, summary] = await Promise.all([api("/tasks"), api("/analytics")])
    setTasks(items)
    setStats(summary)
    setSelected(current => items.find(item => item.id === current?.id) || items[0] || null)
  }

  useEffect(() => {
    refresh().catch(err => setError(err.message))
  }, [])

  async function createTask(event) {
    event.preventDefault()
    try {
      await api("/tasks", { method: "POST", body: JSON.stringify(draft) })
      setDraft({ prompt: "", response_a: "", response_b: "" })
      setError("")
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  async function assignTask() {
    if (!selected) return
    try {
      await api(`/tasks/${selected.id}/assign`, {
        method: "POST",
        body: JSON.stringify({ user: annotator })
      })
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  async function submitAnnotation(event) {
    event.preventDefault()
    if (!selected) return
    try {
      await api(`/tasks/${selected.id}/annotations`, {
        method: "POST",
        body: JSON.stringify({ annotator, label, preference, rationale, score: Number(score) })
      })
      setRationale("")
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  async function review(annotation, accepted) {
    try {
      await api(`/annotations/${annotation.id}/review`, {
        method: "POST",
        body: JSON.stringify({ reviewer, accepted, note: reviewNote })
      })
      setReviewNote("")
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">L</span><div><strong>labelops</strong><small>Human feedback workspace</small></div></div>
        <a className="export-link" href="/api/export">Export preferences CSV <span>↗</span></a>
      </header>

      <main className="workspace">
        <section className="intro">
          <div><p className="eyebrow">ANNOTATION WORKSPACE</p><h1>Collect better feedback.</h1><p className="subtle">Label responses, compare model outputs, and review preference data.</p></div>
          <div className="api-status"><span></span> API connected</div>
        </section>

        <section className="stats-grid">
          <Stat label="Tasks" value={stats.tasks} />
          <Stat label="Annotations" value={stats.annotations} />
          <Stat label="Awaiting work" value={stats.pending} />
          <Stat label="Reviewed" value={stats.reviewed} />
          <Stat label="Disagreements" value={stats.disagreements} />
        </section>

        {error && <div className="error">{error}</div>}

        <div className="content-grid">
          <aside className="left-column">
            <section className="panel">
              <div className="panel-heading"><div><p className="eyebrow">NEW ITEM</p><h2>Create task</h2></div></div>
              <form className="stack-form" onSubmit={createTask}>
                <label>Prompt<textarea required value={draft.prompt} onChange={e => setDraft({ ...draft, prompt: e.target.value })} placeholder="Enter the user prompt" /></label>
                <label>Response A<textarea required value={draft.response_a} onChange={e => setDraft({ ...draft, response_a: e.target.value })} placeholder="First model response" /></label>
                <label>Response B<textarea required value={draft.response_b} onChange={e => setDraft({ ...draft, response_b: e.target.value })} placeholder="Second model response" /></label>
                <button className="primary-button" type="submit">Add to queue <span>＋</span></button>
              </form>
            </section>

            <section className="panel queue-panel">
              <div className="panel-heading"><div><p className="eyebrow">WORK QUEUE</p><h2>Tasks <span className="count">{tasks.length}</span></h2></div></div>
              <div className="task-list">
                {tasks.map(task => (
                  <button className={selected?.id === task.id ? "task-row active" : "task-row"} key={task.id} onClick={() => setSelected(task)}>
                    <span className="task-id">#{String(task.id).padStart(3, "0")}</span>
                    <span className="task-copy"><strong>{task.prompt}</strong><small>{task.annotations.length} annotations</small></span>
                    <span className={"status status-" + task.status}>{task.status}</span>
                  </button>
                ))}
                {!tasks.length && <p className="empty">No tasks yet. Create the first one above.</p>}
              </div>
            </section>
          </aside>

          <section className="panel detail-panel">
            {selected ? (
              <>
                <div className="panel-heading detail-heading">
                  <div><p className="eyebrow">TASK #{selected.id}</p><h2>Response comparison</h2></div>
                  <span className={"status status-" + selected.status}>{selected.status}</span>
                </div>
                <div className="prompt-card"><span className="field-label">USER PROMPT</span><p>{selected.prompt}</p></div>
                <div className="response-grid">
                  <ResponseCard name="Response A" value={selected.response_a} chosen={preference === "A"} onClick={() => setPreference("A")} />
                  <ResponseCard name="Response B" value={selected.response_b} chosen={preference === "B"} onClick={() => setPreference("B")} />
                </div>
                <div className="assignment-row">
                  <label>Annotator<input value={annotator} onChange={e => setAnnotator(e.target.value)} /></label>
                  <button className="secondary-button" onClick={assignTask}>Assign task</button>
                  <span className="assigned-copy">{selected.assigned_to ? "Assigned to " + selected.assigned_to : "Unassigned"}</span>
                </div>
                <div className="section-rule"></div>
                <form className="annotation-form" onSubmit={submitAnnotation}>
                  <div className="panel-heading"><div><p className="eyebrow">HUMAN ANNOTATION</p><h2>Record a preference</h2></div></div>
                  <div className="choice-row">
                    {["A", "B", "tie"].map(value => <button type="button" key={value} className={preference === value ? "choice selected" : "choice"} onClick={() => setPreference(value)}>{value === "tie" ? "No preference" : "Prefer " + value}</button>)}
                  </div>
                  <div className="form-row">
                    <label>Label<select value={label} onChange={e => setLabel(e.target.value)}><option value="helpful">Helpful</option><option value="partially_helpful">Partially helpful</option><option value="unhelpful">Unhelpful</option><option value="unsafe">Unsafe</option></select></label>
                    <label>Quality score<select value={score} onChange={e => setScore(e.target.value)}>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} / 5</option>)}</select></label>
                  </div>
                  <label>Rationale<textarea value={rationale} onChange={e => setRationale(e.target.value)} placeholder="Why is this response preferable?" /></label>
                  <button className="primary-button" type="submit">Save annotation <span>→</span></button>
                </form>

                <div className="section-rule"></div>
                <section className="review-section">
                  <div className="panel-heading"><div><p className="eyebrow">QUALITY CONTROL</p><h2>Reviewer queue</h2></div><span className="count">{selected.annotations.filter(item => !item.is_reviewed).length} pending</span></div>
                  <label className="reviewer-input">Reviewer<input value={reviewer} onChange={e => setReviewer(e.target.value)} /></label>
                  <label className="reviewer-input">Review note<input value={reviewNote} onChange={e => setReviewNote(e.target.value)} placeholder="Optional note for the annotator" /></label>
                  {selected.annotations.map(item => (
                    <article className="annotation-item" key={item.id}>
                      <div className="annotation-meta"><strong>{item.annotator}</strong><span>{item.label.replaceAll("_", " ")}</span><span>Prefers {item.preference}</span><span>{item.score ? item.score + "/5" : "No score"}</span></div>
                      {item.rationale && <p>{item.rationale}</p>}
                      {item.is_reviewed ? <div className={item.accepted ? "review-result accepted" : "review-result rejected"}>{item.accepted ? "Approved" : "Rejected"} by {item.reviewer}{item.review_note ? " · " + item.review_note : ""}</div> : <div className="review-actions"><button className="approve-button" onClick={() => review(item, true)}>Approve</button><button className="reject-button" onClick={() => review(item, false)}>Reject</button></div>}
                    </article>
                  ))}
                  {!selected.annotations.length && <p className="empty">No annotations have been submitted for this task.</p>}
                </section>
              </>
            ) : <div className="empty-state"><div className="empty-icon">✳</div><h2>Select a task</h2><p>Create a task or choose one from the queue to start annotating.</p></div>}
          </section>
        </div>
        <footer>LabelOps <span>·</span> Preference data collection</footer>
      </main>
    </div>
  )
}

function Stat({ label, value }) {
  return <div className="stat-card"><span>{label}</span><strong>{value}</strong></div>
}

function ResponseCard({ name, value, chosen, onClick }) {
  return <button className={chosen ? "response-card chosen" : "response-card"} onClick={onClick}>
    <div className="response-title"><span>{name}</span><span>{chosen ? "Selected" : "Choose"}</span></div>
    <p>{value}</p>
  </button>
}
