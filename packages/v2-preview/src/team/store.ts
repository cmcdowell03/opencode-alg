import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { atomicWriteFile, runContainedPath } from "../../../../src/store.ts"
import type { Lesson, LessonKind, Report, VerdictResult } from "./report.ts"

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

export type TokenUse = { input: number; output: number; reasoning: number; cacheRead: number }
export const noTokens = (): TokenUse => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0 })
export function addTokens(into: TokenUse, add: TokenUse): TokenUse {
  into.input += add.input; into.output += add.output; into.reasoning += add.reasoning; into.cacheRead += add.cacheRead
  return into
}

export type StageKind = "work" | "repair" | "check" | "recheck"
export type Stage = { kind: StageKind; sessionId: string; promptId: string; started: number; agent: string; model: string }
export type TaskStatus = "waiting" | "working" | "repairing" | "checking" | "done" | "failed" | "invalid" | "blocked" | "skipped"
export const TERMINAL: ReadonlySet<TaskStatus> = new Set(["done", "failed", "invalid", "blocked", "skipped"])
export type AttemptRecord = { attempt: number; worker: string; checker?: string; verdict?: VerdictResult; invalid?: boolean; error?: string }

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
  tasks: TaskState[]
  /** Fan-out tasks by id. With reduce, the host combines the slices' data. */
  fans?: Record<string, FanState>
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

/** A specialist whose checked reports on a model have passed this many times, and never failed, has a trusted record. */
export const TRUSTED_PASSES = 10
/** Slices checked in a sized fan-out of a specialist with a trusted record. */
export const TRUSTED_SAMPLE = 2
export type CheckRecord = { specialist: string; model: string; pass: number; fail: number; inconclusive: number }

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
  status: "inbox" | "promoted" | "retired"
  useful: number
  wrong: number
}

export type PlaybookEntry = { lesson: string; kind: LessonKind; text: string; by: "owner" | "auto"; at: number }
export type Playbook = { revision: string; entries: PlaybookEntry[] }

export type ScoreRow = {
  specialist: string; playbook: string; model: string
  dispatched: number; reported: number; invalid: number; failed: number
  check_pass: number; check_fail: number; check_inconclusive: number
  useful: number; wrong: number; unused: number
  tokens_in: number; tokens_out: number; ms: number
}

const MAX_LESSONS = 500
const MAX_RUN_FILES = 200
const MAX_SOURCES = 10

const emptyPlaybook = (): Playbook => ({ revision: "none", entries: [] })
export const playbookRevision = (entries: PlaybookEntry[]) =>
  entries.length ? sha256(JSON.stringify(entries.map(e => [e.kind, e.text]))).slice(0, 12) : "none"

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

  // Lessons -----------------------------------------------------------------

  lessons(): LessonEntry[] {
    return this.read<{ entries: LessonEntry[] }>("lessons.json", () => ({ entries: [] })).entries
  }

  /** Add lessons from one report. Duplicates corroborate: count is the number of distinct runs. */
  harvest(input: { run: string; task: string; specialist: string; model: string; lessons: Lesson[] }) {
    if (!input.lessons.length) return Promise.resolve([] as LessonEntry[])
    return this.serial(() => {
      const entries = this.lessons()
      const touched: LessonEntry[] = []
      const now = Date.now()
      for (const lesson of input.lessons) {
        const id = lessonKey(input.specialist, lesson.kind, lesson.text)
        let entry = entries.find(e => e.id === id)
        if (!entry) {
          entry = { id, specialist: input.specialist, kind: lesson.kind, text: lesson.text,
            ...(lesson.applies_to ? { applies_to: lesson.applies_to } : {}), count: 0, runs: [], sources: [],
            models: [], first: now, last: now, status: "inbox", useful: 0, wrong: 0 }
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

  private bounded(entries: LessonEntry[]) {
    if (entries.length <= MAX_LESSONS) return entries
    // Keep promoted lessons; evict the least corroborated, then the oldest.
    const keep = entries.filter(e => e.status === "promoted")
    const rest = entries.filter(e => e.status !== "promoted").sort((a, b) => b.count - a.count || b.last - a.last)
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
      for (const [name, delta] of Object.entries(update)) {
        (row as unknown as Record<string, number>)[name] = ((row as unknown as Record<string, number>)[name] ?? 0) + (delta ?? 0)
      }
      rows[id] = row
      this.write("scoreboard.json", rows)
    })
  }

  /** Independent check verdicts on each specialist's reports, per model, over every playbook revision. */
  checkRecords(): CheckRecord[] {
    const records = new Map<string, CheckRecord>()
    for (const row of this.scoreboard()) {
      const key = row.specialist + "|" + row.model
      const record = records.get(key) ?? { specialist: row.specialist, model: row.model, pass: 0, fail: 0, inconclusive: 0 }
      record.pass += row.check_pass
      record.fail += row.check_fail
      record.inconclusive += row.check_inconclusive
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
        const ratio = observation.peak / predicted
        const disagrees = observation.overflowed ? predicted < 0.8 * input.context
          : observation.units > 0 && (ratio > AGREEMENT || ratio < 1 / AGREEMENT)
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
