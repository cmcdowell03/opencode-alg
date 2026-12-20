import { randomUUID } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { InvestigationHost } from "../host.ts"
import { DISPATCH_POLICY, modelKey, specialistModel, TEAM_TOOL_NAME, teamConfigSchema, type ModelRef, type Specialist,
  type TeamConfigInput } from "./config.ts"
import { renderDigest, renderTask, teamActivity } from "./digest.ts"
import { activity } from "../progress.ts"
import { acceptanceCommands, applyAcceptance, linkRun, milestoneBrief, nextMilestone, projectBriefing, ProjectError, renderProject, revise,
  type Milestone, type PlanInput, type Project } from "./project.ts"
import { HARD_LIMIT_MS, message, PlanError, planRun, reopen, runIdFor, TeamRunner, WriterTurn, type PromptSizes, type SizingPlan, type WorkerPort,
  type WorkerReply } from "./runner.ts"
import { fewFailures, noTokens, sliceSize, TeamStore, TERMINAL, trustedRecord, TRUSTED_PASSES, TRUSTED_SAMPLE, type CheckRecord, type FactEntry, type RunState,
  type TokenUse } from "./store.ts"
import { commandDirectory, commandFailure, commandProblem } from "./verify.ts"

type Context = Plugin.Context
type Session = Awaited<ReturnType<Context["session"]["get"]>>
type Message = Awaited<ReturnType<Context["session"]["context"]>>[number]
type Registration = { dispose(): Promise<void> }

export const TEAM_SESSION_PREFIX = "ses_algv2_team_"
const MARKER = "algTeamTask"
const POINTER_MAX_CHARS = 700
const MAX_RUN_POINTERS = 4
/** A finished run's result is restated in full after compaction when it is at most this long. */
export const RESULT_MAX_CHARS = 1800
/** How much of the owner's request is kept to restate after a compaction. */
export const REQUEST_MAX_CHARS = 4000
const actions = ["roster", "run", "wait", "status", "retry", "read", "feedback", "lessons", "promote", "retire", "cancel"] as const
const developmentActions = ["plan", "complete"] as const
type Action = typeof actions[number] | typeof developmentActions[number]
/** The permission action OpenCode checks for its shell tool, and those it checks for changing files. */
const SHELL_ACTION = "shell"
const EDIT_ACTIONS = ["edit", "write", "patch", "apply_patch"]
/** A rejection that OpenCode wants to end the turn with. It is passed on, not turned into a tool result. */
class HostStop extends Error {
  constructor(readonly reason: unknown) { super("host stop") }
}
type ToolCall = { sessionID: string; agent: string; messageID?: string; id?: string }

/** The newest digest per run, in transcript order from oldest to newest. */
function visibleRunStatuses(messages: SessionContext["messages"]) {
  const statuses = new Map<string, RunState["status"]>()
  for (const message of messages) {
    if (message.role !== "tool") continue
    for (const part of message.content) {
      if (part.type !== "tool-result" || part.name !== TEAM_TOOL_NAME) continue
      let value: unknown = part.result.value
      if (part.result.type === "text") {
        if (typeof value !== "string") continue
        try { value = JSON.parse(value) } catch { continue }
      } else if (part.result.type !== "json") continue
      if (!value || typeof value !== "object" || !("run_id" in value) || !("status" in value)) continue
      const { run_id: id, status } = value
      if (typeof id !== "string" || !/^team-[a-f0-9]{16}$/.test(id) ||
          (status !== "running" && status !== "done" && status !== "cancelled")) continue
      statuses.delete(id)
      statuses.set(id, status)
    }
  }
  return statuses
}

const newId = () => randomUUID().replaceAll("-", "")
/** Stop listening as soon as one poll settles, even if the run lasts hours. */
async function waitUntil(signal: AbortSignal, ms: number, work?: Promise<unknown>) {
  if (signal.aborted || ms <= 0) return
  let wake!: () => void
  const wait = new Promise<void>(resolve => { wake = resolve })
  const timer = setTimeout(wake, ms)
  signal.addEventListener("abort", wake, { once: true })
  try {
    await (work ? Promise.race([work, wait]) : wait)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", wake)
  }
}
const isTeamSession = (sessionID: string) => sessionID.startsWith(TEAM_SESSION_PREFIX)
/** Share of the owner's context a turn may fill by reading before the owner is told to delegate. */
export const PRESSURE_SHARE = 0.5
const TRACKED_TURNS = 256

/** Standing guidance for the owner: the team exists, its own context is finite, and when to delegate. */
export function ownerBriefing(contextTokens?: number) {
  return [
    "ALG team: alg_team runs specialist sub-agents. Each worker starts with a fresh context of its own. The plugin collects their reports " +
      "and returns only a short result to you, so work done by workers does not fill your context.",
    "Using the team is part of doing the task yourself: you need no permission for it, and a task being large is never a reason to stop or to ask.",
    // Terra twice read one record of 240 and declined "with the tools available here", without calling alg_team.
    "alg_team is one of your tools in this session: never answer that the sources are too many to cover with the tools you have; dispatch them.",
    (contextTokens ? "Your own context holds about " + contextTokens.toLocaleString("en-US") + " tokens. " : "") +
      "When it fills it is compacted: what you have read is replaced by a summary, and exact details such as running counts can be lost.",
    "Before reading a large set of sources, size it: count the sources and read one. If the whole set would take more than about half your " +
      "context, do not read it yourself and do not split it between yourself and workers. Dispatch all of it in one run: one task with range " +
      "(or items) sized so each worker's slice takes at most a third of a context, the exact rules each worker needs, and, when the answer is " +
      "made of counts or other numbers, reduce \"sum\" with the data keys every worker must report. The result gives the summed data, how many " +
      "slices finished and any that did not; answer from it.",
    "If the set is smaller than that, read it yourself: a team costs several times more.",
  ].join(" ")
}

/** Told to the owner when the team can build software. */
export const DEVELOPMENT_BRIEFING = [
  "ALG development: workers marked [changes files] write code in this project, one at a time. Each of their tasks needs verify: commands the plugin " +
    "runs itself after the worker's report. A failing command sends the worker back with its output, and the task is done only when all of them pass.",
  "For work of more than a few tasks, first record a plan with action plan: the goal, and milestones in the order to build them, each a few tasks in size, " +
    "with criteria someone else can check in the files and commands that fail until it works. The plugin keeps the plan across compactions and sessions.",
  "Then, milestone by milestone: dispatch its tasks with action run and milestone, and give each worker the files, interfaces and decisions it needs, " +
    "since it sees nothing else. When they are done, call action complete. The plugin runs the milestone's commands, runs those of earlier " +
    "milestones again, and has an independent checker judge the criteria. Only that marks a milestone done.",
  "Go on to the next milestone without asking, until all are done, a decision is the user's to make, or a milestone keeps failing. " +
    "Record decisions that later work depends on with action plan and notes. Do not change files yourself while a worker is writing. " +
    "A small change needs neither a plan nor a worker.",
].join(" ")

/** Order of lesson statuses in the lessons action: what is being tried first, then what waits. */
const STATUS_ORDER = ["trial", "inbox", "promoted", "retired"]

/** One line telling the owner which specialists have verified notes and where their draft skills are. */
export function notesBriefing(drafts: readonly { specialist: string; path: string; notes: number }[]) {
  if (!drafts.length) return undefined
  return "ALG team field notes (recorded data): the plugin gives workers notes it adopted after trying them on half of their tasks. " +
    drafts.map(d => d.specialist + " has " + d.notes + (d.notes === 1 ? " adopted note" : " adopted notes") + ", collected in a draft skill at " + d.path)
      .join("; ") + ". The drafts are not installed; mention them to the user, who may review and install them."
}

/** Told to the owner when the plugin sizes range fan-outs: what it does, and what it has measured. */
export function sizingBriefing(facts: readonly FactEntry[], target: number, records: readonly CheckRecord[] = []) {
  const share = Math.round(target * 100) + "%"
  const known = facts.filter(f => f.per_unit > 0).slice(0, 4).map(f => {
    const size = sliceSize(f, f.context, target)
    return f.specialist + " on " + f.model + ": its first request takes about " + f.base.toLocaleString("en-US") +
      " tokens and each unit of its range about " + Math.round(f.per_unit).toLocaleString("en-US") + " more" +
      (size ? ", so slices of " + size + " units fill about " + share + " of its context" : "") +
      " (" + f.runs.length + (f.runs.length === 1 ? " run" : " runs") + ")"
  })
  const checked = records.slice(0, 4).map(r => {
    const total = r.pass + r.fail + r.inconclusive
    return r.specialist + " on " + r.model + " passed " + r.pass + " of " + total +
      (trustedRecord(r) ? (r.fail ? ", the last " + r.streak + " in a row" : "") + ", so the plugin checks at most " +
        (TRUSTED_SAMPLE === 1 ? "one slice" : TRUSTED_SAMPLE + " slices") + " of its sized fan-outs"
        : r.fail ? "; every slice you ask to check is checked" + (fewFailures(r) ? " until it passes " + TRUSTED_PASSES + " in a row" : "") : "")
  })
  return "ALG team sizing: the plugin cuts range fan-outs itself from measured worker context use, so give the whole range in one task. " +
    "The size you give is used only for a first probe slice when nothing has been measured; the result says how the range was cut. " +
    "Each slice's worker also reports units_read, which the plugin checks against its slice before its numbers count. " +
    "The plugin asks workers and checkers for it itself, so leave units_read out of the task text." +
    (known.length ? " Measured on earlier runs (recorded data): " + known.join("; ") + "." : "") +
    (checked.length ? " Independent checks on earlier runs (recorded data): " + checked.join("; ") + "." : "")
}

/** Raised during a turn that has outgrown the owner's context without using the team. */
export function pressureNotice(pressure: { compactions: number; share?: number }) {
  const state = pressure.compactions
    ? "has been compacted " + pressure.compactions + (pressure.compactions === 1 ? " time" : " times")
    : "is about " + Math.round((pressure.share ?? 0) * 100) + "% full"
  return "ALG team notice: during this task your context " + state + " and you have not used the team. " +
    "Do not keep reading sources yourself, and do not rely on counts you made before a compaction. Dispatch the whole set with alg_team " +
    "in one run: one task with range or items, one slice per worker, and reduce \"sum\" when the answer is made of numbers. Answer from its result."
}

/** Rough token estimate for a request window; good enough to decide when to delegate. */
export function estimateTokens(messages: readonly unknown[]) {
  return Math.ceil(JSON.stringify(messages).length / 3.5)
}

/**
 * OpenCode hands every finished child session's last message to its parent as a
 * `<subagent>` message. For team workers that is the full report the plugin has
 * already reduced, once per worker, so it is taken out of what the owner's model
 * is sent. Other sub-agents' messages are left alone.
 */
const WORKER_ECHO = new RegExp("^\\s*<subagent sessionID=\"" + TEAM_SESSION_PREFIX + "[0-9a-f]{32}\"")
export function dropWorkerEchoes(messages: SessionContext["messages"]): number {
  let dropped = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role !== "user") continue
    const child = message.metadata?.source === "subagent" ? message.metadata.childID : undefined
    const texts = Array.isArray(message.content)
      ? message.content.flatMap(part => part.type === "text" ? [part.text] : [])
      : typeof message.content === "string" ? [message.content] : []
    const echo = typeof child === "string" ? child.startsWith(TEAM_SESSION_PREFIX)
      : texts.length > 0 && texts.every(part => WORKER_ECHO.test(part))
    if (!echo) continue
    messages.splice(i, 1)
    dropped++
  }
  return dropped
}

/**
 * Drop those messages from the owner's requests. Register it before every other context hook: they find the user's request
 * as the latest user message, place their own text before it, and estimate the size of what the model will be sent.
 */
export function registerEchoFilter(ctx: Context, host: InvestigationHost): Promise<Registration> {
  const standIns = new WeakSet<SessionContext["messages"][number]>()
  return ctx.session.hook("context", request => {
    if (isTeamSession(request.sessionID) || request.agent !== host.ownerAgent) return
    const dropped = dropWorkerEchoes(request.messages)
    // A request prepared a second time has no reports left to drop and keeps the notice it was given.
    if (!dropped) return
    for (let i = request.messages.length - 1; i >= 0; i--) if (standIns.has(request.messages[i]!)) request.messages.splice(i, 1)
    // Reports that arrive after the owner's turn ended start a new one; it still needs something to answer.
    if (request.messages.at(-1)?.role !== "assistant") return
    const notice: SessionContext["messages"][number] = { role: "user", content: [{ type: "text", text: "ALG team (recorded data): " + dropped +
      (dropped === 1 ? " worker session has" : " worker sessions have") + " finished since your last reply. Their reports are held by the " +
      "plugin; call alg_team with action status for the result if you still need it." }] }
    request.messages.push(notice)
    standIns.add(notice)
  })
}

/** Share of the context a word-for-word record may take when it stands in for a model-written summary. */
export const VERBATIM_SHARE = 0.4
const VERBATIM_FALLBACK_CHARS = 24_000
const SUMMARY_REQUEST = /^\s*(?:You MUST summarize the conversation above|Update the existing checkpoint|The previous response did not fill in)/

/**
 * The conversation written out word for word, in the host's summary layout. Undefined when it
 * holds something that is not text, or is longer than `maxChars`: the host then summarizes as usual.
 */
export function verbatimRecord(messages: SessionContext["messages"], maxChars: number): string | undefined {
  const lines: string[] = []
  for (const message of messages) {
    if (message.role === "system") continue
    const content = message.content as unknown
    const parts = (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []) as
      Array<{ type: string; text?: unknown; name?: unknown; input?: unknown; result?: { type?: string; value?: unknown } }>
    for (const part of parts) {
      if (part.type === "text") {
        const said = typeof part.text === "string" ? part.text.trim() : ""
        if (said && !(message.role === "user" && SUMMARY_REQUEST.test(said))) lines.push("[" + message.role + "] " + said)
      } else if (part.type === "tool-call") {
        lines.push("[assistant called " + String(part.name) + "] " + JSON.stringify(part.input ?? {}))
      } else if (part.type === "tool-result") {
        const value = part.result?.value
        const body = part.result?.type === "content" && Array.isArray(value)
          ? value.map(item => typeof item?.text === "string" ? item.text : "[file]").join("\n")
          : typeof value === "string" ? value : JSON.stringify(value ?? null)
        lines.push("[" + (part.result?.type === "error" ? "error from " : "result of ") + String(part.name) + "] " + body)
      } else if (part.type !== "reasoning" && part.type !== "effort") return undefined
    }
  }
  if (!lines.length) return undefined
  const record = [
    "## Objective",
    "- Answer the user's request, which is quoted word for word under Important Context.",
    "",
    "## Work State",
    "### Active",
    "- Continue from the record under Important Context.",
    "",
    "## Important Context",
    "- This is the conversation so far, kept word for word; nothing in it was summarized or left out. Team workers' own reports are " +
      "held by the plugin and were never part of it.",
    ...lines,
  ].join("\n")
  return record.length <= maxChars ? record : undefined
}

/** Workers run unattended: no ALG owner tools, and no interactive questions. */
function sessionRules(deny: string[]) {
  const actionsDenied = ["alg_investigation", TEAM_TOOL_NAME, "alg_research", "alg_read_only_review", "alg_team_source",
    "question", ...deny]
  return [...new Set(actionsDenied)].map(action => ({ action, resource: "*", effect: "deny" as const }))
}

function textOf(message: Message): string {
  if (message.type !== "assistant") return ""
  return message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
}

function tokensOf(messages: Message[]): TokenUse {
  const total = noTokens()
  for (const message of messages) {
    if (message.type !== "assistant") continue
    const tokens = (message as { tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number } } }).tokens
    if (!tokens) continue
    total.input += tokens.input ?? 0
    total.output += tokens.output ?? 0
    total.reasoning += tokens.reasoning ?? 0
    total.cacheRead += tokens.cache?.read ?? 0
  }
  return total
}

/** Prompt tokens of the first and the fullest request among these messages. */
export function promptSizes(messages: Message[]): PromptSizes | undefined {
  let first: number | undefined
  let peak = 0
  for (const message of messages) {
    if (message.type !== "assistant") continue
    const tokens = (message as { tokens?: { input?: number; cache?: { read?: number } } }).tokens
    if (!tokens) continue
    const size = (tokens.input ?? 0) + (tokens.cache?.read ?? 0)
    if (size <= 0) continue
    first ??= size
    peak = Math.max(peak, size)
  }
  return first === undefined ? undefined : { first, peak }
}

const created = (message: Message) => Number((message as { time?: { created?: unknown } }).time?.created ?? 0)

/** Settle one prompt from a transcript, or undefined while it is still running. */
export function settleTranscript(history: Message[], promptId: string, since: number,
    session?: Pick<Session, "outcome" | "time">): WorkerReply | undefined {
  const start = history.findIndex(m => m.type === "user" && m.id === promptId)
  // A compacted window can drop the prompt; fall back to messages created after dispatch.
  const after = start >= 0 ? history.slice(start + 1) : history.filter(m => created(m) >= since && m.type !== "user")
  if (!after.length) return undefined
  if (after.some(m => m.type === "user")) {
    // Only consider this prompt's own turn.
    after.splice(after.findIndex(m => m.type === "user"))
  }
  const tokens = tokensOf(after)
  const sizes = promptSizes(after)
  // A compaction inside the turn means the worker was given more than its context holds.
  const overflowed = { ...(after.some(m => m.type === "compaction") ? { overflowed: true } : {}), ...(sizes ? { context: sizes } : {}) }
  const idle = [...after].reverse().find(m => m.type === "idle")
  const assistants = after.filter(m => m.type === "assistant")
  const last = [...assistants].reverse().find(m => textOf(m).trim())
  if (idle && idle.type === "idle") {
    if (idle.outcome !== "succeeded") {
      const error = [...assistants].reverse().find(m => m.type === "assistant" && m.error)
      const detail = error?.type === "assistant" && error.error ? ": " + JSON.stringify(error.error).slice(0, 200) : ""
      return { state: "failed", reason: "worker session " + idle.outcome + detail, tokens, ...overflowed }
    }
    return { state: "done", text: last ? textOf(last) : "", tokens, ...overflowed }
  }
  // Hosts that expose only the current window may omit the idle marker.
  const final = assistants.at(-1)
  if (final?.type === "assistant" && final.finish === "stop" && session?.outcome === "succeeded" &&
      session.time.idle !== undefined && session.time.busy !== undefined && Number(session.time.idle) >= Number(session.time.busy) &&
      Number(session.time.idle) >= Number(final.time.completed ?? Infinity)) {
    return { state: "done", text: last ? textOf(last) : "", tokens, ...overflowed }
  }
  return undefined
}

function hostPort(ctx: Context, owner: Session, reserved: string[], compacted: ReadonlySet<string>): WorkerPort {
  const waiting = new Map<string, Promise<unknown>>()
  return {
    async open({ sessionId, agent, model, title, marker, deny }) {
      if (reserved.includes(agent.toLowerCase())) throw new Error("TEAM_AGENT_RESERVED")
      const agentID = agent as NonNullable<Session["agent"]>
      const configured = await ctx.agent.get({ agentID, location: { directory: ctx.location.directory } })
      if (configured.data.id !== agentID || configured.data.mode === "primary") throw new Error("TEAM_AGENT_UNQUALIFIED")
      const child = await ctx.session.create({
        id: sessionId as Session["id"], parentID: owner.id, agent: agentID, title,
        ...(model ? { model: model as NonNullable<Session["model"]> } : {}),
        location: { directory: ctx.location.directory }, metadata: { [MARKER]: marker }, permissions: sessionRules(deny),
      })
      if (child.id !== sessionId || child.parentID !== owner.id) throw new Error("TEAM_CHILD_UNVERIFIED")
    },
    async send({ sessionId, promptId, text, skills, marker }) {
      type Prompt = Parameters<Context["session"]["prompt"]>[0]
      const receipt = await ctx.session.prompt({
        sessionID: sessionId as Session["id"], id: promptId as NonNullable<Prompt["id"]>, delivery: "queue",
        metadata: { [MARKER]: marker }, text,
        ...(skills.length ? { skills: skills.map(id => ({ id })) as unknown as NonNullable<Prompt["skills"]> } : {}),
      })
      if (receipt.id !== promptId || receipt.sessionID !== sessionId) throw new Error("TEAM_PROMPT_UNVERIFIED")
    },
    async reply({ sessionId, promptId, since, until, signal }) {
      const sessionID = sessionId as Session["id"]
      let backoff = 250
      for (;;) {
        const history = await ctx.session.context({ sessionID })
        const final = history.filter(m => m.type === "assistant").at(-1)
        const record = final?.type === "assistant" && final.finish === "stop" ? await ctx.session.get({ sessionID }) : undefined
        const settled = settleTranscript(history, promptId, since, record)
        // The window may no longer show the compaction itself; the hook saw it happen.
        if (settled) return settled.state !== "pending" && compacted.has(sessionId) ? { ...settled, overflowed: true } : settled
        const remaining = until - Date.now()
        if (remaining <= 0 || signal.aborted) return { state: "pending" }
        const began = Date.now()
        let idle = waiting.get(sessionId)
        if (!idle) {
          idle = ctx.session.wait({ sessionID }).catch(() => undefined).finally(() => waiting.delete(sessionId))
          waiting.set(sessionId, idle)
        }
        await waitUntil(signal, Math.min(5000, remaining), idle)
        if (signal.aborted) return { state: "pending" }
        // wait() can return before a queued prompt starts; back off when it returns at once.
        if (Date.now() - began < 100) {
          await waitUntil(signal, Math.min(backoff, until - Date.now()))
          if (signal.aborted) return { state: "pending" }
          backoff = Math.min(backoff * 2, 4000)
        } else backoff = 250
      }
    },
    async stop(sessionId) {
      await ctx.session.interrupt({ sessionID: sessionId as Session["id"] }).catch(() => {})
    },
  }
}

/** Options of one task. Written beside tasks they are refused, never ignored. */
const TASK_OPTIONS = ["check", "reduce", "range", "items", "depends_on", "verify", "cwd"] as const

const toolInput = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...actions] },
    goal: { type: "string", maxLength: 1000, description: "For run: the overall goal shared with every worker." },
    tasks: {
      type: "array", maxItems: 16, description: "For run: tasks to dispatch.",
      items: {
        type: "object", required: ["id", "specialist", "task"], additionalProperties: false,
        properties: {
          id: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$" },
          specialist: { type: "string" },
          task: { type: "string", maxLength: 4000, description: "Self-contained instructions; workers see nothing else of this session." },
          depends_on: { type: "array", maxItems: 8, items: { type: "string" }, description: "Wait for these tasks and receive their results." },
          items: { type: "array", maxItems: 24, items: { type: "string", maxLength: 300 }, description: "Fan out: one worker per item." },
          range: { type: "object", required: ["from", "to", "size"], additionalProperties: false,
            description: "Fan out over numbered things: one worker per slice of `size`, each assigned \"a-b\" with both ends included. Say in task what the numbers count.",
            properties: { from: { type: "integer", minimum: 0 }, to: { type: "integer", minimum: 0 }, size: { type: "integer", minimum: 1 } } },
          reduce: { type: "string", enum: ["sum"],
            description: "With range or items: every worker reports numbers in data and the plugin adds them up. Name the exact data keys in task. You receive the totals, not the reports." },
          check: { type: "object", required: ["specialist"], additionalProperties: false, description: "Independent check; a fail re-dispatches with the failures.",
            properties: { specialist: { type: "string" }, max_attempts: { type: "integer", minimum: 1, maximum: 4 },
              sample: { type: "integer", minimum: 1, maximum: 64, description: "Check only this many slices of a fan-out." } } },
        },
      },
    },
    run_id: { type: "string", maxLength: 32, description: "Defaults to your latest run." },
    task_id: { type: "string", maxLength: 40 },
    rating: { type: "string", enum: ["useful", "wrong", "unused"] },
    lesson_ids: { type: "array", maxItems: 20, items: { type: "string", maxLength: 16 } },
    specialist: { type: "string", maxLength: 48, description: "For lessons: filter by specialist." },
  },
} as const

const commandsInput = (description: string) => ({ type: "array", minItems: 1, maxItems: 5, items: { type: "string", maxLength: 500 }, description }) as const
const cwdInput = { type: "string", maxLength: 200, description: "Folder to run verify in, relative to the project. Defaults to the project folder." } as const
const VERIFY_RULES = "Plain commands only, no pipes or &&: list several, or run a script."
/** The same tool, with what building software adds. Configurations without it keep the schema they had. */
const developmentInput = {
  ...toolInput,
  properties: {
    ...toolInput.properties,
    action: { type: "string", enum: [...actions, ...developmentActions] },
    goal: { type: "string", maxLength: 1000, description: "For run: the overall goal shared with every worker. For plan: what the project is to become." },
    tasks: { ...toolInput.properties.tasks, items: { ...toolInput.properties.tasks.items, properties: { ...toolInput.properties.tasks.items.properties,
      verify: commandsInput("Commands the plugin runs after the worker's report; the task is done only if all exit 0. Required for workers that change files. " + VERIFY_RULES),
      cwd: cwdInput } } },
    milestone: { type: "string", maxLength: 32, description: "For run: the plan's milestone these tasks belong to. For complete: the milestone to accept." },
    milestones: { type: "array", maxItems: 40, description: "For plan: milestones to add, or to change by id. The others stay as they are.",
      items: { type: "object", required: ["id", "title", "criteria", "verify"], additionalProperties: false, properties: {
        id: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$" }, title: { type: "string", maxLength: 200 },
        criteria: { type: "array", minItems: 1, maxItems: 12, items: { type: "string", maxLength: 400 }, description: "What must be true when it is done, checkable in the files." },
        verify: commandsInput("Commands that fail until the milestone works. " + VERIFY_RULES), cwd: cwdInput } } },
    remove: { type: "array", maxItems: 40, items: { type: "string", maxLength: 32 }, description: "For plan: open milestones to drop." },
    notes: { type: "array", maxItems: 10, items: { type: "string", maxLength: 300 }, description: "For plan: decisions later sessions and workers need." },
    replace: { type: "boolean", description: "For plan: drop the open plan for a new goal. Only when the user wants that." },
    close: { type: "boolean", description: "For plan: stop working on the plan. It is kept." },
  },
} as const

function describe(specialists: Specialist[], limits: { workers: number; concurrency: number }, development = false): string {
  const roster = specialists.map(s => s.id + (s.kind === "checker" ? " [checker]" : "") + (s.writes ? " [changes files]" : "") + (s.tier ? " (" + s.tier + ")" : "") + ": " + s.when)
  return [
    "Dispatch a team of specialist sub-agents and read back a short result instead of their work.",
    "run: start tasks (depends_on, range or items fan-out, reduce, check) and wait. wait/status: follow a run.",
    "retry: re-dispatch only the tasks of a run that did not finish. read: one full report.",
    "feedback: rate a report. roster: specialists with track records. lessons/promote/retire: manage what specialists learn.",
    ...(development ? ["plan: read, write or revise the project plan; with no other input it shows the plan. complete: have a milestone run its commands and be judged."] : []),
    "Policy: " + DISPATCH_POLICY.slice(0, 4).join(" "),
    "Limits: one run holds at most " + limits.workers + " workers (every fan-out slice is one), " + limits.concurrency + " at a time.",
    "Specialists: " + roster.join("; "),
  ].join("\n")
}

export async function registerTeam(ctx: Context, host: InvestigationHost, input: TeamConfigInput,
    reservedAgents: string[]): Promise<Registration> {
  const config = teamConfigSchema.parse(input)
  const reserved = reservedAgents.map(agent => agent.toLowerCase())
  for (const specialist of config.specialists) {
    if (reserved.includes(specialist.agent.toLowerCase())) throw new Error("TEAM_AGENT_RESERVED")
  }
  const development = config.development
  // With workers that write, the others must not: only writers take turns.
  const roster = new Map(config.specialists.map(s => [s.id, development && !s.writes ? { ...s, deny: [...new Set([...s.deny, ...EDIT_ACTIONS])] } : s]))
  const acceptor = config.specialists.find(s => s.kind === "checker" && (!development?.checker || s.id === development.checker))
  const writer = new WriterTurn()
  const store = new TeamStore(host.directory, ctx.location.project.id)
  const lifecycle = new AbortController()
  type Listener = (run: RunState) => void
  type Active = { promise: Promise<RunState>; controller: AbortController; runner: TeamRunner; run: RunState; listeners: Set<Listener> }
  const active = new Map<string, Active>()
  const registrations: Registration[] = []
  const projected = new WeakSet<object>()
  function removeProjectedMessages(messages: SessionContext["messages"]) {
    for (let i = messages.length - 1; i >= 0; i--) if (projected.has(messages[i]!)) messages.splice(i, 1)
  }
  // Per owner session, since its latest user prompt: compactions seen and whether the team was used.
  const turns = new Map<string, { compactions: number; dispatched: boolean; request?: string }>()
  const contextLimits = new Map<string, number | null>()
  /** Worker sessions the host has compacted. */
  const compactedWorkers = new Set<string>()
  let disposed = false

  function turnOf(sessionID: string) {
    let turn = turns.get(sessionID)
    if (!turn) {
      turn = { compactions: 0, dispatched: false }
      turns.set(sessionID, turn)
      while (turns.size > TRACKED_TURNS) turns.delete(turns.keys().next().value!)
    }
    return turn
  }

  async function contextLimit(model: { providerID: string; id: string }) {
    const key = model.providerID + "/" + model.id
    if (contextLimits.has(key)) return contextLimits.get(key) ?? undefined
    try {
      const models = await ctx.model.list({ location: { directory: ctx.location.directory } })
      const found = models.data.find(m => m.providerID === model.providerID && m.id === model.id)
      const limit = found && Number.isSafeInteger(found.limit?.context) && found.limit.context > 0 ? found.limit.context : null
      contextLimits.set(key, limit)
      return limit ?? undefined
    } catch {
      return undefined // Not cached: a later request retries the lookup.
    }
  }

  /** Context limits of the workers' models and the facts measured for them, when the plugin sizes range fan-outs. */
  async function sizingPlan(owner: Session): Promise<SizingPlan | undefined> {
    if (config.sizing.mode !== "measured") return undefined
    const limits = new Map<string, number>()
    for (const specialist of config.specialists) {
      const model = specialistModel(config, specialist, owner.model as ModelRef | undefined)
      const limit = model ? await contextLimit(model) : undefined
      if (model && limit) limits.set(modelKey(model), limit)
    }
    const records = store.checkRecords()
    return { target: config.sizing.target, context: key => limits.get(key), fact: (specialist, model) => store.fact("slice_cost", specialist, model),
      record: (specialist, model) => records.find(r => r.specialist === specialist && r.model === model) }
  }

  function runner(owner: Session, listeners?: Set<Listener>) {
    return new TeamRunner({ port: hostPort(ctx, owner, reserved, compactedWorkers), store, config, roster, newId, sessionPrefix: TEAM_SESSION_PREFIX,
      writer, directory: host.directory,
      onProgress(run) { listeners?.forEach(notify => notify(run)) },
      ...(owner.model ? { ownerModel: owner.model as ModelRef } : {}) })
  }

  /** One executor per run. Resumes a journaled run after a restart. */
  function ensure(owner: Session, run: RunState): Active {
    const existing = active.get(run.runId)
    if (existing) return existing
    const controller = new AbortController()
    const abort = () => controller.abort()
    lifecycle.signal.addEventListener("abort", abort, { once: true })
    const listeners = new Set<Listener>()
    const team = runner(owner, listeners)
    const promise = team.execute(run, run.created + HARD_LIMIT_MS, controller.signal)
      .then(async finished => { await settleAcceptance(finished); return finished })
      .finally(() => {
        lifecycle.signal.removeEventListener("abort", abort)
        if (active.get(run.runId)?.promise === promise) active.delete(run.runId)
      })
    const entry = { promise, controller, runner: team, run, listeners }
    // A status-only resume may have no waiter. Observe failures here while
    // preserving the original rejection for any attached tool call.
    void promise.catch(() => {})
    active.set(run.runId, entry)
    return entry
  }

  async function follow(owner: Session, run: RunState, signal: AbortSignal, notify: Listener): Promise<RunState> {
    notify(run)
    if (run.status !== "running") return run
    const entry = ensure(owner, run)
    entry.listeners.add(notify)
    try {
      await waitUntil(signal, config.waitMs, entry.promise)
      if (signal.aborted && entry.run.status === "running") {
        entry.controller.abort()
        await entry.runner.cancel(entry.run)
      }
      return entry.run
    } finally {
      entry.listeners.delete(notify)
    }
  }

  /** The executor's live object when one is running, else the journal. */
  function liveRun(owner: Session, runId: string | undefined): RunState {
    const id = runId ?? store.runsFor(owner.id).at(-1)
    const live = id ? active.get(id)?.run : undefined
    const run = live ?? (id ? store.readRun(id) : undefined)
    if (!run || run.owner !== owner.id) throw new PlanError("Unknown run" + (runId ? " " + runId : "; start one with action run"))
    return run
  }

  function roster_(): object {
    const rows = store.scoreboard()
    const lessons = store.lessons()
    return {
      policy: DISPATCH_POLICY,
      specialists: config.specialists.map(s => {
        const book = store.playbook(s.id)
        const mine = rows.filter(r => r.specialist === s.id)
        const sum = (field: keyof typeof mine[number]) => mine.reduce((total, r) => total + (r[field] as number), 0)
        return {
          id: s.id, kind: s.kind, when: s.when, agent: s.agent,
          model: s.model ? modelKey(s.model) : s.tier ?? "owner", skills: s.skills,
          playbook: { revision: book.revision, notes: book.entries.length },
          record: { dispatched: sum("dispatched"), reported: sum("reported"), invalid: sum("invalid"), failed: sum("failed"),
            check_pass: sum("check_pass"), check_fail: sum("check_fail"), useful: sum("useful"), wrong: sum("wrong"),
            tokens_in: sum("tokens_in"), tokens_out: sum("tokens_out") },
          inbox: lessons.filter(l => l.specialist === s.id && l.status === "inbox").length,
          ...(lessons.some(l => l.specialist === s.id && l.status === "trial") ? { on_trial: lessons.find(l => l.specialist === s.id && l.status === "trial")!.id } : {}),
        }
      }),
      skill_gaps: lessons.filter(l => l.kind === "skill_gap" && l.status === "inbox")
        .sort((a, b) => b.count - a.count).slice(0, 5).map(l => ({ id: l.id, specialist: l.specialist, text: l.text, count: l.count })),
    }
  }

  // Building software -------------------------------------------------------

  /**
   * Ask the user's permission rules about commands exactly as OpenCode asks them for its own shell tool, prompting when a
   * rule says so. The plugin runs nothing that this has not allowed in the same process.
   */
  async function authorize(call: ToolCall, commands: string[]) {
    const resources = [...new Set(commands)]
    if (!resources.length) return
    // A journal read back from disk gets the same test as a new request.
    for (const command of resources) {
      const problem = commandProblem(command)
      if (problem) throw new PlanError("Command \"" + command.slice(0, 80) + "\" " + problem)
    }
    type Request = Parameters<Context["permission"]["assert"]>[0]
    try {
      await ctx.permission.assert({ sessionID: call.sessionID, agent: call.agent, action: SHELL_ACTION, resources, save: resources,
        metadata: { command: resources.join("\n"), alg: "verify" },
        ...(call.messageID && call.id ? { source: { type: "tool", messageID: call.messageID, id: call.id } } : {}) } as Request)
    } catch (error) {
      if ((error as { _tag?: unknown } | null)?._tag !== "Tool.Error") throw new HostStop(error)
      throw new PlanError("OpenCode's permission rules do not let " + call.agent + " run " + resources.map(c => "`" + c + "`").join(", ") + ": " +
        message(error) + " Nothing was started. Use commands that are allowed, or ask the user to allow these.")
    }
  }
  const commandsOf = (tasks: RunState["tasks"]) => tasks.flatMap(task => task.verify?.commands.map(c => c.command) ?? [])
  /** Before a journaled run continues in this process, what it would run is allowed again. */
  async function authorizeResume(call: ToolCall, run: RunState) {
    if (run.status === "running" && !active.has(run.runId)) await authorize(call, commandsOf(run.tasks.filter(task => !TERMINAL.has(task.status))))
  }

  function openPlan(): Project {
    const project = store.project()
    if (project?.status !== "open") throw new PlanError(project ? "The project plan is " + project.status + ". Add or change milestones with action plan to open it again."
      : "This project has no plan. Record one with action plan first.")
    return project
  }
  function milestoneOf(project: Project, id: unknown): Milestone {
    const milestone = project.milestones.find(m => m.id === id)
    if (!milestone) throw new PlanError("Unknown milestone; the plan has " + project.milestones.map(m => m.id).join(", "))
    if (milestone.status === "done") throw new PlanError("Milestone " + milestone.id + " is already done. Change its criteria or commands with action plan to reopen it.")
    return milestone
  }

  /** What an acceptance run found, in the terms the plan records. */
  function verdictOf(run: RunState) {
    const task = run.tasks[0]!
    const broken = (task.verified ?? []).flatMap((result, i) => result.exit === 0 ? [] : [{ result, milestones: task.verify!.commands[i]?.milestones ?? [] }])
    const verdict = task.checkerReport?.verdict
    const result = run.status === "done" && task.status === "done" && verdict?.result === "pass" ? "accepted" as const
      : run.status === "done" && (broken.length || verdict?.result === "fail") ? "rejected" as const : "inconclusive" as const
    return { result,
      failures: result === "accepted" ? [] : broken.length ? broken.map(b => commandFailure(b.result, 600))
        : result === "rejected" ? verdict!.failures : [task.error ?? task.checkerReport?.summary ?? "the check gave no verdict"],
      regressed: run.status !== "done" ? [] : [...new Set(broken.filter(b => !b.milestones.includes(run.milestone!)).flatMap(b => b.milestones))] }
  }

  /** Record a finished acceptance run in the plan. Safe to call again, such as after a crash between the two writes. */
  async function settleAcceptance(run: RunState) {
    if (!run.acceptance || run.status === "running") return
    const outcome = verdictOf(run)
    const accepted = await store.updateProject(project => {
      const milestone = project?.milestones.find(m => m.id === run.milestone)
      if (!project || !milestone) return { value: false }
      // The plan may have moved on while the check ran. What was judged is then not what is asked for.
      const judged = JSON.parse(run.brief!) as { criteria: string[]; commands: string[] }
      const same = JSON.stringify([judged.criteria, judged.commands]) === JSON.stringify([milestone.criteria, milestone.verify])
      const changed = applyAcceptance(project, { milestone: milestone.id, run: run.runId, ...outcome,
        ...(same ? {} : { result: "inconclusive" as const, failures: ["the milestone changed while it was being checked"] }) })
      return { ...(changed ? { project } : {}), value: changed && same && outcome.result === "accepted" }
    })
    if (accepted) await store.renewDispatches(run.owner)
  }

  function renderAcceptance(run: RunState): string {
    const task = run.tasks[0]!
    const project = store.project()
    const last = project?.milestones.find(m => m.id === run.milestone)?.last
    const { result, failures, regressed } = verdictOf(run)
    const recorded = last?.run === run.runId && last.result !== "regressed" ? last : { result, failures }
    const checker = task.checkerReport
    return JSON.stringify({ run_id: run.runId, status: run.status, milestone: run.milestone, result: recorded.result,
      commands: (task.verified ?? []).map(r => ({ command: r.command, exit: r.exit, ms: r.ms })),
      ...(recorded.failures.length ? { failures: recorded.failures } : {}),
      ...(regressed.length ? { broke_milestones: regressed } : {}),
      ...(checker ? { check: { verdict: checker.verdict?.result, summary: checker.summary.slice(0, 400),
        ...(checker.open_questions.length ? { open_questions: checker.open_questions } : {}) } } : {}),
      ...(project ? { milestones_done: project.milestones.filter(m => m.status === "done").length + " of " + project.milestones.length } : {}),
      next: recorded.result === "rejected" ? (regressed.length ? "Commands of milestones that were done fail now, so those are open again. " : "") +
          "Dispatch work that fixes the cause of each failure, then call complete again." +
          ((project?.milestones.find(m => m.id === run.milestone)?.failed ?? 0) >= 3 ? " It has been rejected at least three times: first tell the user what keeps failing and ask how to go on." : "")
        : recorded.result === "inconclusive" ? "The milestone stays open. Deal with the reason given, then call complete again." : project ? nextMilestone(project) : "" })
  }
  async function render(run: RunState): Promise<string> {
    if (!run.acceptance || run.status === "running") return renderDigest(run)
    await settleAcceptance(run)
    return renderAcceptance(run)
  }

  /** What the milestone's workers reported, for the checker to verify. */
  function claims(milestone: Milestone) {
    return milestone.runs.flatMap(id => store.readRun(id)?.tasks ?? []).filter(task => task.writes && task.status === "done" && task.report).slice(-12)
      .map(task => ({ claim: task.report!.summary.slice(0, 400), confidence: "medium" as const,
        evidence: task.report!.findings.flatMap(f => f.evidence.slice(0, 2)).slice(0, 8) }))
  }

  async function execute(action: Action, args: Record<string, unknown>, owner: Session, signal: AbortSignal, notify: Listener, call: ToolCall): Promise<string> {
    switch (action) {
      case "plan": {
        const input = Object.fromEntries(["goal", "milestones", "remove", "notes", "replace", "close"]
          .flatMap(key => args[key] === undefined || args[key] === null ? [] : [[key, args[key]]])) as PlanInput
        if (!Object.keys(input).length) {
          const project = store.project()
          return project ? renderProject(project) : JSON.stringify({ project: null, next: "No plan is recorded. Create one with goal and milestones." })
        }
        // Checked before the user is asked about its commands, and again against the plan as it is when it is written.
        revise(store.project(), input, newId)
        await authorize(call, (input.milestones ?? []).flatMap(m => m.verify as string | string[]))
        return renderProject(await store.updateProject(existing => {
          const change = revise(existing, input, newId)
          return { ...change, value: change.project }
        }))
      }
      case "complete": {
        const project = openPlan()
        const milestone = milestoneOf(project, args.milestone)
        const running = [...active.values()].map(entry => entry.run).filter(run => run.status === "running")
        const judging = running.find(run => run.acceptance && run.milestone === milestone.id && run.owner === owner.id)
        if (judging) return render(await follow(owner, judging, signal, notify))
        const writing = running.find(run => run.tasks.some(task => task.writes && !TERMINAL.has(task.status)))
        if (writing) throw new PlanError("Run " + writing.runId + " is still changing files. Wait for it, then call complete.")
        const commands = acceptanceCommands(project, milestone)
        for (const { cwd } of commands) commandDirectory(host.directory, cwd)
        await authorize(call, commands.map(c => c.command))
        const now = Date.now()
        const run: RunState = { version: 1, runId: runIdFor(owner.id, newId()), owner: owner.id, goal: project.goal, created: now, updated: now,
          status: "running", acceptance: true, milestone: milestone.id, brief: milestoneBrief(project, milestone), tasks: [{
            id: "accept-" + milestone.id, group: milestone.id, specialist: acceptor!.id, task: "Decide whether milestone " + milestone.id + " is done.",
            depends_on: [], status: "waiting", attempt: 1, repaired: false, playbook: "none", model: "plugin", tokens: noTokens(), ms: 0, history: [],
            accept: true, verify: { commands, max_attempts: 1 },
            report: { summary: "Milestone " + milestone.id + " reported complete", findings: claims(milestone), open_questions: [], lessons: [], skills_used: [] },
            check: { specialist: acceptor!.id, max_attempts: 1 } }] }
        store.writeRun(run)
        await store.registerRun(owner.id, run.runId)
        return render(await follow(owner, run, signal, notify))
      }
      case "roster": {
        return JSON.stringify({ ...roster_(), dispatches: { used: store.dispatches(owner.id), limit: config.maxDispatchesPerSession } })
      }
      case "run": {
        // A task option written beside tasks would otherwise be dropped without a word, and the run would go
        // ahead without the check or the totals its caller believed it had asked for.
        const misplaced = TASK_OPTIONS.filter(key => args[key] !== undefined && args[key] !== null)
        if (misplaced.length) throw new PlanError(misplaced.join(", ") + (misplaced.length === 1 ? " belongs" : " belong") +
          " inside a task, next to its id and specialist, not beside tasks. Nothing was dispatched.")
        const runId = runIdFor(owner.id, newId())
        const project = args.milestone !== undefined && args.milestone !== null ? openPlan() : undefined
        const milestone = project && milestoneOf(project, args.milestone)
        const goal = typeof args.goal === "string" ? args.goal : project?.goal
        const run = planRun({ ...(goal ? { goal } : {}), tasks: args.tasks as never },
          roster, config, owner.id, runId, owner.model as ModelRef | undefined, await sizingPlan(owner))
        for (const task of run.tasks) for (const { cwd } of task.verify?.commands ?? []) commandDirectory(host.directory, cwd)
        await authorize(call, commandsOf(run.tasks))
        if (project && milestone) {
          run.milestone = milestone.id
          run.brief = milestoneBrief(project, milestone)
        }
        store.writeRun(run)
        await store.registerRun(owner.id, runId)
        if (milestone) await store.updateProject(stored => {
          if (stored) linkRun(stored, milestone.id, runId)
          return { ...(stored ? { project: stored } : {}), value: undefined }
        })
        return render(await follow(owner, run, signal, notify))
      }
      case "wait": case "status": {
        const run = liveRun(owner, args.run_id as string | undefined)
        await authorizeResume(call, run)
        if (action === "status") {
          if (run.status === "running") ensure(owner, run)
          notify(run)
          return render(run)
        }
        return render(await follow(owner, run, signal, notify))
      }
      case "retry": {
        const run = liveRun(owner, args.run_id as string | undefined)
        if (run.acceptance && run.status !== "running") throw new PlanError("Call action complete to judge the milestone again")
        await authorizeResume(call, run)
        if (run.status === "running") return render(await follow(owner, run, signal, notify))
        await authorize(call, commandsOf(run.tasks.filter(task => task.status !== "done" && !task.superseded)))
        if ((run.status === "cancelled" && active.has(run.runId)) || !reopen(run)) {
          notify(run)
          return renderDigest(run)
        }
        store.writeRun(run)
        return render(await follow(owner, run, signal, notify))
      }
      case "read": {
        const run = liveRun(owner, args.run_id as string | undefined)
        const task = run.tasks.find(t => t.id === args.task_id)
        if (!task) throw new PlanError("Unknown task_id; tasks: " + run.tasks.map(t => t.id).join(", "))
        return renderTask(run, task)
      }
      case "feedback": {
        const run = liveRun(owner, args.run_id as string | undefined)
        const task = run.tasks.find(t => t.id === args.task_id)
        const rating = args.rating
        if (!task || !task.report) throw new PlanError("feedback needs task_id of a reported task")
        if (rating !== "useful" && rating !== "wrong" && rating !== "unused") throw new PlanError("rating must be useful, wrong or unused")
        if (task.rating) return JSON.stringify({ recorded: false, reason: "already rated " + task.rating })
        task.rating = rating
        store.writeRun(run)
        await store.score({ specialist: task.specialist, playbook: task.playbook, model: task.model }, { [rating]: 1 })
        await store.rateLessons(run.runId, task.id, rating)
        return JSON.stringify({ recorded: true, task: task.id, rating })
      }
      case "lessons": {
        const filter = typeof args.specialist === "string" ? args.specialist : undefined
        const entries = store.lessons().filter(l => !filter || l.specialist === filter)
          .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || b.count - a.count || b.last - a.last)
        const drafts = store.drafts().filter(d => !filter || d.specialist === filter)
        return JSON.stringify({
          promotion: config.learning.promotion,
          lessons: entries.slice(0, 40).map(l => ({ id: l.id, specialist: l.specialist, kind: l.kind, text: l.text,
            ...(l.applies_to ? { applies_to: l.applies_to } : {}), runs: l.count, status: l.status, useful: l.useful, wrong: l.wrong,
            ...(l.variants ? { rewordings: l.variants } : {}), ...(l.specific ? { cites_numbers: true } : {}),
            ...(l.trial ? { trial: { with: l.trial.with, without: l.trial.without, ...(l.trial.after ? { after: l.trial.after } : {}),
              ...(l.trial.result ? { result: l.trial.result, reason: l.trial.reason } : {}) } } : {}) })),
          total: entries.length,
          ...(drafts.length ? { skill_drafts: drafts.map(d => ({ ...d, note: "Draft for the user to review; not installed." })) } : {}),
        })
      }
      case "promote": case "retire": {
        const ids = Array.isArray(args.lesson_ids) ? args.lesson_ids.filter((id): id is string => typeof id === "string") : []
        if (!ids.length) throw new PlanError(action + " needs lesson_ids")
        if (action === "promote" && config.learning.promotion === "off") throw new PlanError("Lesson promotion is off in this configuration")
        const changed = action === "promote" ? await store.promote(ids, "owner") : await store.retire(ids)
        return JSON.stringify({ [action === "promote" ? "promoted" : "retired"]: changed,
          playbooks: Object.fromEntries(Object.entries(store.playbooks()).map(([id, book]) => [id, { revision: book.revision, notes: book.entries.length }])) })
      }
      case "cancel": {
        const run = liveRun(owner, args.run_id as string | undefined)
        const entry = active.get(run.runId)
        entry?.controller.abort()
        await (entry?.runner ?? runner(owner)).cancel(run)
        notify(run)
        return render(run)
      }
    }
  }

  async function dispose() {
    disposed = true
    lifecycle.abort()
    await Promise.allSettled(registrations.splice(0).map(r => r.dispose()))
  }

  try {
    // Team sessions never see ALG owner tools and never wait on an approval prompt.
    registrations.push(await ctx.permission.hook("evaluate", event => {
      if (!isTeamSession(event.sessionID)) return
      if (event.action.startsWith("alg_")) event.effect = "deny"
      else if (event.effect === "ask") {
        event.effect = "deny"
        event.message = "ALG team workers run unattended; requests that need approval are denied."
      }
    }))
    for (const kind of ["context", "generate", "compaction"] as const) {
      registrations.push(await ctx.session.hook(kind, event => {
        if (!isTeamSession(event.sessionID) || !event.tools) return
        event.tools = Object.fromEntries(Object.entries(event.tools).filter(([name]) => !name.startsWith("alg_")))
      }))
    }
    // Dispatch policy in context: a turn starts at each user prompt; owner compactions count against it.
    registrations.push(await ctx.session.hook("prompt", event => {
      if (isTeamSession(event.sessionID)) return
      // Kept outside the context so that it can be restated if a compaction summarizes it away.
      const request = typeof event.prompt?.text === "string" ? event.prompt.text.trim().slice(0, REQUEST_MAX_CHARS) : ""
      turns.set(event.sessionID, { compactions: 0, dispatched: false, ...(request ? { request } : {}) })
    }))
    registrations.push(await ctx.session.hook("compaction", async event => {
      // A worker that is compacted was handed more than its context holds; its task is told so when it settles.
      if (isTeamSession(event.sessionID)) { compactedWorkers.add(event.sessionID); return }
      if (event.agent !== host.ownerAgent) return
      // The summary is written from what the owner said and did, not from every worker's report.
      if (Array.isArray(event.messages)) removeProjectedMessages(event.messages)
      const dropped = Array.isArray(event.messages) ? dropWorkerEchoes(event.messages) : 0
      if (dropped && !event.result) {
        // The host counts those reports when it decides to compact. Without them the conversation is
        // usually small, and is then kept word for word instead of being rewritten by a model.
        const limit = await contextLimit(event.model)
        const record = verbatimRecord(event.messages, limit ? Math.floor(limit * VERBATIM_SHARE * 3.5) : VERBATIM_FALLBACK_CHARS)
        if (record) {
          event.result = { summary: record, metadata: { source: "alg.team.verbatim", dropped } }
          return
        }
      }
      turnOf(event.sessionID).compactions++
    }))
    // The owner is told its context size and when to delegate, and is pushed to delegate once a turn outgrows it.
    registrations.push(await ctx.session.hook("context", async request => {
      for (let i = request.system.length - 1; i >= 0; i--) if (projected.has(request.system[i]!)) request.system.splice(i, 1)
      if (disposed || isTeamSession(request.sessionID) || request.agent !== host.ownerAgent) return
      const limit = await contextLimit(request.model)
      const add = (text: string) => {
        const part = { type: "text" as const, text }
        projected.add(part)
        request.system.push(part)
      }
      add(ownerBriefing(limit))
      if (config.sizing.mode === "measured") add(sizingBriefing(store.facts(), config.sizing.target,
        store.checkRecords().filter(r => roster.get(r.specialist)?.kind === "worker")))
      const notes = config.learning.promotion === "verified" ? notesBriefing(store.drafts()) : undefined
      if (notes) add(notes)
      if (development) {
        add(DEVELOPMENT_BRIEFING)
        const project = store.project()
        const plan = project && projectBriefing(project)
        if (plan) add(plan)
      }
      const turn = turnOf(request.sessionID)
      if (turn.dispatched) return
      const share = limit ? estimateTokens(request.messages) / limit : 0
      if (turn.compactions || share >= PRESSURE_SHARE) add(pressureNotice({ compactions: turn.compactions, share }))
    }))
    // Restore the request and current team state when the host rebuilds or compacts the context.
    registrations.push(await ctx.session.hook("context", async request => {
      removeProjectedMessages(request.messages)
      if (disposed || isTeamSession(request.sessionID) || request.agent !== host.ownerAgent) return
      const seen = JSON.stringify(request.messages.map(m => m.content))
      const turn = turnOf(request.sessionID)
      const lines: string[] = []
      // JSON.stringify escapes the request the same way it is escaped inside `seen`.
      if (turn.compactions && turn.request && !seen.includes(JSON.stringify(turn.request.slice(0, 200)).slice(1, -1))) {
        lines.push("ALG (recorded data): your context was compacted during this task. The request you are answering, word for word: " +
          JSON.stringify(turn.request) + " Finish by answering exactly that, in the form it asks for.")
      }
      const indexed = store.runsFor(request.sessionID)
      const statuses = visibleRunStatuses(request.messages)
      const ownedRun = (id: string) => {
        const run = active.get(id)?.run ?? store.readRun(id)
        return run?.owner === request.sessionID ? run : undefined
      }
      // Prefer in-process work, then recover still-running journal entries even if compaction hid their digests.
      const inProcess = [...active.values()].filter(({ run }) => run.owner === request.sessionID)
      const ids = new Set([...inProcess.map(({ run }) => run.runId).reverse(), ...indexed.slice().reverse()])
      let hasRunning = false
      for (const id of ids) {
        const run = ownedRun(id)
        if (run?.status !== "running") continue
        const label = active.has(id) ? "ALG team (live): " : "ALG team (last recorded): "
        lines.push(label + id + " " + teamActivity(run) + ". Use alg_team wait for the result.")
        hasRunning = true
        if (lines.length >= MAX_RUN_POINTERS) break
      }

      // A newer result for the same run supersedes its old running digest. Refresh only one
      // settled run per request, and only fall back to the latest dispatch when no work is running.
      let run: RunState | undefined
      for (const [id, status] of [...statuses].reverse()) {
        if (status !== "running") continue
        const candidate = ownedRun(id)
        if (!candidate || candidate.status === "running") continue
        run = candidate
        break
      }
      const latest = indexed.at(-1)
      if (!run && !hasRunning && latest && !seen.includes(latest) && !statuses.has(latest)) run = ownedRun(latest)
      if (run && run.status !== "running") {
        const done = run.tasks.filter(t => t.status === "done").length
        // A short result is restated whole, so the owner need not ask for it again; a long one is pointed to.
        const result = renderDigest(run)
        lines.push(result.length <= RESULT_MAX_CHARS
          ? "ALG team (recorded data): the current result, kept outside your context: " + result
          : ("ALG team (recorded data): run " + run.runId + " is " + run.status + " with " + done + " of " +
            run.tasks.length + " tasks done. Call alg_team with action status and run_id " + run.runId + " for its digest.")
            .slice(0, POINTER_MAX_CHARS))
      }
      if (!lines.length) return
      const text = lines.join("\n")
      let latestUser = request.messages.length - 1
      while (latestUser >= 0 && request.messages[latestUser]?.role !== "user") latestUser--
      if (latestUser < 0) return
      const pointer: SessionContext["messages"][number] = { role: "user", content: [{ type: "text", text }] }
      request.messages.splice(latestUser, 0, pointer)
      projected.add(pointer)
    }))
    registrations.push(await ctx.tool.transform(editor => {
      if (editor.get(TEAM_TOOL_NAME)) throw new Error("V2_PREVIEW_TOOL_COLLISION")
      editor.add({
        name: TEAM_TOOL_NAME,
        description: describe(config.specialists, { workers: config.maxWorkersPerRun, concurrency: config.concurrency }, !!development),
        input: development ? developmentInput : toolInput,
        options: { permission: TEAM_TOOL_NAME, codemode: false },
        async execute(raw, call) {
          const stream = activity(call)
          try {
            if (disposed || call.signal.aborted) throw new PlanError("Team unavailable")
            const args = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
            const action = args.action as Action
            if (!(actions as readonly string[]).includes(action) && !(development && (developmentActions as readonly string[]).includes(action))) {
              throw new PlanError("Unknown action")
            }
            const owner = await host.liveOwner(call)
            const content = await execute(action, args, owner, call.signal, run => stream.update(teamActivity(run)), call)
            if (action === "run") turnOf(owner.id).dispatched = true // Reached only when the plan was accepted.
            const metadata = stream.finish()
            return { content, ...(metadata && { metadata }) }
          } catch (error) {
            stream.finish()
            if (error instanceof HostStop) throw error.reason
            const reason = error instanceof PlanError || error instanceof ProjectError ? error.message
              : error instanceof Error && error.message === "OWNER_REQUIRED" ? "Only the investigation owner can use the team"
              : "Team operation refused: " + message(error)
            return { content: JSON.stringify({ error: reason }) }
          }
        },
      })
    }))
  } catch (error) {
    await dispose()
    throw error
  }
  return { dispose }
}
