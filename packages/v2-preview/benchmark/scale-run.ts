import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import type { SessionMessageInfo } from "@opencode/client"
import { fixtureProject, hostVersion, requestOptions, startHost } from "../acceptance/host.ts"
import { fileDigest, isolate, waitFor } from "../acceptance/runtime.ts"
import { MEMORY_FILES, teamStoreName, type FactEntry } from "../src/team/store.ts"
import { pluginId } from "./host.ts"
import { importNativeCredential, nativeModel, nativeProviderConfig, parseNativeAuthImport } from "./native-provider.ts"
import { formatAnswer, gradeScale, MAX_SCALE_SIZE, scaleCase, VARIANTS, type ScaleCase, type ScaleVariant } from "./scale-cases.ts"
import { scriptedScaleModel, startScaleScript } from "./scale-script.ts"
import { RECORDS_SERVER, recordTools, startRecords } from "./scale-tools.ts"

/**
 * build: OpenCode's Build agent alone. alg-team: the team as first measured. alg-fresh: the team with range
 * fan-outs sized from measured worker context use, starting every run with empty memory. alg-learn: the same,
 * keeping the team's memory (its verified facts, lessons and track record) from one run to the next. alg-notes:
 * alg-learn with verified promotion, so that lessons workers propose are tried, adopted or retired across runs.
 */
export const ARMS = ["build", "alg-team", "alg-fresh", "alg-learn", "alg-notes"] as const
export type Arm = typeof ARMS[number]
const teamArm = (arm: Arm) => arm !== "build"
const CONTEXT_TOKENS = 32768
const deny = { action: "*", resource: "*", effect: "deny" }
const allow = (action: string, resource = "*") => ({ action, resource, effect: "allow" })
const recordPermissions = [deny, allow("mcp.use", RECORDS_SERVER),
  ...Object.values(recordTools).flatMap(name => [allow("tool.use", name), allow(name)])]

/** A generic roster for record investigations. The prompt never mentions it. */
export const scaleTeam = {
  specialists: [
    { id: "scout", agent: "alg-team-scout", when: "First look at a record set of unknown size or format",
      instructions: "Size an unfamiliar record set: page through the list, read a few records, and report how many there are, their format and any pitfalls in reading them." },
    { id: "counter", agent: "alg-team-counter", when: "Exact counts or extraction over an assigned slice of records",
      instructions: "Read every record in your assigned slice with the record tools and count exactly. Report the numbers the task asks for, and cite the first and last record path you read." },
    { id: "verifier", agent: "alg-team-verifier", kind: "checker", when: "Independent check of counts and arithmetic",
      instructions: "Re-read the records the report covers and recompute its numbers. Fail only on specific, evidenced errors." },
  ],
  concurrency: 6, maxWorkersPerRun: 64, maxDispatchesPerSession: 200, waitMs: 30 * 60_000,
  learning: { promotion: "corroborated", minCorroboration: 2 },
}

/**
 * The team that sizes range fan-outs from measurements. Lessons are still collected but not put into workers'
 * prompts, so what changes between runs is only what the plugin measured.
 */
export const sizedTeam = { ...scaleTeam, learning: { promotion: "off" }, sizing: { mode: "measured" } }
/** The sized team whose lessons reach workers' prompts only after a trial on half of a specialist's tasks. */
export const notesTeam = { ...sizedTeam, learning: { promotion: "verified", minCorroboration: 2, trialTasks: 6 } }
const teamFor = (arm: Arm) => arm === "alg-notes" ? notesTeam : arm === "alg-fresh" || arm === "alg-learn" ? sizedTeam : scaleTeam
/** Arms that keep the team's memory between runs. */
const remembers = (arm: Arm) => arm === "alg-learn" || arm === "alg-notes"

/** What a team store has learned: its facts in full, and counts of its lessons and playbook notes. */
export async function memorySummary(directory: string) {
  const read = async <T>(name: string, fallback: T): Promise<T> =>
    JSON.parse(await readFile(join(directory, name), "utf8").catch(() => JSON.stringify(fallback))) as T
  const facts = (await read<{ entries: FactEntry[] }>("facts.json", { entries: [] })).entries
  const lessons = (await read<{ entries: { status: string; text: string; count: number; trial?: { result?: string; reason?: string; with: object; without: object; after?: object } }[] }>(
    "lessons.json", { entries: [] })).entries
  const books = await read<Record<string, { entries: unknown[] }>>("playbooks.json", {})
  return {
    facts: facts.map(({ observations, ...fact }) => ({ ...fact, observations: observations.length,
      slices: observations.map(o => [o.units, o.first, o.peak, o.overflowed ? 1 : 0]) })),
    lessons: { total: lessons.length, promoted: lessons.filter(l => l.status === "promoted").length,
      trial: lessons.filter(l => l.status === "trial").length, retired: lessons.filter(l => l.status === "retired").length,
      tried: lessons.filter(l => l.trial).map(l => ({ text: l.text.slice(0, 200), runs: l.count, status: l.status, ...l.trial })) },
    playbookNotes: Object.fromEntries(Object.entries(books).map(([id, book]) => [id, book.entries.length])),
  }
}

/** Copy what a team learned between its store and a memory directory kept outside the run. */
async function copyMemory(from: string, to: string) {
  await mkdir(to, { recursive: true, mode: 0o700 })
  for (const name of MEMORY_FILES) await copyFile(join(from, name), join(to, name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
}

type Turn = { text: string; rows: SessionMessageInfo[] }
type Client = Awaited<ReturnType<typeof startHost>>["client"]

async function fullTranscript(client: Client, sessionID: string, maxPages = 64) {
  const rows: SessionMessageInfo[] = []
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const result = await client.message.list({ sessionID, limit: 64, ...(cursor ? { cursor } : { order: "asc" }) }, requestOptions(20_000))
    rows.push(...result.data)
    if (result.data.length < 64 || !result.cursor.next) return rows
    cursor = result.cursor.next
  }
  throw new Error("TRANSCRIPT_TOO_LONG")
}

function finishedTurn(rows: SessionMessageInfo[], promptId: string): Turn | undefined {
  const start = rows.findIndex(row => row.type === "user" && row.id === promptId)
  if (start < 0) return
  const end = rows.findIndex((row, i) => i > start && (row.type === "idle" || row.type === "user"))
  if (end < 0) return
  const idle = rows[end]
  if (idle?.type !== "idle" || idle.outcome !== "succeeded") throw new Error("HOST_TURN_FAILED")
  const turn = rows.slice(start + 1, end)
  const answer = turn.slice().reverse().find(row => row.type === "assistant" && row.finish === "stop")
  const text = answer?.type === "assistant" ? answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n") : ""
  return { text, rows: turn }
}

/** Characters a tool result put into the agent's context. */
function resultChars(state: unknown) {
  const content = (state as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return 0
  return content.reduce((sum: number, part) => {
    const text = (part as { text?: unknown } | null)?.text
    return sum + (typeof text === "string" ? text.length : JSON.stringify(part ?? null).length)
  }, 0)
}

/** Who wrote a compaction: the plugin's own source name when it supplied the result, otherwise the host's model. */
const compactionSource = (row: SessionMessageInfo) => {
  const source = (row as { metadata?: Record<string, unknown> }).metadata?.source
  return typeof source === "string" ? source : "model"
}

export function usage(rows: readonly SessionMessageInfo[]) {
  let input = 0, output = 0, cached = 0, calls = 0, peak = 0
  const tools: Record<string, number> = {}
  const toolChars: Record<string, number> = {}
  for (const row of rows) {
    if (row.type !== "assistant") continue
    calls++
    const tokens = (row as { tokens?: { input?: number; output?: number; cache?: { read?: number } } }).tokens
    input += tokens?.input ?? 0
    output += tokens?.output ?? 0
    cached += tokens?.cache?.read ?? 0
    // One request's whole prompt: the largest is how full the agent's context got.
    peak = Math.max(peak, (tokens?.input ?? 0) + (tokens?.cache?.read ?? 0))
    for (const part of row.content) if (part.type === "tool") {
      tools[part.name] = (tools[part.name] ?? 0) + 1
      toolChars[part.name] = (toolChars[part.name] ?? 0) + resultChars((part as { state?: unknown }).state)
    }
  }
  const compacted = rows.filter(row => row.type === "compaction")
  // A compaction the model wrote can lose detail; one a plugin supplied did not ask a model.
  const modelCompactions = compacted.filter(row => compactionSource(row) === "model").length
  return { calls, input, output, cached, compactions: compacted.length, modelCompactions, tools, peak, toolChars }
}

const clipText = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text

/** What the root agent did, in order: tool calls with clipped inputs, compactions and who wrote them, and its text. */
export function trace(rows: readonly SessionMessageInfo[]) {
  return rows.flatMap(row => {
    if (row.type === "compaction") return [["compaction", compactionSource(row), String(((row as { summary?: string }).summary ?? "").length)]]
    if (row.type !== "assistant") return []
    return row.content.flatMap(part => {
      if (part.type === "tool") {
        const state = (part as { state?: { status?: string; input?: unknown; content?: { text?: string }[] } }).state
        const team = part.name === "alg_team"
        return [["tool", part.name, state?.status ?? "", clipText(JSON.stringify(state?.input ?? {}), team ? 2500 : 160),
          // What the team handed back is the point of the measurement; keep it.
          ...(team ? [clipText((state?.content ?? []).map(c => c.text ?? "").join("\n"), 2500)] : [])]]
      }
      return part.type === "text" && part.text.trim() ? [["text", clipText(part.text, 300)]] : []
    })
  })
}

async function teamJournal(directory: string) {
  const runs = join(directory, ".opencode", "runs")
  const teamDirs = (await readdir(runs).catch(() => [] as string[])).filter(name => name.startsWith("v2-team-"))
  const results = []
  for (const dir of teamDirs) {
    for (const file of (await readdir(join(runs, dir))).filter(name => /^run-team-[a-f0-9]{16}\.json$/.test(name))) {
      results.push(JSON.parse(await readFile(join(runs, dir, file), "utf8")))
    }
  }
  const lessons = teamDirs.length ? JSON.parse(await readFile(join(runs, teamDirs[0]!, "lessons.json"), "utf8").catch(() => "{\"entries\":[]}")) : { entries: [] }
  type Task = { id: string; specialist: string; item?: string; task: string; depends_on: string[]; status: string; attempt: number; error?: string
    retried?: number; overflowed?: number; report?: { summary: string; answer?: string; data?: unknown }; checkerReport?: { verdict?: { result: string } }
    tokens: { input: number; output: number; cacheRead?: number }; history: { worker: string; checker?: string }[]
    units?: number; context?: { first: number; peak: number; overflowed?: true }; superseded?: true }
  const tasks: Task[] = results.flatMap(run => run.tasks)
  return {
    runs: results.length,
    fans: results.flatMap(run => Object.entries(run.fans ?? {}).map(([id, fan]) => ({ id, ...(fan as object) }))),
    retried: tasks.reduce((sum, t) => sum + (t.retried ?? 0), 0),
    // Tasks whose worker the host compacted: the slice was larger than a worker context.
    overflowed: tasks.filter(t => t.overflowed).length,
    tasks: tasks.length,
    // Slices whose units the plugin cut again into others after they overflowed.
    superseded: tasks.filter(t => t.superseded).length,
    statuses: tasks.reduce<Record<string, number>>((all, t) => ({ ...all, [t.status]: (all[t.status] ?? 0) + 1 }), {}),
    sessions: tasks.reduce((sum, t) => sum + t.history.reduce((n, h) => n + 1 + (h.checker ? 1 : 0), 0), 0),
    input: tasks.reduce((sum, t) => sum + t.tokens.input, 0),
    output: tasks.reduce((sum, t) => sum + t.tokens.output, 0),
    cached: tasks.reduce((sum, t) => sum + (t.tokens.cacheRead ?? 0), 0),
    lessons: lessons.entries.length,
    detail: tasks.map(t => ({ id: t.id, specialist: t.specialist, item: t.item, depends_on: t.depends_on, task: clipText(t.task, 300),
      status: t.status, attempts: t.attempt, retried: t.retried, overflowed: t.overflowed, answer: t.report?.answer ? clipText(t.report.answer, 300) : undefined,
      data: t.report?.data, check: t.checkerReport?.verdict?.result,
      summary: t.report ? clipText(t.report.summary, 200) : undefined, error: t.error, tokens: t.tokens,
      units: t.units, context: t.context, superseded: t.superseded })),
  }
}

export type Assignment = { id: string; size: number; arm: Arm }
/** Rehearsal workers' notes: with 24 or more workers they exceed the root agent's whole context. */
const WORKER_NOTES_CHARS = 6000
/** The rehearsal's root requests stay under this many characters whether 2 or 50 workers ran. */
const ROOT_REQUEST_MAX_CHARS = 12_000

export async function runAssignment(options: {
  assignment: Assignment; fixture: ScaleCase; binary: string; bundle: string; root: string
  model?: string; authImport?: ReturnType<typeof parseNativeAuthImport>; deadlineMs: number
  /** alg-learn: the directory that carries the team's memory from one run to the next. */
  memory?: string
}) {
  const { assignment, fixture } = options
  const native = !!options.model
  const model = native ? nativeModel(options.model!) : scriptedScaleModel
  const started = Date.now()
  let stage = "SETUP"
  let problem: string | null = null
  let answer = ""
  let rootRows: SessionMessageInfo[] = []
  let team: Awaited<ReturnType<typeof teamJournal>> | null = null
  let rootRequests: { turn: number; chars: number; kinds: string[]; question: boolean; totals: boolean }[] | undefined
  let memory: { before: Awaited<ReturnType<typeof memorySummary>> | null; after: Awaited<ReturnType<typeof memorySummary>> | null } | undefined
  let storeDir: string | undefined
  if (remembers(assignment.arm) !== !!options.memory) throw new Error("Only alg-learn and alg-notes take a memory directory, and they need one")
  const records = startRecords(fixture.records)
  // The rehearsal slices by list position; the size keeps the largest case within one run's workers.
  const sliceSize = Math.max(10, Math.ceil(fixture.records.length / 48))
  // Workers write notes about as long as a live worker's, so that what the host hands back to the root agent is realistic.
  const script = native ? undefined : startScaleScript({ answer: formatAnswer(fixture), question: fixture.question, paths: records.paths, sliceSize,
    workerNotesChars: WORKER_NOTES_CHARS })
  await mkdir(options.root, { recursive: true, mode: 0o700 })
  const root = await realpath(options.root)
  const home = join(root, "host")
  let host: Awaited<ReturnType<typeof startHost>> | undefined
  let sessionID: string | undefined
  try {
    const project = await fixtureProject(root, "project")
    if (teamArm(assignment.arm)) {
      // The plugin keeps a team's store under the project's run directory, named for the project.
      storeDir = join(project.directory, ".opencode", "runs", teamStoreName(project.id))
      if (options.memory) {
        stage = "MEMORY_IMPORT_FAILED"
        await copyMemory(options.memory, storeDir)
      }
      memory = { before: await memorySummary(storeDir), after: null }
    }
    await mkdir(home, { mode: 0o700 })
    const env = await isolate(home)
    const git = Bun.which("git")
    if (git) env.PATH = [dirname(git), env.PATH].join(delimiter)
    if (native) {
      stage = "NATIVE_CREDENTIAL_SETUP_FAILED"
      await importNativeCredential(options.binary, env, options.authImport!)
    }
    const owner = assignment.arm === "build" ? "build" : "orchestrator"
    const agents: Record<string, unknown> = { [owner]: { mode: "primary",
      permissions: [...recordPermissions, ...(teamArm(assignment.arm) ? [allow("tool.use", "alg_team"), allow("alg_team")] : [])] } }
    if (teamArm(assignment.arm)) {
      for (const s of scaleTeam.specialists) agents[s.agent] = { mode: "subagent", permissions: recordPermissions }
    }
    const configPath = join(root, "opencode.json")
    const password = randomBytes(24).toString("hex")
    stage = "HOST_CONFIG_FAILED"
    await writeFile(configPath, JSON.stringify({
      model: model.providerID + "/" + model.id, default_agent: owner, update: "disable", share: "disabled",
      snapshots: false, warming: false, compaction: { auto: true, background: false, buffer: "20%", keep: { tokens: 0 } },
      providers: native ? nativeProviderConfig(CONTEXT_TOKENS, model.id, "research-long-v1") : {
        [model.providerID]: { package: "@opencode/ai/providers/openai-compatible", name: "Scale rehearsal",
          settings: { baseURL: script!.url, compaction: { type: "summary" } },
          models: { [model.id]: { type: "chat", limit: { context: CONTEXT_TOKENS, output: 2048 }, capabilities: { tools: true } } } },
      },
      plugins: teamArm(assignment.arm) ? [{ package: pathToFileURL(options.bundle).href,
        options: { enabled: false, ownerAgent: "orchestrator", team: teamFor(assignment.arm) } }] : [],
      permissions: [deny],
      mcp: { servers: { [RECORDS_SERVER]: { type: "remote", url: records.url, oauth: false, codemode: false, protocol: "legacy" } } },
      agents,
    }), { flag: "wx", mode: 0o600 })
    stage = "HOST_START_FAILED"
    const active = host = await startHost(options.binary, project.directory, {
      env: { ...env, OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
        OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password },
      headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") },
    })
    const location = { directory: project.directory }
    stage = "HOST_NOT_READY"
    await waitFor(async () => {
      if (active.process.exited()) throw new Error("HOST_EXITED")
      const plugins = (await active.client.plugin.list({ location }, requestOptions())).data
      const preview = plugins.find(item => item.id === pluginId)
      if (preview?.state.status === "failed") throw new Error("PLUGIN_FAILED")
      if (teamArm(assignment.arm) && preview?.state.status !== "active") return
      const remotes = (await active.client.mcp.list({ location }, requestOptions())).data
      return remotes.length === 1 && remotes[0]?.status.status === "connected" ? true : undefined
    }, 20_000, stage)
    if (native) {
      stage = "MODEL_OR_ISOLATED_OAUTH_UNAVAILABLE"
      const credentials = await active.client.credential.list(requestOptions())
      if (!credentials.some(row => row.active && row.integrationID === "openai" && row.value.type === "oauth")) throw new Error(stage)
    }
    stage = "SESSION_CREATE_FAILED"
    const session = await active.client.session.create({ location, model, agent: owner, title: "Scale " + assignment.id }, requestOptions())
    sessionID = session.id
    if (session.agent !== owner || session.parentID) throw new Error(stage)
    stage = "TURN"
    const prompt = await active.client.session.prompt({ sessionID: session.id, text: fixture.question, delivery: "queue" }, requestOptions())
    const turn = await waitFor(async () => {
      if (active.process.exited()) throw new Error("HOST_EXITED")
      if (script?.failure()) throw new Error(script.failure()!)
      return finishedTurn(await fullTranscript(active.client, session.id), prompt.id)
    }, options.deadlineMs, "TURN_DEADLINE")
    answer = turn.text
  } catch (error) {
    problem = error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message) ? error.message : stage
  } finally {
    if (host && sessionID && !host.process.exited()) {
      if (problem === "TURN_DEADLINE") await host.client.session.interrupt({ sessionID }, requestOptions()).catch(() => {})
      rootRows = await fullTranscript(host.client, sessionID).catch(() => [])
    }
    if (teamArm(assignment.arm)) team = await teamJournal(join(root, "project")).catch(() => null)
    if (host && !host.process.exited()) await host.process.kill().catch(() => {})
    if (memory && storeDir) {
      memory.after = await memorySummary(storeDir).catch(() => null)
      // What this run measured is kept for the next one, whatever became of its answer.
      if (options.memory) await copyMemory(storeDir, options.memory).catch(() => { problem ??= "MEMORY_EXPORT_FAILED" })
    }
    records.stop()
    rootRequests = script?.requests.filter(r => r.role === "owner" || r.role === "build").map(({ turn, chars, kinds, question, totals }) => ({ turn, chars, kinds, question, totals }))
    script?.stop()
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => { problem ??= "CREDENTIAL_CLEANUP_FAILED" })
  }
  const grade = gradeScale(fixture, answer)
  const root_ = usage(rootRows)
  const evidenceRead = Object.values(recordTools).reduce((sum, name) => sum + (root_.toolChars[name] ?? 0), 0)
  const teamReturned = root_.toolChars.alg_team ?? 0
  return {
    ...assignment, model: model.providerID + "/" + model.id, problem, elapsedMs: Date.now() - started,
    answer: answer.slice(0, 2000), grade, expected: formatAnswer(fixture), naive: fixture.naive,
    root: root_, team, records: records.stats(), trace: trace(rootRows), ...(memory ? { memory } : {}),
    // Rehearsal only: the size of each request the host sent for the root agent.
    ...(rootRequests ? { rootRequests } : {}),
    // How the root agent's own context was used: the evidence is fixture.bytes long.
    context: { limit: CONTEXT_TOKENS, peakTokens: root_.peak, compactions: root_.compactions, modelCompactions: root_.modelCompactions,
      evidenceBytes: fixture.bytes,
      evidenceCharsRead: evidenceRead, teamCharsReturned: teamReturned,
      // Bytes of evidence covered for each character that entered the root context from records or the team.
      leverage: evidenceRead + teamReturned ? Number((fixture.bytes / (evidenceRead + teamReturned)).toFixed(2)) : null },
    // Host token counts: input excludes cache reads, which are reported separately.
    totals: { input: root_.input + (team?.input ?? 0), cached: root_.cached + (team?.cached ?? 0), output: root_.output + (team?.output ?? 0) },
  }
}

function table(rows: Awaited<ReturnType<typeof runAssignment>>[]) {
  const lines = ["| Assignment | Records | Correct | Answer tool | Root calls | Workers | Records read (distinct) | Input tokens | Output tokens | Root peak context | Root compactions | Into root context (chars) | Minutes | Problem |",
    "|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|"]
  for (const r of rows) lines.push("| " + [r.id, r.size, r.grade.passed ? "yes" : "no", r.grade.tool ?? "-", r.root.calls,
    r.team?.sessions ?? 0, r.records.read + " (" + r.records.distinct + ")", r.totals.input, r.totals.output, r.context.peakTokens,
    r.root.compactions, r.context.evidenceCharsRead + r.context.teamCharsReturned,
    (r.elapsedMs / 60000).toFixed(1), r.problem ?? ""].join(" | ") + " |")
  return lines.join("\n")
}

async function main(args: string[]) {
  const { values: v } = parseArgs({ args, options: {
    mode: { type: "string" }, host: { type: "string" }, package: { type: "string" }, study: { type: "string" },
    model: { type: "string" }, sizes: { type: "string" }, arms: { type: "string" }, seed: { type: "string" }, variant: { type: "string" },
    "allow-model-calls": { type: "boolean" }, "auth-stdin": { type: "boolean" }, memory: { type: "string" },
  } })
  assert.ok(v.host && v.package && v.study && (v.mode === "qualify" || v.mode === "live"), "Usage: --mode qualify|live --host BIN --package BUNDLE --study DIR")
  const live = v.mode === "live"
  assert.ok(live ? v["allow-model-calls"] && v["auth-stdin"] && v.model : !v["allow-model-calls"] && !v["auth-stdin"])
  const authImport = live ? parseNativeAuthImport(await Bun.stdin.text()) : undefined
  const sizes = (v.sizes ?? "6,48,240").split(",").map(Number)
  const arms = (v.arms ?? ARMS.join(",")).split(",") as Arm[]
  assert.ok(arms.every(arm => ARMS.includes(arm)) && sizes.every(n => Number.isSafeInteger(n) && n >= 2 && n <= MAX_SCALE_SIZE))
  const seed = Number(v.seed ?? 1)
  assert.ok(Number.isSafeInteger(seed) && seed >= 1, "--seed must be a positive integer")
  // The memory lives outside the study output, so that a sequence of studies can share it.
  assert.ok(arms.some(remembers) === !!v.memory, "--memory is required with alg-learn or alg-notes and refused without them")
  assert.ok(arms.filter(remembers).length <= 1, "alg-learn and alg-notes cannot share one memory directory")
  const variant = (v.variant ?? "final") as ScaleVariant
  assert.ok(VARIANTS.includes(variant), "--variant must be one of " + VARIANTS.join(", "))
  const memoryDir = v.memory ? resolve(v.memory) : undefined
  if (memoryDir) await mkdir(memoryDir, { recursive: true, mode: 0o700 })
  const binary = await realpath(v.host), bundle = await realpath(v.package)
  const destination = join(resolve(v.study), v.mode!)
  await mkdir(destination, { recursive: true, mode: 0o700 })
  if ((await readdir(destination)).length) throw new Error("Study output already exists; use a new --study")
  const scratch = await mkdtemp(join(tmpdir(), "alg-scale-"))
  const results = []
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const plan = { live, model: v.model ?? null, sizes, arms, seed, variant, version, bun: Bun.version,
      memory: memoryDir ? { directory: memoryDir, before: await memorySummary(memoryDir) } : null,
      bundle: await fileDigest(join(bundle, "dist", "index.js")), harness: await fileDigest(import.meta.path),
      cases: sizes.map(size => { const c = scaleCase(size, seed, variant); return { id: c.id, bytes: c.bytes, answer: formatAnswer(c), naive: c.naive } }) }
    await writeFile(join(destination, "plan.json"), JSON.stringify(plan, null, 2), { flag: "wx" })
    console.log(JSON.stringify(plan.cases))
    for (const size of sizes) {
      const fixture = scaleCase(size, seed, variant)
      for (const arm of arms) {
        const assignment = { id: fixture.id + "-" + arm, size, arm }
        const result = await runAssignment({ assignment, fixture, binary, bundle, root: join(scratch, assignment.id),
          ...(live ? { model: v.model!, authImport } : {}), ...(remembers(arm) ? { memory: memoryDir! } : {}),
          deadlineMs: live ? 40 * 60_000 : 120_000 })
        results.push(result)
        await writeFile(join(destination, assignment.id + ".json"), JSON.stringify(result, null, 2), { flag: "wx" })
        console.log(JSON.stringify([assignment.id, result.problem, result.grade.passed, result.grade.tool, result.root.calls,
          result.team?.sessions ?? 0, result.totals.input, Math.round(result.elapsedMs / 1000) + "s"]))
        if (!live) assert.ok(!result.problem && result.grade.passed, "Qualification failed for " + assignment.id + ": " + JSON.stringify(result))
        if (!live && teamArm(arm)) {
          // The rehearsal must take the fan-out path: every slice done, the host's sum equal to the
          // record count, and the root agent given the totals without reading any record itself.
          const counted = (result.team?.detail ?? []).reduce((sum, t) => sum + ((t.data as { records?: number } | undefined)?.records ?? 0), 0)
          const returned = result.trace.find(row => row[1] === "alg_team")?.[4] ?? ""
          assert.ok(result.team?.fans.length === 1 && result.team.statuses.done === result.team.tasks && counted === size &&
            // A sized slice also reports units_read, which the plugin checked against its assignment.
            returned.includes("\"totals\":{\"records\":" + size + (arm === "alg-team" ? "}" : ",\"units_read\":" + size + "}")) &&
            (arm === "alg-team" || returned.includes("\"units_checked\":" + size)) && result.context.evidenceCharsRead === 0 &&
            result.context.teamCharsReturned > 0 && result.context.teamCharsReturned < 2000,
          "Fan-out rehearsal failed for " + assignment.id + ": " + JSON.stringify({ team: result.team, context: result.context, returned }))
          // The host hands each worker's last message to the root session. None of it may reach the model, however many
          // workers ran, and the request that produces the answer must still hold the question and the totals.
          const sent = result.rootRequests ?? []
          const last = sent.at(-1)
          assert.ok(sent.length >= 2 && Math.max(...sent.map(r => r.chars)) < ROOT_REQUEST_MAX_CHARS && last?.question && last.totals,
            "Worker output reached the root agent for " + assignment.id + ": " + JSON.stringify(sent.map(r => ({ ...r, kinds: r.kinds.length }))))
          // The scripted provider cannot write a summary, so any compaction here must be the plugin's own record.
          assert.equal(result.root.modelCompactions, 0, "The host asked a model to summarize the root agent for " + assignment.id)
          // A sized team probes when it knows nothing and sizes from its fact once it does; only alg-learn remembers.
          const sizing = (result.team?.fans[0] as { sizing?: { basis?: string } } | undefined)?.sizing
          if (arm === "alg-team") assert.equal(sizing, undefined, "alg-team sized a fan-out for " + assignment.id)
          else {
            // Scripted workers read one record whatever their slice, so a remembered cost per unit can be zero, which sizes nothing.
            const remembered = remembers(arm) && !!result.memory?.before?.facts.some(f => f.specialist === "counter" && f.per_unit > 0)
            assert.equal(sizing?.basis, remembered ? "fact" : "probe", "Sizing basis for " + assignment.id + ": " + JSON.stringify(sizing))
            // Scripted workers read one record whatever their slice, so the measured cost per unit can settle at zero.
            assert.ok(result.memory?.after?.facts.some(f => f.specialist === "counter" && f.observations > 0),
              "No slice fact was measured for " + assignment.id + ": " + JSON.stringify(result.memory))
          }
        }
      }
    }
    await writeFile(join(destination, "report.json"), JSON.stringify({ plan, results }, null, 2), { flag: "wx" })
    await writeFile(join(destination, "report.md"), table(results) + "\n", { flag: "wx" })
    console.log(table(results))
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }) }
}

if (import.meta.main) await main(process.argv.slice(2))
