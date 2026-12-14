import { normalizedAnswer } from "./report.ts"
import { TERMINAL, type RunState, type TaskState } from "./store.ts"

export const DIGEST_MAX_CHARS = 6000

type DigestTask = {
  id: string
  specialist: string
  item?: string
  status: TaskState["status"]
  attempts: number
  check?: string
  summary?: string
  answer?: string
  findings?: { claim: string; evidence: string[] }[]
  error?: string
}

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text

/** Groups of tasks that answered the same question, with the distinct answers they gave. */
export function agreement(run: RunState) {
  const groups = new Map<string, TaskState[]>()
  for (const task of run.tasks) {
    if (!task.group.startsWith("same:") || !task.report?.answer) continue
    groups.set(task.group, [...(groups.get(task.group) ?? []), task])
  }
  return [...groups.entries()].flatMap(([group, tasks]) => {
    if (tasks.length < 2) return []
    const answers = new Map<string, { answer: string; tasks: string[] }>()
    for (const task of tasks) {
      const key = normalizedAnswer(task.report!.answer)!
      const entry = answers.get(key) ?? { answer: clip(task.report!.answer!, 200), tasks: [] }
      entry.tasks.push(task.id)
      answers.set(key, entry)
    }
    return [{ group: group.slice(5), agree: answers.size === 1, answers: [...answers.values()] }]
  })
}

export function progress(run: RunState) {
  const counts: Record<string, number> = {}
  for (const task of run.tasks) {
    const key = TERMINAL.has(task.status) ? task.status : task.status === "waiting" ? "waiting" : "active"
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

function nextStep(run: RunState, disagreements: number): string {
  if (run.status === "running") return "Work is still running. Call alg_team with action wait and this run_id."
  if (disagreements) return "Workers disagree; check the cited evidence or dispatch a checker before answering."
  if (run.tasks.some(t => t.status !== "done")) return "Some tasks did not finish. Use action read with task_id for details."
  return "Use action read with task_id for a full report. Rate reports you used with action feedback."
}

/** A bounded summary for the orchestrator. Detail is shed in stages until it fits. */
export function renderDigest(run: RunState, maxChars = DIGEST_MAX_CHARS): string {
  const tokens = run.tasks.reduce((sum, t) => ({ input: sum.input + t.tokens.input, output: sum.output + t.tokens.output }),
    { input: 0, output: 0 })
  const groups = agreement(run)
  const questions = [...new Set(run.tasks.flatMap(t => t.report?.open_questions ?? []))]
  const lessons = run.tasks.reduce((sum, t) => sum + (t.report?.lessons.length ?? 0) + (t.checkerReport?.lessons.length ?? 0), 0)
  const levels = [
    { findings: 3, summary: 400, answer: 400, questions: 8 },
    { findings: 1, summary: 240, answer: 240, questions: 5 },
    { findings: 0, summary: 160, answer: 160, questions: 3 },
    { findings: 0, summary: 80, answer: 120, questions: 0 },
    { findings: 0, summary: 0, answer: 80, questions: 0 },
  ]
  let text = ""
  for (const level of levels) {
    const tasks: DigestTask[] = run.tasks.map(task => ({
      id: task.id, specialist: task.specialist, ...(task.item ? { item: clip(task.item, 80) } : {}),
      status: task.status, attempts: task.attempt,
      ...(task.checkerReport?.verdict ? { check: task.checkerReport.verdict.result } : {}),
      ...(task.report && level.summary ? { summary: clip(task.report.summary, level.summary) } : {}),
      ...(task.report?.answer ? { answer: clip(task.report.answer, level.answer) } : {}),
      ...(task.report && level.findings ? { findings: task.report.findings.slice(0, level.findings)
        .map(f => ({ claim: clip(f.claim, 200), evidence: f.evidence.slice(0, 2) })) } : {}),
      ...(task.error ? { error: clip(task.error, 160) } : {}),
    }))
    text = JSON.stringify({
      run_id: run.runId, status: run.status, progress: progress(run), tokens,
      tasks,
      ...(groups.length ? { agreement: groups } : {}),
      ...(questions.length && level.questions ? { open_questions: questions.slice(0, level.questions).map(q => clip(q, 160)) } : {}),
      lessons_reported: lessons,
      next: nextStep(run, groups.filter(g => !g.agree).length),
    })
    if (text.length <= maxChars) return text
  }
  return text.slice(0, maxChars - 1) + "…"
}

/** Full detail for one task, bounded for a tool result. */
export function renderTask(run: RunState, task: TaskState, maxChars = 12_000): string {
  const body = {
    run_id: run.runId, id: task.id, specialist: task.specialist, ...(task.item ? { item: task.item } : {}),
    task: task.task, status: task.status, attempts: task.attempt, model: task.model, playbook: task.playbook,
    tokens: task.tokens, ms: task.ms, ...(task.error ? { error: task.error } : {}),
    ...(task.report ? { report: task.report } : {}),
    ...(task.checkerReport ? { check: task.checkerReport } : {}),
    history: task.history,
  }
  const text = JSON.stringify(body)
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + "…"
}
