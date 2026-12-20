import { z } from "zod"
import { commandProblem, COMMAND_MAX_CHARS, MAX_COMMANDS } from "./verify.ts"

/**
 * The plan of a long build. It belongs to the project, not to a session: a compaction, a restart or a new session finds it
 * as it was. A milestone is done only when the plugin has run its commands and an independent checker has accepted it.
 */

export const MAX_MILESTONES = 40
const MAX_NOTES = 30
const MAX_LOG = 40
const MAX_LINKED_RUNS = 5

export const milestoneId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/i)
export const commandsSchema = z.preprocess(value => typeof value === "string" ? [value] : value,
  z.array(z.string().trim().min(1).max(COMMAND_MAX_CHARS)).min(1).max(MAX_COMMANDS)
    .superRefine((commands, issues) => {
      for (const command of commands) {
        const problem = commandProblem(command)
        if (problem) issues.addIssue({ code: "custom", message: "\"" + command.slice(0, 60) + "\" " + problem })
      }
    }))
export const milestoneSchema = z.object({
  id: milestoneId,
  title: z.string().trim().min(1).max(200),
  /** What must be true when it is done, in terms someone else can check. */
  criteria: z.array(z.string().trim().min(1).max(400)).min(1).max(12),
  verify: commandsSchema,
  cwd: z.string().trim().min(1).max(200).optional(),
}).strict()
export const planInputSchema = z.object({
  goal: z.string().trim().min(1).max(1000).optional(),
  milestones: z.array(milestoneSchema).min(1).max(MAX_MILESTONES).optional(),
  remove: z.array(milestoneId).min(1).max(MAX_MILESTONES).optional(),
  notes: z.array(z.string().trim().min(1).max(300)).min(1).max(10).optional(),
  replace: z.boolean().optional(),
  close: z.boolean().optional(),
}).strict()
export type PlanInput = z.input<typeof planInputSchema>

export type Milestone = z.output<typeof milestoneSchema> & {
  status: "open" | "done"
  /** Runs dispatched for this milestone, newest last. */
  runs: string[]
  /** Acceptance attempts that failed since the last change or success. */
  failed: number
  /** The newest acceptance attempt. */
  last?: { run: string; at: number; result: "accepted" | "rejected" | "inconclusive" | "regressed"; failures: string[] }
}
export type Project = {
  version: 1
  id: string
  goal: string
  status: "open" | "done" | "closed"
  created: number
  updated: number
  milestones: Milestone[]
  /** Decisions and facts later sessions need. */
  notes: string[]
  log: { at: number; what: string }[]
}

export class ProjectError extends Error {}

const record = (project: Project, what: string) => {
  project.log = [...project.log, { at: Date.now(), what: what.slice(0, 200) }].slice(-MAX_LOG)
}
const current = (project: Project) => project.milestones.find(m => m.status === "open")
const settle = (project: Project) => {
  if (project.status === "closed") return
  project.status = current(project) ? "open" : "done"
}

/** Create or revise a plan. Returns a changed copy; the stored plan is untouched when this throws. */
export function revise(existing: Project | undefined, input: PlanInput, newId: () => string): { project: Project; replaced?: Project } {
  const parsed = planInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ProjectError("Invalid plan: " + parsed.error.issues.slice(0, 3).map(i => i.path.join(".") + " " + i.message).join("; "))
  }
  const { goal, milestones = [], remove = [], notes = [], replace, close } = parsed.data
  if (new Set(milestones.map(m => m.id)).size !== milestones.length) throw new ProjectError("Two milestones share an id")
  const now = Date.now()
  const open = existing?.status === "open" ? existing : undefined
  const fresh = !existing || replace || (existing.status !== "open" && !!goal && goal !== existing.goal)
  if (open && !replace && goal && goal !== open.goal) {
    throw new ProjectError("This project already has an open plan for another goal: \"" + open.goal + "\". To revise it, leave goal out. " +
      "Use replace only if the user wants to drop it.")
  }
  if (fresh) {
    if (!goal || !milestones.length) throw new ProjectError("A new plan needs goal and milestones")
    const project: Project = { version: 1, id: "project-" + newId().slice(0, 16), goal, status: "open", created: now, updated: now,
      milestones: milestones.map(m => ({ ...m, status: "open", runs: [], failed: 0 })), notes, log: [] }
    record(project, "created with " + milestones.length + " milestones")
    return { project, ...(existing ? { replaced: existing } : {}) }
  }
  const project = structuredClone(existing!)
  for (const id of remove) {
    const found = project.milestones.find(m => m.id === id)
    if (!found) throw new ProjectError("Unknown milestone " + id)
    if (found.status === "done") throw new ProjectError("Milestone " + id + " is done and stays in the plan")
    project.milestones = project.milestones.filter(m => m !== found)
    record(project, "removed " + id + " (" + found.title + ")")
  }
  if (!project.milestones.length && !milestones.length) throw new ProjectError("A plan needs at least one milestone; use close to stop it")
  for (const next of milestones) {
    const old = project.milestones.find(m => m.id === next.id)
    if (!old) {
      project.milestones.push({ ...next, status: "open", runs: [], failed: 0 })
      record(project, "added " + next.id + " (" + next.title + ")")
      continue
    }
    const terms = (m: typeof next) => JSON.stringify([m.criteria, m.verify, m.cwd ?? ""])
    const changed = terms(old) !== terms(next)
    // What was accepted is no longer what is asked for, and a person reading the log should see that the terms moved.
    if (changed) {
      record(project, "changed what " + next.id + " must meet" + (old.status === "done" ? " and reopened it" : "") +
        ": " + old.criteria.length + " to " + next.criteria.length + " criteria, commands " + JSON.stringify(old.verify) + " to " + JSON.stringify(next.verify))
      old.status = "open"
      old.failed = 0
    }
    old.title = next.title
    old.criteria = next.criteria
    old.verify = next.verify
    if (next.cwd) old.cwd = next.cwd
    else delete old.cwd
  }
  if (project.milestones.length > MAX_MILESTONES) throw new ProjectError("A plan holds at most " + MAX_MILESTONES + " milestones")
  project.notes = [...project.notes, ...notes.filter(note => !project.notes.includes(note))].slice(-MAX_NOTES)
  if (milestones.length && project.status === "closed") project.status = "open"
  if (close) { project.status = "closed"; record(project, "closed") }
  settle(project)
  project.updated = now
  return { project }
}

export type AcceptanceCommand = { command: string; cwd?: string; milestones: string[] }

/** The milestone's own commands, then those of milestones already done, each once: later work must not break them. */
export function acceptanceCommands(project: Project, milestone: Milestone): AcceptanceCommand[] {
  const rows = new Map<string, AcceptanceCommand>()
  for (const m of [milestone, ...project.milestones.filter(m => m.status === "done" && m.id !== milestone.id)]) {
    for (const command of m.verify) {
      const key = JSON.stringify([command, m.cwd ?? ""])
      const row = rows.get(key) ?? { command, ...(m.cwd ? { cwd: m.cwd } : {}), milestones: [] }
      row.milestones.push(m.id)
      rows.set(key, row)
    }
  }
  return [...rows.values()]
}

/** Record one acceptance attempt. Applying the same run twice changes nothing. */
export function applyAcceptance(project: Project, input: { milestone: string; run: string; result: "accepted" | "rejected" | "inconclusive"
  failures: string[]; regressed: string[] }): boolean {
  const milestone = project.milestones.find(m => m.id === input.milestone)
  if (!milestone || milestone.last?.run === input.run) return false
  const at = Date.now()
  milestone.last = { run: input.run, at, result: input.result, failures: input.failures.map(f => f.slice(0, 600)).slice(0, 6) }
  if (input.result === "accepted") { milestone.status = "done"; milestone.failed = 0 }
  else if (input.result === "rejected") milestone.failed++
  record(project, input.milestone + " " + input.result)
  for (const id of input.regressed) {
    const broken = project.milestones.find(m => m.id === id && m.status === "done")
    if (!broken) continue
    broken.status = "open"
    broken.last = { run: input.run, at, result: "regressed", failures: ["Its commands passed before and failed while checking " + input.milestone + "."] }
    record(project, id + " regressed")
  }
  settle(project)
  project.updated = at
  return true
}

export function linkRun(project: Project, milestone: string, run: string) {
  const found = project.milestones.find(m => m.id === milestone)
  if (!found) throw new ProjectError("Unknown milestone " + milestone + "; the plan has " + project.milestones.map(m => m.id).join(", "))
  found.runs = [...found.runs.filter(id => id !== run), run].slice(-MAX_LINKED_RUNS)
  project.updated = Date.now()
}

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text

/** What every worker and checker of a run for this milestone is told about the project. */
export function milestoneBrief(project: Project, milestone: Milestone): string {
  return JSON.stringify({ project: project.goal, milestone: milestone.title, criteria: milestone.criteria, commands: milestone.verify,
    ...(project.notes.length ? { decisions: project.notes.slice(-12) } : {}) })
}

const FAILED_OFTEN = 3

/** The plan as the owner sees it on every request: bounded, and enough to carry on from in a new session. */
export function projectBriefing(project: Project): string | undefined {
  if (project.status !== "open") return undefined
  const now = current(project)!
  const done = project.milestones.filter(m => m.status === "done")
  const later = project.milestones.filter(m => m.status === "open" && m !== now)
  const last = now.last && now.last.result !== "accepted" ? now.last : undefined
  return [
    "ALG project plan (recorded data; the plugin keeps it across compactions, restarts and sessions). Goal: " + JSON.stringify(project.goal) + ".",
    done.length + " of " + project.milestones.length + " milestones done" +
      (done.length ? ": " + clip(done.slice(-8).map(m => m.id + " " + m.title).join("; "), 500) : "") + ".",
    "Current milestone " + now.id + " " + JSON.stringify(now.title) + ". Criteria: " + clip(JSON.stringify(now.criteria), 1200) +
      ". Commands: " + JSON.stringify(now.verify) + ".",
    ...(last ? ["Its last acceptance was " + last.result + ": " + clip(last.failures.join(" | "), 500)] : []),
    ...(now.failed >= FAILED_OFTEN ? ["It has been rejected " + now.failed + " times. Tell the user what keeps failing and ask how to go on."] : []),
    ...(later.length ? ["Then: " + clip(later.map(m => m.id + " " + m.title).join("; "), 400) + "."] : []),
    ...(project.notes.length ? ["Decisions so far: " + clip(project.notes.slice(-10).join(" | "), 900)] : []),
    "When the user asks to go on with this project, work on the current milestone. If the request is about something else, leave the plan alone.",
  ].join(" ")
}

/** The full plan for the plan action. */
export function renderProject(project: Project, maxChars = 12_000): string {
  const rows = (detail: boolean) => project.milestones.map(m => ({ id: m.id, title: m.title, status: m.status,
    ...(detail || m.status === "open" ? { criteria: m.criteria, verify: m.verify, ...(m.cwd ? { cwd: m.cwd } : {}) } : {}),
    ...(m.failed ? { rejected: m.failed } : {}),
    ...(m.last ? { last: { result: m.last.result, run: m.last.run, ...(m.last.failures.length ? { failures: m.last.failures.map(f => clip(f, 200)) } : {}) } } : {}) }))
  const render = (detail: boolean, log: number) => JSON.stringify({ project: project.id, goal: project.goal, status: project.status,
    milestones: rows(detail), ...(project.notes.length ? { notes: project.notes } : {}), log: project.log.slice(-log).map(l => l.what), next: nextMilestone(project) })
  for (const [detail, log] of [[true, 15], [false, 15], [false, 5]] as const) {
    const text = render(detail, log)
    if (text.length <= maxChars) return text
  }
  // A plan of many long open milestones: name them all, and show the current one whole.
  const now = current(project)
  return JSON.stringify({ project: project.id, goal: project.goal, status: project.status, current: now && { id: now.id, title: now.title,
    criteria: now.criteria, verify: now.verify }, milestones: project.milestones.map(m => ({ id: m.id, title: clip(m.title, 80), status: m.status })),
    next: nextMilestone(project) })
}

export function nextMilestone(project: Project): string {
  if (project.status === "closed") return "This plan is closed. Adding or changing milestones opens it again."
  const now = current(project)
  if (!now) return "Every milestone is done. Tell the user what was built, how it was checked and anything left open."
  if (now.failed >= FAILED_OFTEN) return "Milestone " + now.id + " has been rejected " + now.failed + " times. Tell the user what keeps failing and ask how to go on."
  return "Work on milestone " + now.id + ": dispatch it with action run and milestone \"" + now.id + "\", then call action complete with that milestone."
}
