import { z } from "zod"
import { modelKey, specialistIdSchema, specialistModel, type ModelRef, type Specialist, type TeamConfig } from "./config.ts"
import { checkerPrompt, playbookText, workerPrompt } from "./prompt.ts"
import { DATA_REQUIRED, normalizedAnswer, parseReport, repairPrompt, type ParsedReport, type Report } from "./report.ts"
import { addTokens, noTokens, sha256, TERMINAL, type RunState, type StageKind, type TaskState, type TeamStore, type TokenUse } from "./store.ts"

export type WorkerReply =
  | { state: "done"; text: string; tokens: TokenUse; overflowed?: boolean }
  | { state: "pending" }
  | { state: "failed"; reason: string; tokens: TokenUse; overflowed?: boolean }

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

/** Which slices of a fan-out get the check: spread evenly, starting at a point fixed by the run. */
function sampled(count: number, sample: number | undefined, seed: string) {
  if (!sample || sample >= count) return undefined
  const start = parseInt(sha256(seed).slice(0, 8), 16)
  return new Set(Array.from({ length: sample }, (_, i) => (start + Math.floor(i * count / sample)) % count))
}
export const runInputSchema = z.object({
  goal: z.string().trim().min(1).max(1000).optional(),
  tasks: z.array(taskInputSchema).min(1).max(16),
}).strict()
export type RunInput = z.input<typeof runInputSchema>

export class PlanError extends Error {}

/** Validate a run request against the roster and expand fan-out items. */
export function planRun(input: RunInput, roster: Map<string, Specialist>, config: TeamConfig,
    owner: string, runId: string, ownerModel?: ModelRef): RunState {
  const parsed = runInputSchema.safeParse(input)
  if (!parsed.success) throw new PlanError("Invalid tasks: " + parsed.error.issues.slice(0, 3).map(i => i.path.join(".") + " " + i.message).join("; "))
  const tasks = parsed.data.tasks
  const ids = new Set<string>()
  for (const task of tasks) {
    if (ids.has(task.id)) throw new PlanError("Duplicate task id " + task.id)
    ids.add(task.id)
  }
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
    if (task.items && task.range) throw new PlanError("Task " + task.id + " has both items and range; use one")
    if (task.range) {
      if (task.range.to < task.range.from) throw new PlanError("Task " + task.id + " range ends before it starts")
      const count = Math.ceil((task.range.to - task.range.from + 1) / task.range.size)
      // Say what would fit, so the owner can correct the plan in one step.
      const most = Math.min(MAX_SLICES, config.maxWorkersPerRun)
      if (count > most) {
        throw new PlanError("Task " + task.id + " range makes " + count + " slices and at most " + most +
          " fit in one run; use a size of at least " + Math.ceil((task.range.to - task.range.from + 1) / most))
      }
    }
    if (task.reduce && !task.items && !task.range) throw new PlanError("Task " + task.id + " reduce needs range or items")
    if (task.check?.sample && !task.items && !task.range) throw new PlanError("Task " + task.id + " check sample needs range or items")
  }
  const slices = new Map(tasks.map(task => [task.id, task.items ?? (task.range ? rangeItems(task.range) : undefined)]))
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
    }
    if (!items) { states.push({ ...base, ...check, id: task.id }); continue }
    fans[task.id] = task.reduce ? { reduce: task.reduce } : {}
    const checked = sampled(items.length, task.check?.sample, runId + "\0" + task.id)
    items.forEach((item, i) => states.push({ ...base, ...(!checked || checked.has(i) ? check : {}),
      id: task.id + "-" + (i + 1), item, fan: task.id, tokens: noTokens(), history: [] }))
  }
  const now = Date.now()
  return { version: 1, runId, owner, ...(parsed.data.goal ? { goal: parsed.data.goal } : {}),
    created: now, updated: now, status: "running", tasks: states, ...(Object.keys(fans).length ? { fans } : {}) }
}

/** Slices of a reducing fan-out must report numbers. */
export const needsData = (run: RunState, task: TaskState) => !!(task.fan && run.fans?.[task.fan]?.reduce)

/** Re-open the tasks of a finished run that did not finish, so the same run can be continued. */
export function reopen(run: RunState): number {
  let reopened = 0
  for (const task of run.tasks) {
    if (!TERMINAL.has(task.status) || task.status === "done") continue
    task.status = "waiting"
    task.error = undefined
    task.stage = undefined
    task.retried = 0
    task.repaired = false
    reopened++
  }
  if (reopened) run.status = "running"
  return reopened
}

type Settled = { task: TaskState; stage: NonNullable<TaskState["stage"]>; reply: WorkerReply }

export type RunnerDeps = {
  port: WorkerPort
  store: TeamStore
  config: TeamConfig
  roster: Map<string, Specialist>
  newId(): string
  sessionPrefix: string
  ownerModel?: ModelRef
  onProgress?(run: RunState): void
}

export class TeamRunner {
  constructor(private readonly deps: RunnerDeps) {}

  /** Advance the run until every task is terminal, the deadline passes or the signal aborts. */
  async execute(run: RunState, until: number, signal: AbortSignal): Promise<RunState> {
    const inflight = new Map<string, Promise<Settled>>()
    const watch = (task: TaskState) => {
      const stage = task.stage!
      inflight.set(task.id, this.deps.port.reply({ sessionId: stage.sessionId, promptId: stage.promptId,
        since: stage.started, until, signal })
        .catch((error: unknown) => ({ state: "failed" as const, reason: message(error), tokens: noTokens() }))
        .then(reply => ({ task, stage, reply })))
    }
    for (const task of run.tasks) if (task.stage && !TERMINAL.has(task.status)) watch(task)

    while (!signal.aborted && run.status === "running") {
      await this.launchReady(run, inflight.size, watch, signal)
      if (!inflight.size) break
      const next = await Promise.race(inflight.values())
      inflight.delete(next.task.id)
      if (next.reply.state === "pending") {
        if (Date.now() >= until || signal.aborted) break
        watch(next.task)
        continue
      }
      // A cancelled or superseded stage is ignored.
      if (next.task.stage !== next.stage || run.status !== "running") continue
      await this.settle(run, next.task, next.stage, next.reply, watch)
      this.persist(run)
    }
    if (run.status === "running" && run.tasks.every(task => TERMINAL.has(task.status))) run.status = "done"
    this.persist(run)
    return run
  }

  async cancel(run: RunState) {
    run.status = "cancelled"
    await Promise.allSettled(run.tasks.map(async task => {
      if (TERMINAL.has(task.status)) return
      const stage = task.stage
      task.stage = undefined
      task.status = "skipped"
      task.error = "cancelled"
      if (stage) await this.deps.port.stop?.(stage.sessionId)
    }))
    this.persist(run)
  }

  private persist(run: RunState) {
    this.deps.store.writeRun(run)
    this.deps.onProgress?.(run)
  }

  private async launchReady(run: RunState, active: number, watch: (task: TaskState) => void, signal: AbortSignal) {
    const byId = new Map(run.tasks.map(task => [task.id, task]))
    let changed = true
    while (changed && !signal.aborted) {
      changed = false
      for (const task of run.tasks) {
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
        if (active >= this.deps.config.concurrency) return
        if (await this.start(run, task, "work")) { watch(task); active++ }
        changed = true
      }
    }
  }

  private specialistFor(task: TaskState, kind: StageKind) {
    return this.deps.roster.get(kind === "check" || kind === "recheck" ? task.check!.specialist : task.specialist)
  }

  /** Open a session (except for repairs) and send one prompt. Returns false when the task ended instead. */
  private async start(run: RunState, task: TaskState, kind: StageKind,
      repair?: { error: string; sessionId: string }): Promise<boolean> {
    const { config, store, port } = this.deps
    const specialist = this.specialistFor(task, kind)
    if (!specialist) return this.end(task, "failed", "specialist is no longer configured")
    const checking = kind === "check" || kind === "recheck"
    const fresh = kind === "work" || kind === "check"
    if (fresh && !await store.reserveDispatch(run.owner, config.maxDispatchesPerSession)) {
      return this.end(task, "skipped", "session dispatch budget of " + config.maxDispatchesPerSession + " is spent")
    }
    const model = specialistModel(config, specialist, this.deps.ownerModel)
    const book = store.playbook(specialist.id)
    const notes = config.learning.promotion === "off" ? undefined : playbookText(book, config.learning.playbookChars)
    if (!fresh && !repair) return this.end(task, "failed", "repair without a session")
    const sessionId = fresh ? this.deps.sessionPrefix + this.deps.newId() : repair!.sessionId
    const promptId = "msg_" + this.deps.newId()
    const marker = JSON.stringify([run.runId, task.id, task.attempt, kind])
    const data = !checking && needsData(run, task)
    let text: string
    if (!fresh) text = repairPrompt(repair!.error, checking ? "checker" : "worker", { data })
    else if (checking) text = checkerPrompt({ specialist, task, report: task.report!, ...(notes ? { playbook: notes } : {}) })
    else {
      const byId = new Map(run.tasks.map(t => [t.id, t]))
      text = workerPrompt({ specialist, task, ...(run.goal ? { goal: run.goal } : {}), data, ...(run.fans ? { fans: run.fans } : {}),
        dependencies: task.depends_on.map(id => byId.get(id)!), ...(notes ? { playbook: notes } : {}) })
    }
    try {
      if (fresh) await port.open({ sessionId, agent: specialist.agent, ...(model ? { model } : {}),
        title: "ALG team: " + specialist.id + " · " + task.id, marker, deny: specialist.deny })
      await port.send({ sessionId, promptId, text, skills: specialist.skills, marker })
    } catch (error) {
      return this.end(task, "failed", "dispatch failed: " + message(error))
    }
    task.stage = { kind, sessionId, promptId, started: Date.now(), agent: specialist.agent, model: modelKey(model) }
    task.status = kind === "work" ? "working" : kind === "repair" ? "repairing" : "checking"
    if (kind === "work") {
      task.playbook = book.revision
      task.model = modelKey(model)
      task.repaired = false
      task.history.push({ attempt: task.attempt, worker: sessionId })
      await store.score(this.workerKey(task), { dispatched: 1 })
    } else if (kind === "check") {
      const last = task.history.at(-1)
      if (last) last.checker = sessionId
      await store.score({ specialist: specialist.id, playbook: book.revision, model: modelKey(model) }, { dispatched: 1 })
    }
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
    const checker = checking ? this.specialistFor(task, stage.kind)! : undefined
    const key = checker ? { specialist: checker.id, playbook: store.playbook(checker.id).revision, model: stage.model } : this.workerKey(task)
    const usage = { tokens_in: reply.tokens.input, tokens_out: reply.tokens.output, ms }
    task.stage = undefined
    // The host compacted the worker while it worked: what it read no longer fits, so its report may not cover the task.
    if (reply.overflowed && !checking) task.overflowed = (task.overflowed ?? 0) + 1
    if (reply.state === "failed") {
      await store.score(key, { failed: 1, ...usage })
      if (checking && task.report) {
        // A broken checker session does not discredit the worker's report; record an inconclusive check.
        task.checkerReport = { summary: "Checker session failed: " + reply.reason, findings: [], open_questions: [],
          lessons: [], skills_used: [], verdict: { result: "inconclusive", failures: [] } }
        await store.score(this.workerKey(task), { check_inconclusive: 1 })
        const last = task.history.at(-1)
        if (last) { last.verdict = "inconclusive"; last.error = reply.reason }
        task.status = "done"
        return
      }
      if (await this.again(run, task, reply.reason, watch)) return
      this.end(task, "failed", reply.reason)
      return
    }
    let parsed: ParsedReport = parseReport(reply.text, checking ? "checker" : "worker")
    if (!checking && parsed.ok && needsData(run, task) && !parsed.report.data) parsed = { ok: false, error: DATA_REQUIRED }
    if (!checking) {
      if (!parsed.ok) {
        if (stage.kind === "work" && !task.repaired) {
          task.repaired = true
          await store.score(key, usage)
          if (await this.start(run, task, "repair", { error: parsed.error, sessionId: stage.sessionId })) watch(task)
          return
        }
        const last = task.history.at(-1)
        if (last) last.invalid = true
        await store.score(key, { invalid: 1, ...usage })
        if (await this.again(run, task, parsed.error, watch)) return
        this.end(task, "invalid", parsed.error)
        return
      }
      task.report = parsed.report
      await store.score(key, { reported: 1, ...usage })
      await this.learn(run, task, task.specialist, parsed.report)
      if (task.check) {
        if (await this.start(run, task, "check")) watch(task)
        return
      }
      task.status = "done"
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
      await store.score(this.workerKey(task), { check_inconclusive: 1 })
      const last = task.history.at(-1)
      if (last) last.verdict = "inconclusive"
      task.status = "done"
      return
    }
    task.checkerReport = parsed.report
    await store.score(key, { reported: 1, ...usage })
    await this.learn(run, task, checker!.id, parsed.report)
    const verdict = parsed.report.verdict!
    const last = task.history.at(-1)
    if (last) last.verdict = verdict.result
    await store.score(this.workerKey(task), verdict.result === "pass" ? { check_pass: 1 } :
      verdict.result === "fail" ? { check_fail: 1 } : { check_inconclusive: 1 })
    if (verdict.result === "fail" && task.attempt < task.check!.max_attempts) {
      task.attempt++
      task.feedback = verdict.failures
      if (await this.start(run, task, "work")) watch(task)
      return
    }
    if (verdict.result === "fail") this.end(task, "failed", "checker rejected attempt " + task.attempt)
    else task.status = "done"
  }

  /** Harvest lessons; under the corroborated policy, promote lessons seen in enough distinct runs. */
  private async learn(run: RunState, task: TaskState, specialist: string, report: Report) {
    const { store, config } = this.deps
    const touched = await store.harvest({ run: run.runId, task: task.id, specialist, model: task.model, lessons: report.lessons })
    if (config.learning.promotion !== "corroborated") return
    const ready = touched.filter(e => e.status === "inbox" && e.kind !== "skill_gap" && e.wrong === 0 &&
      e.count >= config.learning.minCorroboration).map(e => e.id)
    if (ready.length) await store.promote(ready, "auto")
  }
}

export function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

export const answerKey = (task: TaskState) => normalizedAnswer(task.report?.answer)
export const runIdFor = (owner: string, nonce: string) => "team-" + sha256(owner + "\0" + nonce).slice(0, 16)
