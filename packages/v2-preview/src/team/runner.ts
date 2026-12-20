import { z } from "zod"
import { modelKey, specialistIdSchema, specialistModel, type ModelRef, type Specialist, type TeamConfig } from "./config.ts"
import { commandsSchema } from "./project.ts"
import { acceptancePrompt, checkerPrompt, confirmPrompt, fixPrompt, playbookText, UNITS_READ, workerPrompt } from "./prompt.ts"
import { DATA_REQUIRED, normalizedAnswer, parseConfirms, parseReport, repairPrompt, type ParsedReport, type Report } from "./report.ts"
import { addTokens, noTokens, playbookRevision, predictPeak, sha256, sliceSize, trustedRecord, AGREEMENT, CONFIRM_ASKS, TERMINAL, TRUSTED_SAMPLE, type CheckRecord, type FactEntry, type FanSizing, type RunState, type StageKind,
  type TaskState, type TeamStore, type TokenUse } from "./store.ts"
import { commandDirectory, commandFailure, passed, runCommand, type CommandResult } from "./verify.ts"

/** Prompt tokens of a worker's first and fullest request, as the host counted them. */
export type PromptSizes = { first: number; peak: number }
export type WorkerReply =
  | { state: "done"; text: string; tokens: TokenUse; overflowed?: boolean; context?: PromptSizes }
  | { state: "pending" }
  | { state: "failed"; reason: string; tokens: TokenUse; overflowed?: boolean; context?: PromptSizes }

/** Host operations the runner needs. The plugin implements it over OpenCode 2 sessions. */
export interface WorkerPort {
  open(input: { sessionId: string; agent: string; model?: ModelRef; title: string; marker: string; deny: string[] }): Promise<void>
  send(input: { sessionId: string; promptId: string; text: string; skills: string[]; marker: string }): Promise<void>
  reply(input: { sessionId: string; promptId: string; since: number; until: number; signal: AbortSignal }): Promise<WorkerReply>
  stop?(sessionId: string): Promise<void>
}

const taskId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/i)
export const taskInputSchema = z.object({
  id: taskId,
  specialist: specialistIdSchema,
  task: z.string().trim().min(1).max(4000),
  /** Commands the plugin runs after the worker's report. The task is done only if all exit 0. */
  verify: commandsSchema.optional(),
  cwd: z.string().trim().min(1).max(200).optional(),
  depends_on: z.array(taskId).max(8).optional(),
  items: z.array(z.string().trim().min(1).max(300)).min(1).max(24).optional(),
  /** Fan out over a numbered range: one slice of `size` per worker, both ends included. */
  range: z.object({
    from: z.number().int().min(0).max(1_000_000_000),
    to: z.number().int().min(0).max(1_000_000_000),
    size: z.number().int().min(1).max(1_000_000_000),
  }).strict().optional(),
  /** The host adds up the numbers each slice reports in data. */
  reduce: z.enum(["sum"]).optional(),
  check: z.object({
    specialist: specialistIdSchema,
    max_attempts: z.number().int().min(1).max(4).optional(),
    /** Check only this many slices of a fan-out. */
    sample: z.number().int().min(1).max(64).optional(),
  }).strict().optional(),
}).strict()
/** No configuration allows more workers in one run than this. */
const MAX_SLICES = 64

function rangeItems(range: { from: number; to: number; size: number }) {
  const items: string[] = []
  for (let start = range.from; start <= range.to; start += range.size) items.push(start + "-" + Math.min(range.to, start + range.size - 1))
  return items
}

/** The first and last unit of a range slice. */
function bounds(item: string) {
  const [from, to] = item.split("-").map(Number)
  return { from: from!, to: to! }
}
const unitsOf = (item: string) => bounds(item).to - bounds(item).from + 1

/** What planning needs to size range fan-outs from measurements. */
export type SizingPlan = {
  target: number
  /** Context limit in tokens of a model key, when the host reports one. */
  context(model: string): number | undefined
  fact(specialist: string, model: string): FactEntry | undefined
  /** Independent check verdicts the specialist's reports received on this model. */
  record?(specialist: string, model: string): CheckRecord | undefined
}

/** Which slices of a fan-out get the check: spread evenly, starting at a point fixed by the run. */
function sampled(count: number, sample: number | undefined, seed: string) {
  if (!sample || sample >= count) return undefined
  const start = parseInt(sha256(seed).slice(0, 8), 16)
  const picks = Array.from({ length: sample }, (_, i) => (start + Math.floor(i * count / sample)) % count)
  // Two or more checks cover odd and even slices alike: a note on trial goes to every other slice of a fan-out.
  if (sample >= 2 && picks.every(p => p % 2 === picks[0]! % 2)) picks[1] = picks[1]! + 1 < count ? picks[1]! + 1 : picks[1]! - 1
  return new Set(picks)
}
export const runInputSchema = z.object({
  goal: z.string().trim().min(1).max(1000).optional(),
  tasks: z.array(taskInputSchema).min(1).max(16),
}).strict()
export type RunInput = z.input<typeof runInputSchema>

export class PlanError extends Error {}

/** Validate a run request against the roster and expand fan-out items. */
export function planRun(input: RunInput, roster: Map<string, Specialist>, config: TeamConfig,
    owner: string, runId: string, ownerModel?: ModelRef, sizing?: SizingPlan): RunState {
  const parsed = runInputSchema.safeParse(input)
  if (!parsed.success) throw new PlanError("Invalid tasks: " + parsed.error.issues.slice(0, 3).map(i => i.path.join(".") + " " + i.message).join("; "))
  const tasks = parsed.data.tasks
  const ids = new Set<string>()
  for (const task of tasks) {
    if (ids.has(task.id)) throw new PlanError("Duplicate task id " + task.id)
    ids.add(task.id)
  }
  /** Range fan-outs the plugin sizes: the slice size it starts with and how it chose it. */
  const cuts = new Map<string, { size: number; sizing: FanSizing }>()
  for (const task of tasks) {
    const specialist = roster.get(task.specialist)
    if (!specialist) throw new PlanError("Unknown specialist " + task.specialist + " in task " + task.id)
    if (specialist.kind !== "worker") throw new PlanError("Task " + task.id + " uses checker " + task.specialist + "; checkers run through check")
    for (const dep of task.depends_on ?? []) {
      if (dep === task.id || !ids.has(dep)) throw new PlanError("Task " + task.id + " depends on unknown task " + dep)
    }
    if (task.check) {
      const checker = roster.get(task.check.specialist)
      if (!checker || checker.kind !== "checker") throw new PlanError("Task " + task.id + " check needs a checker specialist")
      if (checker.id === specialist.id || checker.agent === specialist.agent) {
        throw new PlanError("Task " + task.id + " cannot be checked by its own specialist or agent")
      }
    }
    if ((task.verify || task.cwd) && !config.development) throw new PlanError("Task " + task.id + " uses verify, which this configuration does not have")
    if (task.cwd && !task.verify) throw new PlanError("Task " + task.id + " has cwd without verify")
    if (specialist.writes && !task.verify) {
      throw new PlanError("Task " + task.id + " changes files, so it needs verify: commands that fail while the work is wrong, such as a test, a build or a type check")
    }
    if (task.range && (task.verify || specialist.writes)) throw new PlanError("Task " + task.id + " changes files or runs commands; use items, not range")
    if (task.items && task.range) throw new PlanError("Task " + task.id + " has both items and range; use one")
    if (task.range) {
      if (task.range.to < task.range.from) throw new PlanError("Task " + task.id + " range ends before it starts")
      const units = task.range.to - task.range.from + 1
      const count = Math.ceil(units / task.range.size)
      // Say what would fit, so the owner can correct the plan in one step.
      const most = Math.min(MAX_SLICES, config.maxWorkersPerRun)
      const model = modelKey(specialistModel(config, specialist, ownerModel))
      const context = sizing?.context(model)
      if (sizing && context) {
        // The smallest size that keeps the range within one run.
        const least = Math.ceil(units / most)
        const fact = sizing.fact(specialist.id, model)
        const measured = fact ? sliceSize(fact, context, sizing.target) : undefined
        if (fact && measured) {
          const size = Math.min(units, Math.max(least, measured))
          cuts.set(task.id, { size, sizing: { basis: "fact", asked: task.range.size, used: size, context, fact: fact.id,
            model: { base: fact.base, fixed: fact.fixed, per_unit: fact.per_unit } } })
        } else {
          // Nothing measured yet: one slice of the asked size goes first, and the rest is cut from what it measured.
          const size = Math.min(units, Math.max(least, task.range.size))
          cuts.set(task.id, { size, sizing: { basis: "probe", asked: task.range.size, context, probes: 1,
            ...(size < units ? { pending: { from: task.range.from + size, to: task.range.to } } : { used: size }) } })
        }
      } else if (count > most) {
        throw new PlanError("Task " + task.id + " range makes " + count + " slices and at most " + most +
          " fit in one run; use a size of at least " + Math.ceil((task.range.to - task.range.from + 1) / most))
      }
    }
    if (task.reduce && !task.items && !task.range) throw new PlanError("Task " + task.id + " reduce needs range or items")
    if (task.check?.sample && !task.items && !task.range) throw new PlanError("Task " + task.id + " check sample needs range or items")
  }
  const slices = new Map(tasks.map(task => {
    const cut = cuts.get(task.id)
    const range = task.range && cut ? { from: task.range.from, to: cut.sizing.pending ? cut.sizing.pending.from - 1 : task.range.to, size: cut.size }
      : task.range
    return [task.id, task.items ?? (range ? rangeItems(range) : undefined)]
  }))
  // Slices the plugin adds later are numbered after these; no other task may take those ids.
  for (const id of cuts.keys()) {
    const taken = tasks.find(task => task.id !== id && task.id.startsWith(id + "-") && /^\d+$/.test(task.id.slice(id.length + 1)))
    if (taken) throw new PlanError("Task " + taken.id + " collides with the slices of " + id + "; rename it")
  }
  // Reject cycles before expansion.
  const indegree = new Map(tasks.map(t => [t.id, (t.depends_on ?? []).length]))
  const queue = tasks.filter(t => !indegree.get(t.id)).map(t => t.id)
  let seen = 0
  while (queue.length) {
    const id = queue.shift()!
    seen++
    for (const t of tasks) if ((t.depends_on ?? []).includes(id)) {
      indegree.set(t.id, indegree.get(t.id)! - 1)
      if (indegree.get(t.id) === 0) queue.push(t.id)
    }
  }
  if (seen !== tasks.length) throw new PlanError("Task dependencies contain a cycle")

  const expanded = new Map<string, string[]>()
  for (const task of tasks) expanded.set(task.id, slices.get(task.id)?.map((_, i) => task.id + "-" + (i + 1)) ?? [task.id])
  const all = [...expanded.values()].flat()
  if (new Set(all).size !== all.length) throw new PlanError("Expanded task ids collide; rename tasks that end in -<number>")
  if (all.length > config.maxWorkersPerRun) {
    throw new PlanError("Run needs " + all.length + " workers; the limit is " + config.maxWorkersPerRun)
  }
  // Tasks asking the same question (without a fan-out) form an agreement group.
  const question = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase()
  const firstAsked = new Map<string, { id: string; count: number }>()
  for (const task of tasks) if (!slices.get(task.id)) {
    const seen = firstAsked.get(question(task.task))
    if (seen) seen.count++
    else firstAsked.set(question(task.task), { id: task.id, count: 1 })
  }
  const states: TaskState[] = []
  const fans: NonNullable<RunState["fans"]> = {}
  for (const task of tasks) {
    const items = slices.get(task.id)
    const asked = items ? undefined : firstAsked.get(question(task.task))
    const group = asked && asked.count > 1 ? "same:" + asked.id : task.id
    const depends = (task.depends_on ?? []).flatMap(dep => expanded.get(dep)!)
    const specialist = roster.get(task.specialist)!
    const check = task.check ? { check: { specialist: task.check.specialist, max_attempts: task.check.max_attempts ?? 2 } } : {}
    const base = {
      group, specialist: task.specialist, task: task.task, depends_on: depends,
      status: "waiting" as const, attempt: 1, repaired: false, playbook: "none",
      model: modelKey(specialistModel(config, specialist, ownerModel)), tokens: noTokens(), ms: 0, history: [],
      ...(specialist.writes ? { writes: true as const } : {}),
      ...(task.verify ? { verify: { commands: task.verify.map(command => ({ command, ...(task.cwd ? { cwd: task.cwd } : {}) })),
        max_attempts: config.development!.verifyAttempts } } : {}),
    }
    if (!items) { states.push({ ...base, ...check, id: task.id }); continue }
    const cut = cuts.get(task.id)
    // A sized fan-out of a specialist whose recent checked reports on this model all passed checks only a few slices.
    const record = cut && task.check ? sizing?.record?.(task.specialist, base.model) : undefined
    const trusted = record && trustedRecord(record) && (task.check!.sample ?? Infinity) > TRUSTED_SAMPLE
      ? { asked: task.check!.sample, passed: record.pass } : undefined
    const sample = trusted ? TRUSTED_SAMPLE : task.check?.sample
    fans[task.id] = { ...(task.reduce ? { reduce: task.reduce } : {}), ...(cut ? { sizing: cut.sizing } : {}),
      ...(cut && task.check ? { check: { specialist: task.check.specialist, max_attempts: task.check.max_attempts ?? 2,
        ...(sample !== undefined ? { sample } : {}), ...(trusted ? { trusted } : {}) } } : {}) }
    const checked = sampled(items.length, sample, runId + "\0" + task.id)
    items.forEach((item, i) => states.push({ ...base, ...(!checked || checked.has(i) ? check : {}),
      id: task.id + "-" + (i + 1), item, fan: task.id, tokens: noTokens(), history: [], ...(task.range ? { units: unitsOf(item) } : {}) }))
  }
  const now = Date.now()
  return { version: 1, runId, owner, ...(parsed.data.goal ? { goal: parsed.data.goal } : {}),
    created: now, updated: now, status: "running", tasks: states, ...(Object.keys(fans).length ? { fans } : {}) }
}

/** Slices of a reducing fan-out must report numbers. */
export const needsData = (run: RunState, task: TaskState) => !!(task.fan && run.fans?.[task.fan]?.reduce)

/** Slices of a reducing range the plugin sized: their worker reports how many units it read, and the plugin checks it. */
export const checksUnits = (run: RunState, task: TaskState) =>
  needsData(run, task) && task.units !== undefined && !!task.item && !!run.fans?.[task.fan!]?.sizing

/** Why a slice's units_read is refused, or undefined when it matches the slice. */
export function unitsProblem(task: TaskState, data: Report["data"]): string | undefined {
  const read = data?.[UNITS_READ]
  if (read === task.units) return undefined
  const [from, to] = task.item!.split("-")
  return (typeof read === "number" ? "data." + UNITS_READ + " is " + read : "data." + UNITS_READ + " is missing") + ", but your slice " +
    task.item + " holds " + task.units + " units. From what you read, find which units you counted; remove any outside " + from + " to " + to +
    " or counted twice from every number, add any you missed, and set " + UNITS_READ + " to the units you actually read."
}

/** Re-open the tasks of a finished run that did not finish, so the same run can be continued. */
export function reopen(run: RunState): number {
  if (run.expired || run.acceptance) return 0
  let reopened = 0
  for (const task of run.tasks) {
    if (!TERMINAL.has(task.status) || task.status === "done" || task.superseded) continue
    task.status = "waiting"
    task.error = undefined
    task.stage = undefined
    task.retried = 0
    task.repaired = false
    // Its commands get their attempts again. What failed last stays in the next worker's prompt.
    if (task.verify) { task.attempt = 1; task.verifyFails = 0 }
    reopened++
  }
  if (reopened) run.status = "running"
  return reopened
}

/** The plugin's own run of a task's commands. */
type Verified = { state: "verified"; results: CommandResult[] }
type Settled = { task: TaskState; stage: NonNullable<TaskState["stage"]>; reply: WorkerReply | Verified }

/** Workers share one set of files. Whoever changes them, or judges them by running commands, does so alone in its project. */
export class WriterTurn {
  private holder: string | undefined
  private next = Promise.withResolvers<void>()
  get held() { return this.holder !== undefined }
  take(key: string) {
    if (this.holder !== undefined && this.holder !== key) return false
    this.holder = key
    return true
  }
  release(key: string) {
    if (this.holder !== key) return
    this.holder = undefined
    const { resolve } = this.next
    this.next = Promise.withResolvers<void>()
    resolve()
  }
  released() { return this.next.promise }
}
const exclusive = (task: TaskState) => !!(task.writes || task.verify || task.accept)
const turnKey = (run: RunState, task: TaskState) => run.runId + "/" + task.id
/** Acceptance checks may go this far past a spent budget, so that finished work can still be accepted. */
const ACCEPTANCE_RESERVE = 8

export type RunnerDeps = {
  port: WorkerPort
  store: TeamStore
  config: TeamConfig
  roster: Map<string, Specialist>
  newId(): string
  sessionPrefix: string
  ownerModel?: ModelRef
  onProgress?(run: RunState): void
  /** Shared by every run of a project. */
  writer?: WriterTurn
  /** The project folder, where commands run. */
  directory?: string
  execute?: typeof runCommand
}

export const HARD_LIMIT_MS = 4 * 3_600_000
const expired = (run: RunState) => Date.now() >= run.created + HARD_LIMIT_MS

export class TeamRunner {
  private readonly writer: WriterTurn
  constructor(private readonly deps: RunnerDeps) { this.writer = deps.writer ?? new WriterTurn() }

  /** Advance the run until every task is terminal, the deadline passes or the signal aborts. */
  async execute(run: RunState, until: number, signal: AbortSignal): Promise<RunState> {
    try { return await this.advance(run, until, signal) }
    finally { for (const task of run.tasks) this.writer.release(turnKey(run, task)) }
  }

  private async advance(run: RunState, until: number, signal: AbortSignal): Promise<RunState> {
    // A short observation window can be resumed. The run's absolute limit
    // still applies after restart, before reading or launching any children.
    if (expired(run)) {
      await this.cancel(run, true)
      return run
    }
    if (signal.aborted || Date.now() >= until || run.status !== "running") return run
    const inflight = new Map<string, Promise<Settled>>()
    const watch = (task: TaskState) => {
      if (run.status !== "running" || signal.aborted || !task.stage) return
      const stage = task.stage
      inflight.set(task.id, (stage.kind === "verify" ? this.runCommands(task, until, signal)
        : this.deps.port.reply({ sessionId: stage.sessionId, promptId: stage.promptId, since: stage.started, until, signal }))
        .catch((error: unknown) => ({ state: "failed" as const, reason: message(error), tokens: noTokens() }))
        .then(reply => ({ task, stage, reply })))
    }
    for (const task of run.tasks) if (task.stage && !TERMINAL.has(task.status)) {
      if (exclusive(task) && !this.writer.take(turnKey(run, task))) {
        // Another run took the turn while this one was not being followed. Its worker stops, and the task waits again.
        const { sessionId } = task.stage
        task.stage = undefined
        task.status = "waiting"
        if (sessionId) await this.deps.port.stop?.(sessionId)
      } else watch(task)
    }
    // A run resumed after a restart may hold a probe that finished while nothing was cutting the rest.
    for (const task of [...run.tasks]) if (task.fan && run.fans?.[task.fan]?.sizing?.pending) await this.adapt(run, task)

    while (!signal.aborted && run.status === "running" && Date.now() < until) {
      const queued = await this.launchReady(run, inflight.size, watch, signal)
      if ((!inflight.size && !queued) || signal.aborted || run.status !== "running") break
      const waiting = new AbortController()
      const next = await Promise.race([...inflight.values(),
        ...(queued ? [this.turnFree(until, AbortSignal.any([signal, waiting.signal]))] : [])])
      waiting.abort()
      if (!next) continue
      inflight.delete(next.task.id)
      if (expired(run)) break
      if (next.reply.state === "pending") {
        if (Date.now() >= until || signal.aborted) break
        watch(next.task)
        continue
      }
      // A cancelled or superseded stage is ignored.
      if (next.task.stage !== next.stage || run.status !== "running") continue
      if (next.reply.state === "verified") await this.settleCommands(run, next.task, next.stage, next.reply.results, watch)
      else await this.settle(run, next.task, next.stage, next.reply, watch)
      if (TERMINAL.has(next.task.status)) this.writer.release(turnKey(run, next.task))
      if (run.status !== "running") break
      await this.adapt(run, next.task)
      await this.scoreNotes(run, next.task)
      this.persist(run)
    }
    if (run.status === "running" && run.tasks.every(task => TERMINAL.has(task.status))) run.status = "done"
    if (run.status === "running" && expired(run)) {
      await this.cancel(run, true)
      return run
    }
    this.persist(run)
    return run
  }

  async cancel(run: RunState, timedOut = false) {
    if (run.status !== "running") return
    run.status = "cancelled"
    if (timedOut) run.expired = true
    const sessions: string[] = []
    for (const task of run.tasks) {
      if (TERMINAL.has(task.status)) continue
      const stage = task.stage
      task.stage = undefined
      task.status = "skipped"
      task.error = timedOut ? "team time limit reached" : "cancelled"
      if (stage?.sessionId) sessions.push(stage.sessionId)
    }
    // Close the ledger and notify waiters before the first interrupt can block.
    this.persist(run)
    await Promise.allSettled(sessions.map(async id => this.deps.port.stop?.(id)))
  }

  private persist(run: RunState) {
    this.deps.store.writeRun(run)
    try { this.deps.onProgress?.(run) } catch { /* A display problem cannot invalidate a committed transition. */ }
  }

  /** Start what can start. True when a task only waits for its turn to change files or run commands. */
  private async launchReady(run: RunState, active: number, watch: (task: TaskState) => void, signal: AbortSignal): Promise<boolean> {
    const byId = new Map(run.tasks.map(task => [task.id, task]))
    let changed = true
    let queued = false
    while (changed && !signal.aborted) {
      changed = false
      queued = false
      for (const task of run.tasks) {
        if (signal.aborted || run.status !== "running" || expired(run)) return false
        if (task.status !== "waiting") continue
        const deps = task.depends_on.map(id => byId.get(id)!)
        const broken = deps.find(dep => TERMINAL.has(dep.status) && dep.status !== "done")
        if (broken) {
          task.status = "blocked"
          task.error = "dependency " + broken.id + " ended " + broken.status
          changed = true
          continue
        }
        if (!deps.every(dep => dep.status === "done")) continue
        if (active >= this.deps.config.concurrency) return queued
        if (exclusive(task) && !this.writer.take(turnKey(run, task))) { queued = true; continue }
        if (task.accept) { this.beginCommands(run, task, ""); watch(task); active++ }
        else if (await this.start(run, task, "work")) { watch(task); active++ }
        else this.writer.release(turnKey(run, task))
        changed = true
      }
    }
    return queued
  }

  /** Resolves when the turn is free, or at once when it already is. */
  private async turnFree(until: number, signal: AbortSignal): Promise<undefined> {
    const ms = until - Date.now()
    if (!this.writer.held || signal.aborted || ms <= 0) return undefined
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => resolve(), { once: true })
    await Promise.race([this.writer.released(), promise])
    clearTimeout(timer)
    return undefined
  }

  // Commands --------------------------------------------------------------

  private beginCommands(run: RunState, task: TaskState, sessionId: string) {
    task.stage = { kind: "verify", sessionId, promptId: "", started: Date.now(), agent: "plugin", model: task.model }
    task.status = "verifying"
    this.persist(run)
  }

  private async runCommands(task: TaskState, until: number, signal: AbortSignal): Promise<Verified | { state: "pending" }> {
    const { directory, config, execute = runCommand } = this.deps
    const results: CommandResult[] = []
    for (const { command, cwd } of task.verify!.commands) {
      try {
        results.push(await execute(command, { cwd: commandDirectory(directory!, cwd), signal,
          timeoutMs: Math.max(1, Math.min(config.development?.verifyTimeoutMs ?? 600_000, until - Date.now())) }))
      } catch (error) {
        results.push({ command, exit: 126, ms: 0, output: message(error) })
      }
      if (signal.aborted || Date.now() >= until) return { state: "pending" }
      // A worker fixes one failure at a time; a milestone's verdict names all of them.
      if (results.at(-1)!.exit !== 0 && !task.accept) break
    }
    return { state: "verified", results }
  }

  private async settleCommands(run: RunState, task: TaskState, stage: NonNullable<TaskState["stage"]>, results: CommandResult[],
      watch: (task: TaskState) => void) {
    if (run.status !== "running") return
    task.stage = undefined
    task.ms += Date.now() - stage.started
    task.verified = results
    const last = task.history.at(-1)
    const ok = passed(results)
    if (last) last.commands = ok ? "pass" : "fail"
    if (ok) {
      if (!task.accept && await this.askConfirm(run, task, stage.sessionId)) { watch(task); return }
      await this.checkOrFinish(run, task, watch)
      return
    }
    const failed = results.filter(result => result.exit !== 0)
    const reason = failed.map(result => commandFailure({ ...result, output: "" }).replace(" and printed nothing", "")).join("; ")
    if (task.accept) { this.end(task, "failed", reason); return }
    task.verifyFails = (task.verifyFails ?? 0) + 1
    task.feedback = failed.map(result => commandFailure(result))
    task.feedbackFrom = "commands"
    if (task.verifyFails >= task.verify!.max_attempts) {
      this.end(task, "failed", reason + " after " + task.verifyFails + (task.verifyFails === 1 ? " attempt" : " attempts"))
      return
    }
    task.attempt++
    // The worker that made the changes knows them best, so it is sent back in its own session.
    if (await this.start(run, task, "fix", { error: "", sessionId: stage.sessionId })) watch(task)
  }

  private specialistFor(task: TaskState, kind: StageKind) {
    return this.deps.roster.get(kind === "check" || kind === "recheck" ? task.check!.specialist : task.specialist)
  }

  /**
   * Open a session (except for repairs and confirmations, which follow up in the worker's own) and send one prompt.
   * Returns false when the task ended instead, or when a confirmation could not be sent.
   */
  private async start(run: RunState, task: TaskState, kind: StageKind,
      repair?: { error: string; sessionId: string }): Promise<boolean> {
    const { config, store, port } = this.deps
    const stopped = () => run.status !== "running" || expired(run)
    if (stopped()) return false
    const specialist = this.specialistFor(task, kind)
    if (!specialist) return this.end(task, "failed", "specialist is no longer configured")
    const checking = kind === "check" || kind === "recheck"
    const fresh = kind === "work" || kind === "check"
    if (fresh && !await store.reserveDispatch(run.owner, config.maxDispatchesPerSession + (task.accept ? ACCEPTANCE_RESERVE : 0))) {
      if (stopped()) return false
      return this.end(task, "skipped", "session dispatch budget of " + config.maxDispatchesPerSession + " is spent")
    }
    const model = specialistModel(config, specialist, this.deps.ownerModel)
    let book = store.playbook(specialist.id)
    // Under verified promotion a worker gets the adopted notes, and about half of them also the note on trial.
    if (kind === "work" && config.learning.promotion === "verified" && specialist.kind === "worker") {
      const trial = await store.trialFor(specialist.id, config.learning.minCorroboration)
      const arm = !trial ? undefined : task.notes?.trial?.lesson === trial.id ? task.notes.trial.arm : trialArm(run, task)
      task.notes = { adopted: book.entries.filter(e => e.by === "trial").map(e => e.lesson), ...(trial && arm ? { trial: { lesson: trial.id, arm } } : {}) }
      if (trial && arm === "with") {
        const entries = [...book.entries, { lesson: trial.id, kind: trial.kind, text: trial.text, by: "trial" as const, at: trial.trial!.started }]
        book = { revision: playbookRevision(entries), entries }
      }
    }
    const notes = config.learning.promotion === "off" ? undefined : playbookText(book, config.learning.playbookChars)
    if (!fresh && !repair) return this.end(task, "failed", "repair without a session")
    const sessionId = fresh ? this.deps.sessionPrefix + this.deps.newId() : repair!.sessionId
    const promptId = "msg_" + this.deps.newId()
    const marker = JSON.stringify([run.runId, task.id, task.attempt, kind])
    const data = !checking && needsData(run, task)
    let text: string
    const units = !fresh || !checksUnits(run, task) ? {} : { units: { count: task.units!, from: bounds(task.item!).from, to: bounds(task.item!).to } }
    if (kind === "confirm") text = confirmPrompt((task.confirming ?? []).map(note => note.text))
    else if (kind === "fix") text = fixPrompt(task.feedback ?? [], { data })
    else if (!fresh) text = repairPrompt(repair!.error, checking ? "checker" : "worker", { data })
    else if (task.accept) text = acceptancePrompt({ specialist, task, brief: run.brief!, ...(notes ? { playbook: notes } : {}) })
    else if (checking) text = checkerPrompt({ specialist, task, report: task.report!, ...units, ...(run.brief ? { brief: run.brief } : {}),
      ...(notes ? { playbook: notes } : {}) })
    else {
      const byId = new Map(run.tasks.map(t => [t.id, t]))
      text = workerPrompt({ specialist, task, ...(run.goal ? { goal: run.goal } : {}), ...(run.brief ? { brief: run.brief } : {}), data, ...(run.fans ? { fans: run.fans } : {}), ...units,
        dependencies: task.depends_on.map(id => byId.get(id)!), ...(notes ? { playbook: notes } : {}) })
    }
    // A child admitted between cancel() and publication of task.stage would
    // otherwise run untracked. Only interrupt a verified or existing child.
    if (stopped()) return false
    let opened = !fresh
    const interrupt = async () => {
      if (opened) await port.stop?.(sessionId).catch(() => {})
      return false
    }
    try {
      if (fresh) await port.open({ sessionId, agent: specialist.agent, ...(model ? { model } : {}),
        title: "ALG team: " + specialist.id + " · " + task.id, marker, deny: specialist.deny })
      opened = true
      if (stopped()) return interrupt()
      await port.send({ sessionId, promptId, text, skills: specialist.skills, marker })
      if (stopped()) return interrupt()
    } catch (error) {
      if (stopped()) return interrupt()
      // A confirmation is optional: the worker's report stands without it.
      if (kind === "confirm") { delete task.confirming; return false }
      return this.end(task, "failed", "dispatch failed: " + message(error))
    }
    task.stage = { kind, sessionId, promptId, started: Date.now(), agent: specialist.agent, model: modelKey(model) }
    task.status = kind === "work" || kind === "confirm" || kind === "fix" ? "working" : kind === "repair" ? "repairing" : "checking"
    if (kind === "work") {
      task.playbook = book.revision
      task.model = modelKey(model)
      task.repaired = false
      task.history.push({ attempt: task.attempt, worker: sessionId })
      await store.score(this.workerKey(task), { dispatched: 1 })
    } else if (kind === "fix") {
      task.repaired = false
      task.history.push({ attempt: task.attempt, worker: sessionId })
    } else if (kind === "check") {
      const last = task.history.at(-1)
      if (last) last.checker = sessionId
      await store.score({ specialist: specialist.id, playbook: book.revision, model: modelKey(model) }, { dispatched: 1 })
    }
    if (stopped()) return false
    this.persist(run)
    return true
  }

  private end(task: TaskState, status: TaskState["status"], error?: string): false {
    task.status = status
    task.stage = undefined
    if (error) task.error = error
    const last = task.history.at(-1)
    if (last && error && status !== "done") last.error = error
    return false
  }

  private workerKey(task: TaskState) {
    return { specialist: task.specialist, playbook: task.playbook, model: task.model }
  }

  /** Give the task a fresh worker after a failed session or an unusable report. False when no retry is left. */
  private async again(run: RunState, task: TaskState, error: string, watch: (task: TaskState) => void): Promise<boolean> {
    if ((task.retried ?? 0) >= this.deps.config.retries) return false
    task.retried = (task.retried ?? 0) + 1
    const last = task.history.at(-1)
    if (last) last.error = error
    // start() ends the task itself when the budget is spent or the dispatch fails.
    if (await this.start(run, task, "work")) watch(task)
    return true
  }

  private async settle(run: RunState, task: TaskState, stage: NonNullable<TaskState["stage"]>, reply: Exclude<WorkerReply, { state: "pending" }>,
      watch: (task: TaskState) => void) {
    const { store } = this.deps
    const ms = Date.now() - stage.started
    addTokens(task.tokens, reply.tokens)
    task.ms += ms
    const checking = stage.kind === "check" || stage.kind === "recheck"
    const working = stage.kind === "work" || stage.kind === "fix"
    const checker = checking ? this.specialistFor(task, stage.kind)! : undefined
    const key = checker ? { specialist: checker.id, playbook: store.playbook(checker.id).revision, model: stage.model } : this.workerKey(task)
    const usage = { tokens_in: reply.tokens.input, tokens_out: reply.tokens.output, ms }
    task.stage = undefined
    // A confirmation follows a report already accepted: record what it confirms, then go on as the report would have.
    if (stage.kind === "confirm") {
      await store.score(key, usage)
      const shown = task.confirming ?? []
      delete task.confirming
      const ids = reply.state === "done" ? parseConfirms(reply.text, shown.length).map(i => shown[i]!.lesson) : []
      if (ids.length) await store.confirm({ run: run.runId, task: task.id, model: task.model, ids })
      await this.checkOrFinish(run, task, watch)
      return
    }
    // The host compacted the worker while it worked: what it read no longer fits, so its report may not cover the task.
    // Where commands judge the work, a long session that was compacted is as good as a short one.
    if (reply.overflowed && !checking && !task.verify) task.overflowed = (task.overflowed ?? 0) + 1
    if (working || stage.kind === "repair") task.workTokens = (task.workTokens ?? 0) + reply.tokens.input + (reply.tokens.cacheRead ?? 0)
    // How full the worker got. Only a work stage starts from the task's own prompt, so only it measures the slice.
    if (stage.kind === "work") {
      if (reply.context) task.context = { ...reply.context, ...(reply.overflowed ? { overflowed: true as const } : {}) }
      else delete task.context
    }
    if (reply.state === "failed") {
      await store.score(key, { failed: 1, ...usage })
      if (run.status !== "running") return
      if (!checking && reply.overflowed) await this.observe(run, task)
      if (checking && task.report) {
        // A broken checker session does not discredit the worker's report; record an inconclusive check.
        task.checkerReport = { summary: "Checker session failed: " + reply.reason, findings: [], open_questions: [],
          lessons: [], skills_used: [], verdict: { result: "inconclusive", failures: [] } }
        await this.judged(task, "inconclusive")
        const last = task.history.at(-1)
        if (last) { last.verdict = "inconclusive"; last.error = reply.reason }
        if (run.status === "running") task.status = "done"
        return
      }
      if (await this.again(run, task, reply.reason, watch)) return
      this.end(task, "failed", reply.reason)
      return
    }
    let parsed: ParsedReport = parseReport(reply.text, checking ? "checker" : "worker")
    if (!checking && parsed.ok && needsData(run, task) && !parsed.report.data) parsed = { ok: false, error: DATA_REQUIRED }
    // A slice that says it read more or fewer units than it was given is sent back before its numbers count.
    const units = !checking && parsed.ok && checksUnits(run, task) ? unitsProblem(task, parsed.report.data) : undefined
    if (units) {
      parsed = { ok: false, error: units }
      task.mismatched = (task.mismatched ?? 0) + 1
    }
    if (!checking) {
      if (!parsed.ok) {
        if (working && !task.repaired) {
          task.repaired = true
          await store.score(key, usage)
          if (await this.start(run, task, "repair", { error: parsed.error, sessionId: stage.sessionId })) watch(task)
          return
        }
        const last = task.history.at(-1)
        if (last) last.invalid = true
        await store.score(key, { invalid: 1, ...usage })
        if (run.status !== "running" || await this.again(run, task, parsed.error, watch)) return
        this.end(task, "invalid", parsed.error)
        return
      }
      task.report = parsed.report
      await store.score(key, { ...(stage.kind === "fix" ? {} : { reported: 1 }), ...usage })
      if (run.status !== "running") return
      await this.learn(run, task, task.specialist, parsed.report)
      await this.observe(run, task)
      // Commands come first: there is nothing to confirm or check in work that does not run.
      if (task.verify) { this.beginCommands(run, task, stage.sessionId); watch(task); return }
      if (await this.askConfirm(run, task, stage.sessionId)) { watch(task); return }
      await this.checkOrFinish(run, task, watch)
      return
    }
    // Checker stage.
    if (!parsed.ok) {
      if (stage.kind === "check") {
        await store.score(key, usage)
        if (await this.start(run, task, "recheck", { error: parsed.error, sessionId: stage.sessionId })) watch(task)
        return
      }
      await store.score(key, { invalid: 1, ...usage })
      task.checkerReport = { summary: "Checker report invalid: " + parsed.error, findings: [], open_questions: [], lessons: [],
        skills_used: [], verdict: { result: "inconclusive", failures: [] } }
      await this.judged(task, "inconclusive")
      const last = task.history.at(-1)
      if (last) last.verdict = "inconclusive"
      if (run.status === "running") task.status = "done"
      return
    }
    task.checkerReport = parsed.report
    await store.score(key, { reported: 1, ...usage })
    await this.learn(run, task, checker!.id, parsed.report)
    const verdict = parsed.report.verdict!
    const last = task.history.at(-1)
    if (last) last.verdict = verdict.result
    await this.judged(task, verdict.result)
    if (run.status !== "running") return
    if (verdict.result === "fail" && task.attempt - (task.verifyFails ?? 0) < task.check!.max_attempts) {
      task.attempt++
      task.feedback = verdict.failures
      delete task.feedbackFrom
      if (await this.start(run, task, "work")) watch(task)
      return
    }
    if (verdict.result === "fail") this.end(task, "failed", "checker rejected attempt " + task.attempt)
    else task.status = "done"
  }

  /** A verdict counts toward the record of the specialist that did the work; a milestone has no such specialist. */
  private async judged(task: TaskState, result: "pass" | "fail" | "inconclusive") {
    if (!task.accept) await this.deps.store.score(this.workerKey(task), { [("check_" + result) as "check_pass"]: 1 })
  }

  private async checkOrFinish(run: RunState, task: TaskState, watch: (task: TaskState) => void) {
    if (run.status !== "running") return
    if (task.check) {
      if (await this.start(run, task, "check")) watch(task)
      return
    }
    task.status = "done"
  }

  /**
   * Under verified promotion, ask a worker whose report was accepted which lessons other workers of its specialist wrote
   * its own work showed to hold. Workers that overflowed or misreported their units are not asked.
   */
  private async askConfirm(run: RunState, task: TaskState, sessionId: string): Promise<boolean> {
    const { config, store, roster } = this.deps
    if (config.learning.promotion !== "verified" || roster.get(task.specialist)?.kind !== "worker") return false
    if (task.overflowed || task.mismatched) return false
    if (run.tasks.filter(t => t.specialist === task.specialist && t.confirmAsked).length >= CONFIRM_ASKS) return false
    const shown = store.candidates(task.specialist, run.runId, task.id)
    if (!shown.length) return false
    task.confirmAsked = true
    task.confirming = shown.map(e => ({ lesson: e.id, text: e.text }))
    return this.start(run, task, "confirm", { error: "", sessionId })
  }

  /** Record a range slice's measured context use as a verified fact for its specialist and model. */
  private async observe(run: RunState, task: TaskState) {
    const sizing = task.fan ? run.fans?.[task.fan]?.sizing : undefined
    if (this.deps.config.sizing.mode !== "measured" || !sizing || task.units === undefined || !task.context) return
    await this.deps.store.observe({ specialist: task.specialist, model: task.model, context: sizing.context,
      observation: { run: run.runId, task: task.id, units: task.units, first: task.context.first, peak: task.context.peak,
        input: task.tokens.input, output: task.tokens.output, ms: task.ms, overflowed: !!task.context.overflowed, at: Date.now() } })
  }

  /**
   * Cut the rest of a range fan-out from what its first slices measured. A probe slice that reported is the
   * measurement for its pending units; one that overflowed is cut again, smaller, with them. Under a fact, the
   * first slice that measures heavier than the fact said re-cuts the slices that have not started.
   */
  private async adapt(run: RunState, task: TaskState) {
    const fanId = task.fan
    const sizing = fanId ? run.fans?.[fanId]?.sizing : undefined
    if (!fanId || !sizing || task.superseded || task.units === undefined || !task.item) return
    const { target } = this.deps.config.sizing
    const measured = (fallback: number) => {
      if (!task.context || task.context.overflowed) return fallback
      const size = sliceSize({ base: task.context.first, fixed: 0, per_unit: (task.context.peak - task.context.first) / task.units!,
        observations: [] }, sizing.context, target)
      return size ?? fallback
    }
    if (sizing.pending) {
      if (!task.report && !TERMINAL.has(task.status) && !task.overflowed) return
      if (task.overflowed) {
        // The probe did not fit its worker. Its units go back with the rest, and a smaller probe goes first.
        const stage = task.stage
        task.status = "skipped"
        task.superseded = true
        task.error = "slice was too large for one worker; its units were cut again"
        task.stage = undefined
        if (stage) await this.deps.port.stop?.(stage.sessionId)
        const from = bounds(task.item).from
        this.cut(run, fanId, { from, to: sizing.pending.to }, Math.max(1, Math.floor(task.units * target / 2)), true)
        return
      }
      const pending = sizing.pending
      this.cut(run, fanId, pending, task.report ? measured(sizing.asked) : sizing.asked, false)
      return
    }
    if (sizing.basis !== "fact" || sizing.recut || !sizing.model || !task.context) return
    const heavier = task.context.overflowed || task.context.peak > AGREEMENT * predictPeak(sizing.model, task.units)
    if (!heavier) return
    const waiting = run.tasks.filter(t => t.fan === fanId && !t.superseded && t.status === "waiting" && !t.history.length)
      .sort((a, b) => bounds(a.item!).from - bounds(b.item!).from)
    if (!waiting.length || waiting.some((t, i) => i && bounds(t.item!).from !== bounds(waiting[i - 1]!.item!).to + 1)) return
    const size = task.context.overflowed ? Math.max(1, Math.floor(task.units * target / 2)) : measured(sizing.used ?? sizing.asked)
    if (size >= (sizing.used ?? Infinity)) return
    const range = { from: bounds(waiting[0]!.item!).from, to: bounds(waiting.at(-1)!.item!).to }
    const dropped = new Set(waiting.map(t => t.id))
    run.tasks = run.tasks.filter(t => !dropped.has(t.id))
    for (const t of run.tasks) t.depends_on = t.depends_on.filter(id => !dropped.has(id))
    sizing.recut = (sizing.recut ?? 0) + 1
    this.cut(run, fanId, range, size, false, dropped)
  }

  /** Add slices of `size` over a range of a fan-out; a probe adds one slice and leaves the rest pending. */
  private cut(run: RunState, fanId: string, range: { from: number; to: number }, size: number, probe: boolean,
      replaced: ReadonlySet<string> = new Set()) {
    const fan = run.fans![fanId]!
    const sizing = fan.sizing!
    const mine = run.tasks.filter(t => t.fan === fanId)
    const template = mine[0]!
    const units = range.to - range.from + 1
    const capacity = Math.max(1, this.deps.config.maxWorkersPerRun - run.tasks.length)
    size = Math.min(units, probe ? size : Math.max(size, Math.ceil(units / capacity)))
    const items = rangeItems({ from: range.from, to: probe ? range.from + size - 1 : range.to, size })
    let next = Math.max(0, ...mine.map(t => Number(t.id.slice(fanId.length + 1)) || 0)) + 1
    for (const id of replaced) next = Math.max(next, (Number(id.slice(fanId.length + 1)) || 0) + 1)
    let pick: Set<number> | undefined
    if (fan.check?.sample !== undefined) {
      const left = fan.check.sample - mine.filter(t => t.check && !t.superseded).length
      pick = left <= 0 ? new Set() : sampled(items.length, left, run.runId + "\0" + fanId + "\0" + next) ?? new Set(items.keys())
    }
    const added: TaskState[] = items.map((item, i) => ({
      id: fanId + "-" + (next + i), group: template.group, specialist: template.specialist, task: template.task,
      depends_on: [...template.depends_on], status: "waiting", attempt: 1, repaired: false, playbook: "none", model: template.model,
      tokens: noTokens(), ms: 0, history: [], item, fan: fanId, units: unitsOf(item),
      ...(fan.check && (!pick || pick.has(i)) ? { check: { specialist: fan.check.specialist, max_attempts: fan.check.max_attempts } } : {}),
    }))
    const at = run.tasks.lastIndexOf(mine.at(-1)!) + 1
    run.tasks.splice(at, 0, ...added)
    // Tasks that waited on this fan-out wait on its new slices too, and no longer on a slice that was cut again.
    const old = new Set([...mine.map(t => t.id), ...replaced])
    const gone = new Set([...mine.filter(t => t.superseded).map(t => t.id), ...replaced])
    for (const t of run.tasks) if (t.fan !== fanId && t.depends_on.some(id => old.has(id))) {
      t.depends_on = [...new Set([...t.depends_on.filter(id => !gone.has(id)), ...added.map(a => a.id)])]
    }
    if (probe && items.length && bounds(items.at(-1)!).to < range.to) {
      sizing.pending = { from: bounds(items.at(-1)!).to + 1, to: range.to }
      sizing.probes = (sizing.probes ?? 1) + 1
    } else {
      delete sizing.pending
      sizing.used = size
    }
  }

  /**
   * Count a finished task toward the trial of the note it was or was not given. A problem is anything that kept its
   * report from counting on the first try: a failed check, a miscounted slice, an unusable report (even one repaired), an
   * overflow, or no result. A slice cut again by the plugin is left out: its size, not its notes, decided how it went.
   */
  private async scoreNotes(run: RunState, task: TaskState) {
    if (!task.notes || task.notes.scored || task.superseded || !["done", "failed", "invalid"].includes(task.status)) return
    task.notes.scored = true
    // A task whose worker sessions failed before any report says nothing about its notes. At 64b1b55 a provider's usage
    // limit failed 16 slices of one run, which counted as problems on both sides of a trial; under the regression rule
    // an outage like that could also retire an adopted note.
    if (sessionsOnly(task)) return
    const problem = task.status !== "done" || task.repaired || (task.mismatched ?? 0) > 0 || (task.overflowed ?? 0) > 0 || (task.verifyFails ?? 0) > 0 ||
      task.history.some(h => h.verdict === "fail" || h.invalid)
    const changed = await this.deps.store.trialOutcome({ specialist: task.specialist, notes: task.notes, problem,
      tokens: task.workTokens ?? 0, ...(task.units !== undefined ? { units: task.units } : {}), tasks: this.deps.config.learning.trialTasks, max: this.deps.config.learning.trialMax })
    if (changed.length) run.learned = [...run.learned ?? [], ...changed]
  }

  /**
   * Harvest lessons; under the corroborated policy, promote lessons seen in enough distinct runs. Under the verified
   * policy rewordings merge, restatements of the task are dropped, and promotion waits for a trial.
   */
  private async learn(run: RunState, task: TaskState, specialist: string, report: Report) {
    const { store, config } = this.deps
    const touched = await store.harvest({ run: run.runId, task: task.id, specialist, model: task.model, lessons: report.lessons,
      ...(config.learning.promotion === "verified" ? { merge: { taskText: task.task + "\n" + (run.goal ?? "") } } : {}) })
    if (config.learning.promotion !== "corroborated") return
    const ready = touched.filter(e => e.status === "inbox" && e.kind !== "skill_gap" && e.wrong === 0 &&
      e.count >= config.learning.minCorroboration).map(e => e.id)
    if (ready.length) await store.promote(ready, "auto")
  }
}

/** Failed with no report, no unusable report, no failed check, no overflow and no miscount: only its sessions failed. */
export const sessionsOnly = (task: TaskState) => task.status === "failed" && !task.report && !task.repaired && !task.overflowed &&
  !task.mismatched && !task.history.some(h => h.invalid || h.verdict === "fail")

/**
 * Which arm of a note's trial a task falls in. Slices of a fan-out alternate, starting from a side the run's ID picks,
 * so that a run of one slice is as likely to try the note as not; other tasks go by a hash of the run and task.
 */
function trialArm(run: RunState, task: TaskState): "with" | "without" {
  const slice = task.fan ? /-(\d+)$/.exec(task.id)?.[1] : undefined
  const n = slice !== undefined ? Number(slice) + parseInt(sha256(run.runId).slice(0, 8), 16)
    : parseInt(sha256(run.runId + "\0" + task.id).slice(0, 8), 16)
  return n % 2 === 0 ? "with" : "without"
}

export function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

export const answerKey = (task: TaskState) => normalizedAnswer(task.report?.answer)
export const runIdFor = (owner: string, nonce: string) => "team-" + sha256(owner + "\0" + nonce).slice(0, 16)
