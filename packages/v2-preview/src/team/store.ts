import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { atomicWriteFile, runContainedPath } from "../../../../src/store.ts"
import type { Project } from "./project.ts"
import type { Lesson, LessonKind, Report, VerdictResult } from "./report.ts"
import type { CommandResult } from "./verify.ts"

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

export type TokenUse = { input: number; output: number; reasoning: number; cacheRead: number }
export const noTokens = (): TokenUse => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0 })
export function addTokens(into: TokenUse, add: TokenUse): TokenUse {
  into.input += add.input; into.output += add.output; into.reasoning += add.reasoning; into.cacheRead += add.cacheRead
  return into
}

/** verify: the plugin runs the task's commands. fix: the worker is sent back, in its own session, because one failed. */
export type StageKind = "work" | "repair" | "check" | "recheck" | "confirm" | "verify" | "fix"
export type Stage = { kind: StageKind; sessionId: string; promptId: string; started: number; agent: string; model: string }
export type TaskStatus = "waiting" | "working" | "repairing" | "verifying" | "checking" | "done" | "failed" | "invalid" | "blocked" | "skipped"
export const TERMINAL: ReadonlySet<TaskStatus> = new Set(["done", "failed", "invalid", "blocked", "skipped"])
export type AttemptRecord = { attempt: number; worker: string; checker?: string; verdict?: VerdictResult; invalid?: boolean; error?: string
  /** Whether the plugin's run of the task's commands passed. */
  commands?: "pass" | "fail" }

export type TaskState = {
  id: string
  group: string
  specialist: string
  task: string
  item?: string
  /** The fan-out task this slice was expanded from. */
  fan?: string
  /** Fresh workers started after a failed session or a report that stayed unusable. */
  retried?: number
  /** Attempts in which the worker's own context was compacted while it worked: the slice was too large for it. */
  overflowed?: number
  depends_on: string[]
  check?: { specialist: string; max_attempts: number }
  status: TaskStatus
  attempt: number
  repaired: boolean
  stage?: Stage
  report?: Report
  checkerReport?: Report
  feedback?: string[]
  playbook: string
  model: string
  tokens: TokenUse
  ms: number
  error?: string
  history: AttemptRecord[]
  rating?: "useful" | "wrong" | "unused"
  /** Numbered units in this range slice. */
  units?: number
  /** Prompt tokens of the worker's first and fullest request in its latest work attempt, as the host counted them. */
  context?: { first: number; peak: number; overflowed?: true }
  /** Reports whose units_read did not match the slice: each was sent back before its numbers counted. */
  mismatched?: number
  /** A slice whose units were cut again into other slices; it is not part of the fan-out's result. */
  superseded?: true
  /** Notes this task's worker was given under verified promotion, and the arm of the note on trial. */
  notes?: { adopted: string[]; trial?: { lesson: string; arm: "with" | "without" }; scored?: true }
  /** Prompt tokens of this task's work and repair stages (uncached plus cached), without its checks. */
  workTokens?: number
  /** Lessons other workers wrote that this task's worker is asked to confirm, once its report is in. */
  confirming?: { lesson: string; text: string }[]
  /** This task's worker was asked to confirm lessons. */
  confirmAsked?: boolean
  /** The worker may change files, so no other task that does, or that runs commands, runs at the same time. */
  writes?: true
  /** Commands the plugin runs on the project once the worker has reported. Every one must exit 0 before any check. */
  verify?: { commands: { command: string; cwd?: string; milestones?: string[] }[]; max_attempts: number }
  /** What the plugin's latest run of those commands gave. */
  verified?: CommandResult[]
  /** Attempts sent back because a command failed; they do not count against the check's attempts. */
  verifyFails?: number
  /** What sent the latest attempt back, when it was a command and not a checker. */
  feedbackFrom?: "commands"
  /** Judges a milestone instead of doing work: its commands run, then the checker decides. */
  accept?: true
}

/** How the plugin cut a range fan-out. */
export type FanSizing = {
  basis: "fact" | "probe"
  /** The slice size the owner asked for. */
  asked: number
  /** The slice size the plugin chose; absent while a probe slice runs. */
  used?: number
  /** Context limit of the workers' model, in tokens. */
  context: number
  fact?: string
  /** The fact's prediction of a slice's fullest request, kept to notice slices that measure heavier. */
  model?: { base: number; fixed: number; per_unit: number }
  /** Units not yet sliced: they are cut once the probe slice's measurement is in. */
  pending?: { from: number; to: number }
  /** Probe slices dispatched, counting re-probes after a slice overflowed. */
  probes?: number
  /** Waiting slices cut again because the first ones measured heavier than the fact said. */
  recut?: number
}

export type FanState = {
  reduce?: "sum"
  sizing?: FanSizing
  /** The check asked for the fan-out, applied to slices the plugin adds later. */
  check?: { specialist: string; max_attempts: number; sample?: number
    /** The sample was lowered because the specialist's earlier checked reports all passed. */
    trusted?: { asked?: number; passed: number } }
}

export type RunState = {
  version: 1
  runId: string
  owner: string
  goal?: string
  created: number
  updated: number
  status: "running" | "done" | "cancelled"
  expired?: true
  tasks: TaskState[]
  /** Fan-out tasks by id. With reduce, the host combines the slices' data. */
  fans?: Record<string, FanState>
  /** The project milestone this run works on, and what its workers and checkers are told about it. */
  milestone?: string
  brief?: string
  /** This run decides whether its milestone is done. */
  acceptance?: true
  /** Notes this run's tasks adopted or retired at the end of a trial. */
  learned?: { lesson: string; result: "adopted" | "retired"; reason: string }[]
}

/** One finished range slice, measured by the plugin from its worker's own requests. */
export type SliceObservation = {
  run: string; task: string; units: number; first: number; peak: number
  input: number; output: number; ms: number; overflowed: boolean; at: number
}

/**
 * A verified fact: measured by the plugin, never written by a model. A `slice_cost` fact says how much of
 * a worker's context a range slice takes for one specialist on one model: the worker's first request
 * (`base`), plus `fixed` once it starts reading, plus `per_unit` for each numbered unit of its slice.
 * A later run whose slices disagree with it by more than `AGREEMENT` replaces its observations.
 */
export type FactEntry = {
  id: string; kind: "slice_cost"; specialist: string; model: string; context: number
  /** measured: from one run; confirmed: later runs agreed with it. */
  status: "measured" | "confirmed"
  base: number; fixed: number; per_unit: number
  runs: string[]; observations: SliceObservation[]
  overflows: number; contradictions: number
  first: number; last: number
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** Fit peak = base + fixed + per_unit × units over slices that fit their worker. Undefined without one. */
export function sliceModel(observations: readonly SliceObservation[]) {
  const clean = observations.filter(o => !o.overflowed && o.units > 0 && o.first > 0 && o.peak >= o.first)
  if (!clean.length) return undefined
  const base = median(clean.map(o => o.first))
  const units = clean.map(o => o.units)
  // With slices of clearly different sizes the fixed part of reading separates from the part that grows.
  if (Math.max(...units) >= 1.5 * Math.min(...units)) {
    const mu = units.reduce((a, b) => a + b, 0) / units.length
    const growth = clean.map(o => o.peak - o.first)
    const mg = growth.reduce((a, b) => a + b, 0) / growth.length
    const slope = clean.reduce((sum, o, i) => sum + (o.units - mu) * (growth[i]! - mg), 0) /
      clean.reduce((sum, o) => sum + (o.units - mu) ** 2, 0)
    const fixed = mg - slope * mu
    if (slope > 0 && fixed >= 0) return { base, fixed, per_unit: slope }
  }
  return { base, fixed: 0, per_unit: median(clean.map(o => (o.peak - o.first) / o.units)) }
}

export const predictPeak = (model: { base: number; fixed: number; per_unit: number }, units: number) =>
  model.base + model.fixed + model.per_unit * units

/**
 * Largest slice whose predicted fullest request stays within `target` of the context, never above half of
 * the smallest slice that overflowed. Undefined when the measurements cannot size a slice.
 */
export function sliceSize(fact: Pick<FactEntry, "base" | "fixed" | "per_unit" | "observations">, context: number, target: number) {
  if (!(fact.per_unit > 0)) return undefined
  let size = Math.floor((target * context - fact.base - fact.fixed) / fact.per_unit)
  const overflowed = fact.observations.filter(o => o.overflowed && o.units > 0).map(o => o.units)
  if (overflowed.length) size = Math.min(size, Math.floor(Math.min(...overflowed) / 2))
  return size >= 1 ? size : undefined
}

/** A specialist whose checked reports on a model passed this many times in a row, most recently, has a trusted record... */
export const TRUSTED_PASSES = 10
/** ...if at most this share of all its checks failed. Checkers also fail correct reports (a key they were told to refuse). */
export const TRUSTED_FAIL_SHARE = 0.05
/**
 * Slices checked in a sized fan-out of a specialist with a trusted record. A check reads its slice again: at 240 records
 * two checks were a fifth of a team run's uncached input (3914511, Sol). One keeps the record current, and a failure ends
 * the trust for later runs.
 */
export const TRUSTED_SAMPLE = 1
/** Check verdicts on a specialist's reports on one model; `streak` counts the passes since its last failed check. */
export type CheckRecord = { specialist: string; model: string; pass: number; fail: number; inconclusive: number; streak: number }
export const fewFailures = (r: CheckRecord) => r.fail <= TRUSTED_FAIL_SHARE * (r.pass + r.fail)
export const trustedRecord = (r: CheckRecord) => r.streak >= TRUSTED_PASSES && fewFailures(r)

/** Measured slices of one run needed before their median can contradict a fact. */
export const CONTRADICTION_SLICES = 3
/** Observations from another run agree when the fact predicted these slices within this factor. */
export const AGREEMENT = 1.5
const MAX_FACTS = 100
const MAX_OBSERVATIONS = 48
const MAX_FACT_RUNS = 10
/** Files that hold what a team learned, as opposed to the journal of its runs. */
export const MEMORY_FILES = ["facts.json", "lessons.json", "playbooks.json", "scoreboard.json"] as const
export const teamStoreName = (project: string) => "v2-team-" + sha256(project).slice(0, 40)
export const factKey = (kind: FactEntry["kind"], specialist: string, model: string) =>
  "F" + sha256([kind, specialist, model].join("\0")).slice(0, 12)

export type LessonEntry = {
  id: string
  specialist: string
  kind: LessonKind
  text: string
  applies_to?: string
  count: number
  runs: string[]
  sources: { run: string; task: string }[]
  models: string[]
  first: number
  last: number
  status: "inbox" | "trial" | "promoted" | "retired"
  useful: number
  wrong: number
  /** Reworded copies merged into this lesson under verified promotion. */
  variants?: number
  /** Workers who, after their own report, said their work showed this lesson to hold. */
  confirmed?: number
  /** Cites numbers, so it may carry one run's data: never tried automatically. */
  specific?: true
  /** The plugin's trial of this note: tasks given it against tasks of the same specialist that were not. */
  trial?: LessonTrial
}

/**
 * Tasks in one arm of a trial: how many, how many had a problem, their work-stage prompt tokens, the range units they
 * covered, and how many had no units (tasks that were not range slices).
 */
export type TrialArm = { tasks: number; problems: number; tokens: number; units?: number; unitless?: number
  /** Each task's prompt tokens and range units (0 for a task that was not a slice), for the cost test. */
  samples?: [number, number][] }
export type LessonTrial = {
  started: number
  with: TrialArm
  without: TrialArm
  /** Tasks given the note after it was adopted. */
  after?: TrialArm
  ended?: number
  result?: "adopted" | "retired"
  reason?: string
}

export type PlaybookEntry = { lesson: string; kind: LessonKind; text: string; by: "owner" | "auto" | "trial"; at: number }
export type Playbook = { revision: string; entries: PlaybookEntry[] }

export type ScoreRow = {
  specialist: string; playbook: string; model: string
  dispatched: number; reported: number; invalid: number; failed: number
  check_pass: number; check_fail: number; check_inconclusive: number
  /** Passes since the specialist's last failed check on this model; every row of the two is reset by a failure. */
  check_streak?: number
  useful: number; wrong: number; unused: number
  tokens_in: number; tokens_out: number; ms: number
}

/** A row's passes since the last failed check; a row from before streaks were kept counts its passes only if none failed. */
function streakOf(row: ScoreRow, same: ScoreRow[]) {
  return row.check_streak ?? (same.every(r => r.check_fail === 0) ? row.check_pass : 0)
}

const MAX_LESSONS = 500
const MAX_RUN_FILES = 200
const MAX_SOURCES = 10
/** Cost samples kept per trial arm. */
const MAX_SAMPLES = 200
/** Most lessons one worker is asked to confirm. */
export const CANDIDATES = 4
/** Most workers of one specialist asked to confirm lessons in one run: one trial runs at a time, so more wait unused. */
export const CONFIRM_ASKS = 4

const emptyPlaybook = (): Playbook => ({ revision: "none", entries: [] })
export const playbookRevision = (entries: PlaybookEntry[]) =>
  entries.length ? sha256(JSON.stringify(entries.map(e => [e.kind, e.text]))).slice(0, 12) : "none"

const STOP_WORDS = new Set(("a an the and or of to in for by on at with its it is are be each every before after then than do does from as " +
  "that this into per one your you use using when any all").split(" "))
const NEGATIONS = new Set(["not", "no", "never", "without", "only", "except", "excluding", "unless", "nor", "dont", "doesnt", "isnt"])
/** Content words of a lesson, lightly stemmed, for telling rewordings apart from different advice. */
export function lessonWords(text: string) {
  return new Set(text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length > 2 && !STOP_WORDS.has(w)).map(w => w.replace(/(ings|ing|ed|es|s)$/, "")))
}
/** Share of words two lessons have in common that marks one as a rewording of the other. */
export const REWORDING = 0.6
/** Share of a lesson's words found in its task that marks it as the task restated. */
export const ECHO = 0.8
export function rewords(a: string, b: string) {
  const x = lessonWords(a), y = lessonWords(b)
  const negations = (s: Set<string>) => [...s].filter(w => NEGATIONS.has(w)).sort().join(" ")
  if (negations(x) !== negations(y)) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / ((x.size + y.size - shared) || 1) >= REWORDING
}
export function echoesTask(lesson: string, task: string) {
  const words = [...lessonWords(lesson)].filter(w => !NEGATIONS.has(w))
  if (words.length < 3) return false
  const source = lessonWords(task)
  return words.filter(w => source.has(w)).length / words.length >= ECHO
}
const trialArm = (): TrialArm => ({ tasks: 0, problems: 0, tokens: 0, units: 0, unitless: 0 })
const rate = (arm: TrialArm) => arm.tasks ? arm.problems / arm.tasks : 0
const meanTokens = (arm: TrialArm) => arm.tasks ? arm.tokens / arm.tasks : 0
/**
 * What two arms' tasks cost, comparably. Range slices are compared per unit over all of an arm's slices, so that a
 * small probe slice on one side does not make that side look cheaper; other tasks by their mean.
 */
export function trialCost(a: TrialArm, b: TrialArm) {
  const perUnit = !a.unitless && !b.unitless && !!a.units && !!b.units
  return perUnit ? { per: "unit" as const, a: a.tokens / a.units!, b: b.tokens / b.units! } : { per: "task" as const, a: meanTokens(a), b: meanTokens(b) }
}
/** One-sided significance a trial needs to call a difference in problems. */
export const SIGNIFICANCE = 0.05
/** Rank-test z a trial needs to call a difference in cost (two-sided 0.05). */
export const Z_CRITICAL = 1.96

/** P(X >= k) for X hypergeometric: k or more of `total` problems falling in an arm of `n` of `all` tasks. */
export function hypergeometricTail(k: number, n: number, total: number, all: number) {
  const lf = (x: number) => { let s = 0; for (let i = 2; i <= x; i++) s += Math.log(i); return s }
  const choose = (a: number, b: number) => b < 0 || b > a ? -Infinity : lf(a) - lf(b) - lf(a - b)
  let p = 0
  for (let i = k; i <= Math.min(n, total); i++) p += Math.exp(choose(total, i) + choose(all - total, n - i) - choose(all, n))
  return Math.min(1, p)
}

/**
 * Each arm's cost values for the cost test: prompt tokens per unit when every sample is a range slice, leaving out
 * slices under half the median size (a probe or a remainder costs more per unit for its size, not for the note);
 * otherwise prompt tokens per task.
 */
export function trialCosts(a: TrialArm, b: TrialArm): { per: "unit" | "task"; a: number[]; b: number[] } {
  const all = [...a.samples ?? [], ...b.samples ?? []]
  if (all.length && all.every(([, units]) => units > 0)) {
    const sizes = all.map(([, units]) => units).sort((x, y) => x - y)
    const floor = sizes[Math.floor((sizes.length - 1) / 2)]! / 2
    const per = (arm: TrialArm) => (arm.samples ?? []).filter(([, units]) => units >= floor).map(([tokens, units]) => tokens / units)
    return { per: "unit", a: per(a), b: per(b) }
  }
  return { per: "task", a: (a.samples ?? []).map(([tokens]) => tokens), b: (b.samples ?? []).map(([tokens]) => tokens) }
}

/**
 * Mann-Whitney z for `a` tending higher than `b` (negative: lower), with tie and continuity corrections; 0 with
 * fewer than two values a side. Ranks, not means: a slice costs mostly what its worker's number of requests makes it
 * (each resends the context), so costs fall into a few groups and a test on means mostly measures the costliest.
 */
export function rankZ(a: number[], b: number[]) {
  if (a.length < 2 || b.length < 2) return 0
  const all = [...a.map(v => ({ v, a: true })), ...b.map(v => ({ v, a: false }))].sort((x, y) => x.v - y.v)
  const n = all.length
  let rankA = 0, ties = 0
  for (let i = 0; i < n;) {
    let j = i
    while (j + 1 < n && all[j + 1]!.v === all[i]!.v) j++
    const rank = (i + j) / 2 + 1, t = j - i + 1
    ties += t ** 3 - t
    for (let k = i; k <= j; k++) if (all[k]!.a) rankA += rank
    i = j + 1
  }
  const u = rankA - a.length * (a.length + 1) / 2, mean = a.length * b.length / 2
  const sd = Math.sqrt(a.length * b.length / 12 * ((n + 1) - ties / (n * (n - 1))))
  if (!(sd > 0)) return 0
  const d = u - mean
  return Math.abs(d) <= 0.5 ? 0 : (d - Math.sign(d) * 0.5) / sd
}

/**
 * Decide a note's trial. Slices of the same run differ by 17 to 44 percent in prompt tokens per unit, in groups set by
 * how many requests their workers made, so a note is adopted only for a significant benefit: fewer problems (one-sided exact test), or a
 * lower cost (rank test) with no more problems. Significantly more problems or cost retires it, as does no measurable effect once both arms reach
 * `max` tasks. Returns undefined while the trial goes on.
 */
export function decideTrial(t: LessonTrial, min: number, max: number): { result: "adopted" | "retired"; reason: string } | undefined {
  const shown = (arm: TrialArm) => arm.problems + " of " + arm.tasks
  if (t.with.problems >= 2 && t.without.problems === 0 && t.without.tasks >= 2) {
    return { result: "retired", reason: "tasks given the note had problems (" + shown(t.with) + ") and tasks without it had none (" + shown(t.without) + ")" }
  }
  if (t.with.tasks < min || t.without.tasks < min) return undefined
  const all = t.with.tasks + t.without.tasks, problems = t.with.problems + t.without.problems
  const costs = trialCosts(t.with, t.without)
  const z = rankZ(costs.a, costs.b)
  const median = (xs: number[]) => xs.length ? Math.round([...xs].sort((x, y) => x - y)[Math.floor((xs.length - 1) / 2)]!).toLocaleString("en-US") : "-"
  const cost = "median prompt tokens per " + costs.per + " " + median(costs.a) + " with it against " + median(costs.b) + " without (z " + z.toFixed(1) + ")"
  if (hypergeometricTail(t.with.problems, t.with.tasks, problems, all) < SIGNIFICANCE) {
    return { result: "retired", reason: "more problems with the note: " + shown(t.with) + " against " + shown(t.without) }
  }
  if (hypergeometricTail(t.without.problems, t.without.tasks, problems, all) < SIGNIFICANCE) {
    return { result: "adopted", reason: "fewer problems with the note: " + shown(t.with) + " against " + shown(t.without) + "; " + cost }
  }
  if (z >= Z_CRITICAL) return { result: "retired", reason: "tasks with the note cost more: " + cost }
  if (z <= -Z_CRITICAL && rate(t.with) <= rate(t.without)) {
    return { result: "adopted", reason: "tasks with the note cost less, with no more problems (" + shown(t.with) + " against " + shown(t.without) + "): " + cost }
  }
  if (t.with.tasks >= max && t.without.tasks >= max) {
    return { result: "retired", reason: "no measurable effect after " + t.with.tasks + " and " + t.without.tasks + " tasks: problems " +
      shown(t.with) + " against " + shown(t.without) + "; " + cost }
  }
  return undefined
}
/** After adoption, a problem rate this far above the trial's tasks without the note retires it. */
export const REGRESSION = 0.25
const draftEvidence = (e: LessonEntry) => {
  const t = e.trial!
  const cost = trialCost(t.with, t.without)
  return "proposed in " + e.count + " runs; on trial " + t.with.problems + " of " + t.with.tasks + " tasks with it had a problem, " +
    t.without.problems + " of " + t.without.tasks + " without; prompt tokens per " + cost.per + " " + Math.round(cost.a).toLocaleString("en-US") +
    " against " + Math.round(cost.b).toLocaleString("en-US") +
    (t.after?.tasks ? "; since adoption " + t.after.problems + " of " + t.after.tasks : "")
}

export function lessonKey(specialist: string, kind: string, text: string) {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  return "L" + sha256([specialist, kind, normalized].join("\0")).slice(0, 12)
}

/**
 * One store per project. Every mutation is serialized in-process and written
 * atomically. One host process per project is assumed; there is no cross-process lock.
 */
export class TeamStore {
  private readonly root: string
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly directory: string, project: string) {
    this.root = teamStoreName(project)
  }

  private path(...segments: string[]) {
    return runContainedPath(this.directory, this.root, ...segments)
  }

  private read<T>(name: string, fallback: () => T): T {
    const file = this.path(name)
    if (!existsSync(file)) return fallback()
    try { return JSON.parse(readFileSync(file, "utf8")) as T } catch { return fallback() }
  }

  private write(name: string, value: unknown) {
    atomicWriteFile(this.path(name), JSON.stringify(value))
  }

  /** Serialize read-modify-write sequences. */
  serial<T>(work: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => {})
    return next
  }

  // Runs ------------------------------------------------------------------

  readRun(runId: string): RunState | undefined {
    if (!/^team-[a-f0-9]{16}$/.test(runId)) return undefined
    const run = this.read<RunState | undefined>("run-" + runId + ".json", () => undefined)
    return run?.version === 1 && run.runId === runId ? run : undefined
  }

  writeRun(run: RunState) {
    run.updated = Date.now()
    this.write("run-" + run.runId + ".json", run)
  }

  runsFor(owner: string): string[] {
    return this.read<Record<string, string[]>>("owners.json", () => ({}))[owner] ?? []
  }

  registerRun(owner: string, runId: string) {
    return this.serial(() => {
      const owners = this.read<Record<string, string[]>>("owners.json", () => ({}))
      owners[owner] = [...(owners[owner] ?? []).filter(id => id !== runId), runId].slice(-20)
      this.write("owners.json", owners)
      this.pruneRuns()
    })
  }

  private pruneRuns() {
    let dir: string
    try { dir = this.path() } catch { return }
    if (!existsSync(dir)) return
    const files = readdirSync(dir).filter(name => /^run-team-[a-f0-9]{16}\.json$/.test(name))
    if (files.length <= MAX_RUN_FILES) return
    const dated = files.map(name => {
      try { return { name, updated: (JSON.parse(readFileSync(this.path(name), "utf8")) as RunState).updated ?? 0 } }
      catch { return { name, updated: 0 } }
    }).sort((a, b) => a.updated - b.updated)
    for (const { name } of dated.slice(0, files.length - MAX_RUN_FILES)) rmSync(this.path(name), { force: true })
  }

  // Dispatch budget ---------------------------------------------------------

  dispatches(owner: string): number {
    return this.read<Record<string, number>>("dispatches.json", () => ({}))[owner] ?? 0
  }

  /** Reserve one dispatch. Returns false when the session budget is spent. */
  reserveDispatch(owner: string, limit: number): Promise<boolean> {
    return this.serial(() => {
      const counts = this.read<Record<string, number>>("dispatches.json", () => ({}))
      const used = counts[owner] ?? 0
      if (used >= limit) return false
      counts[owner] = used + 1
      this.write("dispatches.json", counts)
      return true
    })
  }

  /** Accepted milestones renew the budget: it stops a session that gets nowhere, not a long one that does. */
  renewDispatches(owner: string) {
    return this.serial(() => {
      const counts = this.read<Record<string, number>>("dispatches.json", () => ({}))
      delete counts[owner]
      this.write("dispatches.json", counts)
    })
  }

  // Project plan --------------------------------------------------------------

  project(): Project | undefined {
    const project = this.read<Project | undefined>("project.json", () => undefined)
    return project?.version === 1 && Array.isArray(project.milestones) ? project : undefined
  }

  /** Replace the plan with what `work` returns. A plan it replaces is kept beside it. */
  updateProject<T>(work: (project: Project | undefined) => { project?: Project; replaced?: Project; value: T }): Promise<T> {
    return this.serial(() => {
      if (existsSync(this.path("project.json")) && !this.project()) throw new Error("project.json in the team store is unreadable; it was left as it is")
      const { project, replaced, value } = work(this.project())
      if (replaced) this.write(replaced.id + ".json", replaced)
      if (project) this.write("project.json", project)
      return value
    })
  }

  // Lessons -----------------------------------------------------------------

  lessons(): LessonEntry[] {
    return this.read<{ entries: LessonEntry[] }>("lessons.json", () => ({ entries: [] })).entries
  }

  /**
   * Add lessons from one report. Duplicates corroborate: count is the number of distinct runs. With merge
   * (verified promotion), a rewording of a lesson already held counts for it, and a lesson that only restates
   * its task is dropped.
   */
  harvest(input: { run: string; task: string; specialist: string; model: string; lessons: Lesson[]; merge?: { taskText: string } }) {
    if (!input.lessons.length) return Promise.resolve([] as LessonEntry[])
    return this.serial(() => {
      const entries = this.lessons()
      const touched: LessonEntry[] = []
      const now = Date.now()
      for (const lesson of input.lessons) {
        if (input.merge && lesson.kind !== "skill_gap" && echoesTask(lesson.text, input.merge.taskText)) continue
        const id = lessonKey(input.specialist, lesson.kind, lesson.text)
        let entry = entries.find(e => e.id === id)
        if (!entry && input.merge) {
          entry = entries.find(e => e.specialist === input.specialist && e.kind === lesson.kind && rewords(e.text, lesson.text))
          if (entry) entry.variants = (entry.variants ?? 0) + 1
        }
        if (!entry) {
          entry = { id, specialist: input.specialist, kind: lesson.kind, text: lesson.text,
            ...(lesson.applies_to ? { applies_to: lesson.applies_to } : {}), count: 0, runs: [], sources: [],
            models: [], first: now, last: now, status: "inbox", useful: 0, wrong: 0,
            ...(/\d{2,}/.test(lesson.text) ? { specific: true as const } : {}) }
          entries.push(entry)
        }
        if (!entry.runs.includes(input.run)) {
          entry.runs = [...entry.runs, input.run].slice(-MAX_SOURCES)
          entry.count++
        }
        entry.sources = [...entry.sources.filter(s => !(s.run === input.run && s.task === input.task)),
          { run: input.run, task: input.task }].slice(-MAX_SOURCES)
        if (!entry.models.includes(input.model)) entry.models = [...entry.models, input.model].slice(-5)
        entry.last = now
        touched.push(entry)
      }
      this.write("lessons.json", { entries: this.bounded(entries) })
      return touched
    })
  }

  /**
   * Lessons a worker is asked to confirm once its own report is in: inbox lessons of its specialist that other workers
   * wrote, that could be tried and are not on trial, most corroborated first, then the newest.
   */
  candidates(specialist: string, run: string, task: string, limit = CANDIDATES): LessonEntry[] {
    return this.lessons().filter(e => e.specialist === specialist && e.status === "inbox" && e.kind !== "skill_gap" && e.wrong === 0 &&
      !e.specific && !e.sources.some(s => s.run === run && s.task === task))
      .sort((a, b) => b.sources.length - a.sources.length || b.count - a.count || b.last - a.last).slice(0, limit)
  }

  /**
   * A worker's confirmation of lessons other workers wrote: it becomes one more source for each, and one more run for a
   * lesson first written in another run. Workers confirm by ID, so corroboration does not depend on matching wording.
   */
  confirm(input: { run: string; task: string; model: string; ids: string[] }) {
    if (!input.ids.length) return Promise.resolve([] as LessonEntry[])
    return this.serial(() => {
      const entries = this.lessons()
      const touched: LessonEntry[] = []
      for (const id of new Set(input.ids)) {
        const entry = entries.find(e => e.id === id && e.status === "inbox")
        if (!entry || entry.sources.some(s => s.run === input.run && s.task === input.task)) continue
        if (!entry.runs.includes(input.run)) {
          entry.runs = [...entry.runs, input.run].slice(-MAX_SOURCES)
          entry.count++
        }
        entry.sources = [...entry.sources, { run: input.run, task: input.task }].slice(-MAX_SOURCES)
        if (!entry.models.includes(input.model)) entry.models = [...entry.models, input.model].slice(-5)
        entry.confirmed = (entry.confirmed ?? 0) + 1
        entry.last = Date.now()
        touched.push(entry)
      }
      if (touched.length) this.write("lessons.json", { entries })
      return touched
    })
  }

  private bounded(entries: LessonEntry[]) {
    if (entries.length <= MAX_LESSONS) return entries
    // Keep promoted lessons and the one on trial; evict the least corroborated, then the oldest.
    const keep = entries.filter(e => e.status === "promoted" || e.status === "trial")
    const rest = entries.filter(e => e.status !== "promoted" && e.status !== "trial").sort((a, b) => b.count - a.count || b.last - a.last)
    return [...keep, ...rest].slice(0, MAX_LESSONS)
  }

  rateLessons(run: string, task: string, rating: "useful" | "wrong" | "unused") {
    if (rating === "unused") return Promise.resolve()
    return this.serial(() => {
      const entries = this.lessons()
      let changed = false
      for (const entry of entries) {
        if (entry.sources.some(s => s.run === run && s.task === task)) { entry[rating]++; changed = true }
      }
      if (changed) this.write("lessons.json", { entries })
    })
  }

  // Playbooks ---------------------------------------------------------------

  playbook(specialist: string): Playbook {
    return this.read<Record<string, Playbook>>("playbooks.json", () => ({}))[specialist] ?? emptyPlaybook()
  }

  playbooks(): Record<string, Playbook> {
    return this.read<Record<string, Playbook>>("playbooks.json", () => ({}))
  }

  /** Move inbox lessons into their specialists' playbooks. Returns the promoted IDs. */
  promote(ids: string[], by: "owner" | "auto"): Promise<string[]> {
    return this.serial(() => {
      const entries = this.lessons()
      const books = this.playbooks()
      const promoted: string[] = []
      for (const id of ids) {
        const entry = entries.find(e => e.id === id)
        if (!entry || entry.status !== "inbox" || entry.kind === "skill_gap") continue
        const book = books[entry.specialist] ?? emptyPlaybook()
        book.entries = [...book.entries.filter(e => e.lesson !== id),
          { lesson: id, kind: entry.kind, text: entry.text, by, at: Date.now() }]
        book.revision = playbookRevision(book.entries)
        books[entry.specialist] = book
        entry.status = "promoted"
        promoted.push(id)
      }
      if (promoted.length) {
        this.write("playbooks.json", books)
        this.write("lessons.json", { entries })
      }
      return promoted
    })
  }

  // Trials ------------------------------------------------------------------

  /**
   * The note on trial for a specialist, starting one when none is: the most corroborated inbox lesson seen in
   * enough separate runs, never rated wrong, that cites no numbers. One note is tried at a time per specialist.
   */
  trialFor(specialist: string, minRuns: number): Promise<LessonEntry | undefined> {
    return this.serial(() => {
      const entries = this.lessons()
      const current = entries.find(e => e.specialist === specialist && e.status === "trial")
      if (current) return current
      // Reported in minRuns separate runs, or by one more separate worker than that within fewer runs: workers start
      // from fresh contexts, so several of them reaching the same advice is evidence too. The trial decides the rest.
      const next = entries.filter(e => e.specialist === specialist && e.status === "inbox" && e.kind !== "skill_gap" &&
        e.wrong === 0 && !e.specific && (e.count >= minRuns || e.sources.length > minRuns))
        .sort((a, b) => b.count - a.count || b.sources.length - a.sources.length || a.first - b.first)[0]
      if (!next) return undefined
      next.status = "trial"
      next.trial = { started: Date.now(), with: trialArm(), without: trialArm() }
      this.write("lessons.json", { entries })
      return next
    })
  }

  /**
   * Count one finished task toward the trial of the note it was or was not given, and toward the record of the
   * adopted notes it carried. Adopts or retires a note once both arms have enough tasks; retires an adopted note
   * whose tasks have since done clearly worse than the trial's tasks without it. Returns what changed.
   */
  trialOutcome(input: { specialist: string; notes: NonNullable<TaskState["notes"]>; problem: boolean; tokens: number; units?: number; tasks: number
    /** Tasks on each side after which a note with no measurable effect is retired. */
    max?: number }) {
    return this.serial(() => {
      const entries = this.lessons()
      const changed: { lesson: string; result: "adopted" | "retired"; reason: string }[] = []
      const add = (arm: TrialArm) => {
        arm.tasks++
        arm.problems += input.problem ? 1 : 0
        arm.tokens += input.tokens
        if (input.units) arm.units = (arm.units ?? 0) + input.units
        else arm.unitless = (arm.unitless ?? 0) + 1
        arm.samples = [...arm.samples ?? [], [input.tokens, input.units ?? 0] as [number, number]].slice(-MAX_SAMPLES)
      }
      const books = this.playbooks()
      const end = (entry: LessonEntry, result: "adopted" | "retired", reason: string) => {
        entry.status = result === "adopted" ? "promoted" : "retired"
        entry.trial = { ...entry.trial!, ended: Date.now(), result, reason }
        const book = books[entry.specialist] ?? emptyPlaybook()
        book.entries = result === "adopted"
          ? [...book.entries.filter(e => e.lesson !== entry.id), { lesson: entry.id, kind: entry.kind, text: entry.text, by: "trial", at: Date.now() }]
          : book.entries.filter(e => e.lesson !== entry.id)
        book.revision = playbookRevision(book.entries)
        books[entry.specialist] = book
        changed.push({ lesson: entry.id, result, reason })
      }
      const trial = input.notes.trial && entries.find(e => e.id === input.notes.trial!.lesson && e.status === "trial")
      if (trial?.trial) {
        const t = trial.trial
        add(input.notes.trial!.arm === "with" ? t.with : t.without)
        const decision = decideTrial(t, input.tasks, Math.max(input.tasks, input.max ?? 4 * input.tasks))
        if (decision) end(trial, decision.result, decision.reason)
      }
      for (const id of input.notes.adopted) {
        const entry = entries.find(e => e.id === id && e.status === "promoted" && e.trial?.result === "adopted")
        if (!entry) continue
        const t = entry.trial!
        t.after = t.after ?? trialArm()
        add(t.after)
        if (t.after.tasks >= 2 * input.tasks && rate(t.after) > rate(t.without) + REGRESSION) end(entry, "retired",
          "since adoption " + t.after.problems + " of " + t.after.tasks + " tasks had a problem, against " + t.without.problems + " of " +
          t.without.tasks + " without the note on trial")
      }
      this.write("lessons.json", { entries })
      if (changed.length) {
        this.write("playbooks.json", books)
        for (const specialist of new Set(changed.map(c => entries.find(e => e.id === c.lesson)!.specialist))) this.writeDraft(specialist, entries)
      }
      return changed
    })
  }

  /** Path of the draft skill holding a specialist's adopted notes. It is written for the user to review, never installed. */
  draftPath(specialist: string) {
    return this.path("skill-drafts", specialist, "SKILL.md")
  }

  /** Specialists with a draft skill, and how many adopted notes it holds. */
  drafts(): { specialist: string; path: string; notes: number }[] {
    const adopted = this.lessons().filter(e => e.status === "promoted" && e.trial?.result === "adopted")
    return [...new Set(adopted.map(e => e.specialist))].map(specialist => ({ specialist, path: this.draftPath(specialist),
      notes: adopted.filter(e => e.specialist === specialist).length })).filter(d => existsSync(d.path))
  }

  private writeDraft(specialist: string, entries: LessonEntry[]) {
    const adopted = entries.filter(e => e.specialist === specialist && e.status === "promoted" && e.trial?.result === "adopted")
    const file = this.draftPath(specialist)
    if (!adopted.length) { rmSync(file, { force: true }); return }
    atomicWriteFile(file, [
      "---",
      "name: alg-" + specialist + "-field-notes",
      "description: Field notes the ALG team verified for its " + specialist + " specialist. A draft for review; the plugin does not install it.",
      "---",
      "",
      "# " + specialist + " field notes (draft)",
      "",
      "Workers proposed each note in separate runs. The plugin then gave it to about half of this specialist's later tasks",
      "and adopted it because those tasks had no more problems (failed checks, miscounted slices, unusable reports) than the",
      "rest and did not cost more. The task you are given takes precedence over any note.",
      "",
      ...adopted.flatMap(e => ["- (" + e.kind + ") " + e.text, "  Evidence: " + draftEvidence(e) + "."]),
      "",
    ].join("\n"))
  }

  retire(ids: string[]): Promise<string[]> {
    return this.serial(() => {
      const entries = this.lessons()
      const books = this.playbooks()
      const retired: string[] = []
      for (const id of ids) {
        const entry = entries.find(e => e.id === id)
        if (!entry || entry.status === "retired") continue
        const book = books[entry.specialist]
        if (book) {
          book.entries = book.entries.filter(e => e.lesson !== id)
          book.revision = playbookRevision(book.entries)
        }
        entry.status = "retired"
        retired.push(id)
      }
      if (retired.length) {
        this.write("playbooks.json", books)
        this.write("lessons.json", { entries })
        for (const specialist of new Set(retired.map(id => entries.find(e => e.id === id)!.specialist))) this.writeDraft(specialist, entries)
      }
      return retired
    })
  }

  // Scoreboard --------------------------------------------------------------

  scoreboard(): ScoreRow[] {
    return Object.values(this.read<Record<string, ScoreRow>>("scoreboard.json", () => ({})))
  }

  score(key: { specialist: string; playbook: string; model: string }, update: Partial<Record<Exclude<keyof ScoreRow, "specialist" | "playbook" | "model">, number>>) {
    return this.serial(() => {
      const rows = this.read<Record<string, ScoreRow>>("scoreboard.json", () => ({}))
      const id = [key.specialist, key.playbook, key.model].join("|")
      const row = rows[id] ?? { ...key, dispatched: 0, reported: 0, invalid: 0, failed: 0, check_pass: 0, check_fail: 0,
        check_inconclusive: 0, useful: 0, wrong: 0, unused: 0, tokens_in: 0, tokens_out: 0, ms: 0 }
      const same = Object.values(rows).filter(r => r.specialist === key.specialist && r.model === key.model)
      if (update.check_pass) row.check_streak = streakOf(row, same) + update.check_pass
      for (const [name, delta] of Object.entries(update)) {
        (row as unknown as Record<string, number>)[name] = ((row as unknown as Record<string, number>)[name] ?? 0) + (delta ?? 0)
      }
      if (update.check_fail) for (const r of [...same, row]) r.check_streak = 0
      rows[id] = row
      this.write("scoreboard.json", rows)
    })
  }

  /** Independent check verdicts on each specialist's reports, per model, over every playbook revision. */
  checkRecords(): CheckRecord[] {
    const records = new Map<string, CheckRecord>()
    const rows = this.scoreboard()
    for (const row of rows) {
      const key = row.specialist + "|" + row.model
      const record = records.get(key) ?? { specialist: row.specialist, model: row.model, pass: 0, fail: 0, inconclusive: 0, streak: 0 }
      record.pass += row.check_pass
      record.fail += row.check_fail
      record.inconclusive += row.check_inconclusive
      record.streak += streakOf(row, rows.filter(r => r.specialist === row.specialist && r.model === row.model))
      records.set(key, record)
    }
    return [...records.values()].filter(record => record.pass + record.fail + record.inconclusive > 0)
  }

  // Verified facts ------------------------------------------------------------

  facts(): FactEntry[] {
    return this.read<{ entries: FactEntry[] }>("facts.json", () => ({ entries: [] })).entries
  }

  fact(kind: FactEntry["kind"], specialist: string, model: string): FactEntry | undefined {
    const id = factKey(kind, specialist, model)
    return this.facts().find(entry => entry.id === id)
  }

  /**
   * Record one measured slice. Slices of a new run that the fact mispredicted by more than AGREEMENT, or that
   * overflowed where it predicted room, replace the observations of earlier runs: the newest source wins.
   */
  observe(input: { specialist: string; model: string; context: number; observation: SliceObservation }): Promise<FactEntry> {
    return this.serial(() => {
      const entries = this.facts()
      const { observation } = input
      const id = factKey("slice_cost", input.specialist, input.model)
      let entry = entries.find(e => e.id === id)
      if (!entry) {
        entry = { id, kind: "slice_cost", specialist: input.specialist, model: input.model, context: input.context, status: "measured",
          base: 0, fixed: 0, per_unit: 0, runs: [], observations: [], overflows: 0, contradictions: 0,
          first: observation.at, last: observation.at }
        entries.push(entry)
      }
      const earlier = entry.observations.filter(o => o.run !== observation.run)
      const prior = sliceModel(earlier)
      if (prior && earlier.length) {
        const predicted = predictPeak(prior, observation.units)
        // One worker that rereads its records is not a new source. A run contradicts the fact when the median of its
        // measured slices (once it has CONTRADICTION_SLICES) is outside the agreement band, or when a slice overflowed
        // that the fact said would fit easily.
        const mine = [...entry.observations.filter(o => o.run === observation.run), observation].filter(o => !o.overflowed && o.units > 0)
        const ratios = mine.map(o => o.peak / predictPeak(prior, o.units)).sort((a, b) => a - b)
        const median = ratios.length ? ratios[Math.floor((ratios.length - 1) / 2)]! : 1
        const disagrees = observation.overflowed ? predicted < 0.8 * input.context
          : ratios.length >= CONTRADICTION_SLICES && (median > AGREEMENT || median < 1 / AGREEMENT)
        if (disagrees) {
          entry.contradictions++
          entry.observations = entry.observations.filter(o => o.run === observation.run)
          entry.runs = entry.runs.filter(run => run === observation.run)
        }
      }
      entry.observations = [...entry.observations, observation].slice(-MAX_OBSERVATIONS)
      if (!entry.runs.includes(observation.run)) entry.runs = [...entry.runs, observation.run].slice(-MAX_FACT_RUNS)
      if (observation.overflowed) entry.overflows++
      const model = sliceModel(entry.observations)
      if (model) Object.assign(entry, { base: Math.round(model.base), fixed: Math.round(model.fixed), per_unit: Number(model.per_unit.toFixed(2)) })
      entry.status = entry.runs.length >= 2 ? "confirmed" : "measured"
      entry.context = input.context
      entry.last = observation.at
      const kept = entries.sort((a, b) => b.last - a.last).slice(0, MAX_FACTS)
      this.write("facts.json", { entries: kept })
      return entry
    })
  }
}
