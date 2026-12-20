import { UNITS_READ } from "./prompt.ts"
import { normalizedAnswer, sumData } from "./report.ts"
import { TERMINAL, type RunState, type TaskState } from "./store.ts"
import { passed } from "./verify.ts"

export const DIGEST_MAX_CHARS = 6000

type DigestTask = {
  id: string
  specialist: string
  item?: string
  status: TaskState["status"]
  attempts: number
  out_of_context?: true
  commands?: "pass" | "fail"
  output?: string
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

/** Tasks that are part of the result: not slices whose units the plugin cut again into others. */
export const current = (run: RunState) => run.tasks.filter(task => !task.superseded)

export function progress(run: RunState) {
  const counts: Record<string, number> = {}
  for (const task of current(run)) {
    const key = TERMINAL.has(task.status) ? task.status : task.status === "waiting" ? "waiting" : "active"
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

/** Use identifiers and stage counts only. Prompts, source names, reports and
 * error text have no place on the terminal status line. */
export function teamActivity(run: RunState): string {
  const tasks = current(run)
  const counts = progress(run)
  const active = tasks.filter(t => t.stage && !TERMINAL.has(t.status))
  const failed = (counts.failed ?? 0) + (counts.invalid ?? 0)
  const parts = ["ALG " + (counts.done ?? 0) + "/" + tasks.length + " done"]
  if (run.status === "cancelled") parts.push(run.expired ? "time limit reached" : "cancelled")
  if (failed) parts.push(failed + " failed")
  if (counts.blocked) parts.push(counts.blocked + " blocked")
  if (counts.skipped) parts.push(counts.skipped + " skipped")
  if (counts.waiting) parts.push(counts.waiting + " queued")
  if (active.length) {
    parts.push(active.length + " active")
    const groups = new Map<string, string[]>()
    for (const task of active) {
      const kind = task.stage!.kind
      const role = (kind === "check" || kind === "recheck" ? task.check?.specialist : undefined) ?? task.specialist
      const label = kind === "verify" ? "test" : kind === "work" && (task.attempt > 1 || task.retried) ? "retry" : kind
      const key = label + " " + role.slice(0, 22)
      groups.set(key, [...(groups.get(key) ?? []), task.id.slice(0, 28)])
    }
    for (const [key, ids] of groups) {
      const row = key + "/" + ids.join(",")
      const remaining = 145 - parts.join(" · ").length
      if (remaining <= key.length + 3) break
      parts.push(clip(row, remaining))
    }
  }
  return parts.join(" · ")
}

const NOT_DONE_SHOWN = 6
const UNEVEN_SHOWN = 12
const reducing = (run: RunState, task: TaskState) => !!(task.fan && run.fans?.[task.fan]?.reduce)

/**
 * One row per fan-out the host reduces: the summed numbers, how many slices they cover,
 * and the slices that did not finish. Its size does not grow with the number of slices.
 */
export function fanResults(run: RunState) {
  return Object.entries(run.fans ?? {}).flatMap(([id, fan]) => {
    if (!fan.reduce) return []
    const slices = current(run).filter(task => task.fan === id)
    const done = slices.filter(task => task.status === "done")
    const stopped = slices.filter(task => TERMINAL.has(task.status) && task.status !== "done")
    const { totals, conflicts, uneven } = sumData(done.flatMap(task => task.report?.data ? [task.report.data] : []))
    const checks: Record<string, number> = {}
    for (const task of slices) {
      const verdict = task.checkerReport?.verdict?.result
      if (verdict) checks[verdict] = (checks[verdict] ?? 0) + 1
    }
    return [{
      id, specialist: slices[0]?.specialist, reduce: fan.reduce, slices: slices.length, done: done.length,
      ...(done.length ? { totals } : {}),
      ...(conflicts.length ? { conflicting_keys: conflicts } : {}),
      // Keys only some slices reported: the workers may have named the same thing differently.
      ...(uneven.length ? { keys_missing_from_some_slices: uneven.slice(0, UNEVEN_SHOWN).map(key => clip(key, 48)) } : {}),
      ...(Object.keys(checks).length ? { checks } : {}),
      // Fewer slices were checked than asked: the specialist's earlier checked reports on this model all passed.
      ...(fan.check?.trusted ? { check_sample: { used: fan.check.sample, asked: fan.check.trusted.asked ?? "all",
        passed_before: fan.check.trusted.passed } } : {}),
      ...(slices.some(task => task.overflowed) ? { out_of_context: slices.filter(task => task.overflowed).length } : {}),
      ...(stopped.length ? { not_done: stopped.slice(0, NOT_DONE_SHOWN).map(task => ({ id: task.id, item: clip(task.item ?? "", 40),
        status: task.status, ...(task.error ? { error: clip(task.error, 80) } : {}) })) } : {}),
      ...(stopped.length > NOT_DONE_SHOWN ? { not_done_more: stopped.length - NOT_DONE_SHOWN } : {}),
      // Units the plugin checked: every done slice reported reading exactly the units it was given.
      ...(fan.sizing && done.length && done.every(task => task.units !== undefined && task.report?.data?.[UNITS_READ] === task.units)
        ? { units_checked: done.reduce((sum, task) => sum + task.units!, 0) } : {}),
      // How the plugin cut the range, so a size that differs from the one asked for is not a surprise.
      ...(fan.sizing ? { sizing: { basis: fan.sizing.basis, asked: fan.sizing.asked, ...(fan.sizing.used ? { used: fan.sizing.used } : {}),
        ...((fan.sizing.probes ?? 0) > 1 ? { probes: fan.sizing.probes } : {}), ...(fan.sizing.recut ? { recut: fan.sizing.recut } : {}) } } : {}),
    }]
  })
}

/**
 * Said when a fan-out the host did not reduce cannot show its slices' answers whole: reading every slice
 * in full would put the fan-out back into the owner's context, so the owner is pointed at the reduced form.
 */
const SUM_INSTEAD = "If you need numbers added across the slices, run the task again with reduce \"sum\" and name the data keys " +
  "every worker must report: the result is then one row of totals. Otherwise use action read with task_id for the slices you need."

function nextStep(run: RunState, disagreements: number, fans: ReturnType<typeof fanResults>, cut = false): string {
  if (run.expired) return "The team reached its time limit. Keep completed results and start a new run for outstanding work."
  if (run.status === "cancelled") return "The team was cancelled. Report partial results and wait for instructions."
  if (run.status === "running") return "Work is still running. Call alg_team with action wait and this run_id."
  // Before anything else: a slice that did not fit its worker makes every figure built on it doubtful, and a retry repeats it.
  const overflowed = current(run).filter(task => task.fan && task.overflowed).length
  if (overflowed) return overflowed + (overflowed === 1 ? " slice was" : " slices were") + " too large for one worker: its context filled and was " +
    "compacted while it read, so what it reported may not cover its slice. Retrying the same slices will not help. Run the task again " +
    "with a smaller size, at most half this one" + (fans.length ? "." : ", and with reduce \"sum\" if you need numbers added across the slices.")
  const open = fans.reduce((sum, fan) => sum + fan.slices - fan.done, 0)
  if (open) return open + (open === 1 ? " slice" : " slices") + " did not finish, so the totals are incomplete. " +
    "Call alg_team with action retry and this run_id to re-dispatch only those; do not read them yourself."
  if (disagreements) return "Workers disagree; check the cited evidence or dispatch a checker before answering."
  if (run.milestone && current(run).every(t => t.status === "done")) return "When nothing is left to do for milestone " + run.milestone +
    ", call alg_team with action complete and that milestone. Until then dispatch the rest of its work."
  if (current(run).some(t => t.verified && !passed(t.verified))) return "A task's commands still fail, so it does not count as done. Read its output, " +
    "then dispatch the work again with what you learned from it, or use action retry."
  if (current(run).some(t => t.status !== "done")) return "Some tasks did not finish. Use action retry to re-dispatch them, or read with task_id for details."
  const checked = fans.filter(fan => fan.units_checked !== undefined)
  if (fans.length) return "The totals cover every slice." + (checked.length ? " The plugin checked each slice's " + UNITS_READ +
    " against its assignment: " + checked.map(fan => fan.units_checked).join(" and ") + " units, each read once. Do not count again to confirm coverage." : "") +
    " Answer from them. Use action read with task_id (for example " + fans[0]!.id + "-1) to inspect one slice."
  if (cut) return "This fan-out was not reduced, so each slice's answer is cut short above. " + SUM_INSTEAD
  return "Use action read with task_id for a full report. Rate reports you used with action feedback."
}

// Detail is shed evenly across tasks, answers last, so a wide fan-out keeps every task's answer.
const LEVELS = [
  { findings: 3, summary: 400, answer: 400, questions: 8, item: 80, error: 160 },
  { findings: 1, summary: 240, answer: 240, questions: 5, item: 80, error: 160 },
  { findings: 0, summary: 160, answer: 160, questions: 3, item: 80, error: 120 },
  { findings: 0, summary: 80, answer: 120, questions: 0, item: 60, error: 80 },
  { findings: 0, summary: 0, answer: 100, questions: 0, item: 40, error: 60 },
  { findings: 0, summary: 0, answer: 72, questions: 0, item: 0, error: 40 },
]

/** A bounded summary for the orchestrator. Always valid JSON; tasks that cannot fit are counted, not cut. */
export function renderDigest(run: RunState, maxChars = DIGEST_MAX_CHARS): string {
  const tokens = run.tasks.reduce((sum, t) => ({ input: sum.input + t.tokens.input, output: sum.output + t.tokens.output }),
    { input: 0, output: 0 })
  const groups = agreement(run)
  const questions = [...new Set(run.tasks.flatMap(t => t.report?.open_questions ?? []))]
  const lessons = run.tasks.reduce((sum, t) => sum + (t.report?.lessons.length ?? 0) + (t.checkerReport?.lessons.length ?? 0), 0)
  // Slices the host reduces are reported once, as totals; the other tasks keep a row each.
  const fans = fanResults(run)
  const listed = current(run).filter(task => !reducing(run, task))
  const render = (level: typeof LEVELS[number], shown = listed.length) => {
    const tasks: DigestTask[] = listed.slice(0, shown).map(task => ({
      id: task.id, specialist: task.specialist, ...(task.item && level.item ? { item: clip(task.item, level.item) } : {}),
      status: task.status, attempts: task.attempt, ...(task.overflowed ? { out_of_context: true as const } : {}),
      ...(task.verified ? { commands: passed(task.verified) ? "pass" as const : "fail" as const } : {}),
      ...(task.verified && !passed(task.verified) && level.summary ? { output: task.verified.filter(r => r.exit !== 0).map(r => r.output.slice(-level.summary * 2)).join("\n") } : {}),
      ...(task.checkerReport?.verdict ? { check: task.checkerReport.verdict.result } : {}),
      ...(task.report && level.summary ? { summary: clip(task.report.summary, level.summary) } : {}),
      ...(task.report?.answer ? { answer: clip(task.report.answer, level.answer) } : {}),
      ...(task.report && level.findings ? { findings: task.report.findings.slice(0, level.findings)
        .map(f => ({ claim: clip(f.claim, 200), evidence: f.evidence.slice(0, 2) })) } : {}),
      ...(task.error ? { error: clip(task.error, level.error) } : {}),
    }))
    const omitted = listed.length - shown
    // Slices of a fan-out whose answers did not fit: adding them up from this digest is not possible.
    const cut = listed.slice(0, shown).filter(task => task.fan && (task.report?.answer?.length ?? 0) > level.answer).length >= 2
    return JSON.stringify({
      run_id: run.runId, status: run.status, progress: progress(run), tokens,
      ...(fans.length ? { fan_out: fans } : {}),
      ...(tasks.length || !fans.length ? { tasks } : {}),
      ...(omitted ? { omitted_tasks: omitted } : {}),
      ...(groups.length ? { agreement: groups.map(g => ({ ...g, answers: g.answers.map(a => ({ ...a, answer: clip(a.answer, level.answer) })) })) } : {}),
      ...(questions.length && level.questions ? { open_questions: questions.slice(0, level.questions).map(q => clip(q, 160)) } : {}),
      lessons_reported: lessons,
      next: omitted ? "The digest omits " + omitted + " tasks to stay bounded" + (listed.slice(shown).some(task => task.fan)
        ? "; they are slices of a fan-out that was not reduced. " + SUM_INSTEAD : ". Use action read with task_id for each.") :
        nextStep(run, groups.filter(g => !g.agree).length, fans, cut),
    })
  }
  for (const level of LEVELS) {
    const text = render(level)
    if (text.length <= maxChars) return text
  }
  const last = LEVELS.at(-1)!
  for (let shown = listed.length - 1; shown > 0; shown--) {
    const text = render(last, shown)
    if (text.length <= maxChars) return text
  }
  return render(last, 0)
}

/** Full detail for one task, bounded for a tool result. */
export function renderTask(run: RunState, task: TaskState, maxChars = 12_000): string {
  const body = {
    run_id: run.runId, id: task.id, specialist: task.specialist, ...(task.item ? { item: task.item } : {}),
    task: task.task, status: task.status, attempts: task.attempt, model: task.model, playbook: task.playbook,
    tokens: task.tokens, ms: task.ms, ...(task.error ? { error: task.error } : {}),
    ...(task.report ? { report: task.report } : {}),
    ...(task.verified ? { commands: task.verified } : {}),
    ...(task.checkerReport ? { check: task.checkerReport } : {}),
    history: task.history,
  }
  const text = JSON.stringify(body)
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + "…"
}
