import { createHash, randomBytes } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Plugin } from "@opencode/plugin"
import type { Registration } from "@opencode/plugin/promise/registration"
import type { SessionHttpRequest, SessionHttpResponse } from "@opencode/plugin/promise/session"
import type { RequestObservation } from "./compaction.ts"
import { limitsFor, nativeModel, type NativeProfile } from "./native-provider.ts"
import type { Message } from "./transport.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { calculatedFieldCount, investigationSchema, screenDelivery, wireDigest } from "./input-usage.ts"
import { parseEvidenceObject } from "../src/child-audit.ts"
import { sha256Json } from "../../../src/persistence.ts"

export const nativeObserverID = "paired-benchmark-native-observer"
const decisionHeader = "ALG independent decision check v1"
const calculationHeader = "ALG independent calculation v1"
const lessonHeader = "ALG independent post-answer proposal v1"
export const maxDecisionChecks = 2
export const maxCalculations = 2

function singleText(content: unknown) {
  if (typeof content === "string") return content
  if (Array.isArray(content) && content.length === 1) return wireTextParts(content)[0]
}

function isSystem(message: Message, native: boolean) {
  return message.role === "system" || (native &&
    (message.role === "developer" || message.wireSource === "responses.instructions"))
}

function hasHeader(messages: Message[], native: boolean, header: string) {
  return messages.some(message => isSystem(message, native) && wireTextParts(message.content).some(text =>
    text.split(/\r?\n/, 1)[0] === header))
}

export const hasDecisionCheckHeader = (messages: Message[], native: boolean) => hasHeader(messages, native, decisionHeader)
export const hasCalculationHeader = (messages: Message[], native: boolean) => hasHeader(messages, native, calculationHeader)

export function decisionCheckPacket(messages: Message[], native: boolean, header = decisionHeader) {
  const [system, user] = messages
  if (messages.length !== 2 || !system || !user || !isSystem(system, native) || user.role !== "user" ||
      messages.some(message => message.tool_calls !== undefined || message.tool_call_id !== undefined)) return
  const instructions = singleText(system.content)
  if (!instructions || !hasHeader([system], native, header) || !instructions.slice(header.length).trim()) return
  return singleText(user.content) || undefined
}

function evidencePacket(text: string | undefined) {
  try { return text ? parseEvidenceObject(text) : undefined } catch { return undefined }
}

export function calculationInputHash(messages: Message[], native: boolean) {
  const packet = evidencePacket(decisionCheckPacket(messages, native, calculationHeader))
  if (packet && Object.keys(packet).length === 2 && typeof packet.question === "string" && packet.question.trim() &&
    Array.isArray(packet.sources) && packet.sources.length > 0 && packet.sources.length <= 8 && packet.sources.every(value => {
      const source = record(value)
      return !!source && Object.keys(source).length === 2 &&
        typeof source.reference === "string" && source.reference.trim() && typeof source.content === "string" && source.content.trim()
    })) return sha256Json(packet)
}

type PreviousRequest = Pick<RequestObservation, "phase" | "role" | "kind" | "status" | "finishedAtMs">

export function followsFinalOwner(previous: PreviousRequest | undefined) {
  return previous?.phase === "final" && completedOwnerRequest(previous)
}

export function followsCalculation(previous: PreviousRequest | undefined, text: string | undefined, inputHash: string | undefined) {
  if (previous?.phase !== "calculation" || !completedOwnerRequest(previous) || !inputHash) return false
  const packet = evidencePacket(text)
  const clauses = record(packet?.question)
  const calculation = record(packet?.calculation)
  if (!packet || !clauses || !calculation || !Array.isArray(packet.sources) ||
      (packet.header != null && typeof packet.header !== "string")) return false
  const pieces = Object.values(clauses)
  if (!pieces.length || !pieces.every(piece => typeof piece === "string")) return false
  const keys = Object.keys(calculation).length
  if (!(calculation.status === "calculated" ? keys === 3 && Array.isArray(calculation.steps) && Array.isArray(calculation.results) :
    keys === 1 && (calculation.status === "none" || calculation.status === "unresolved"))) return false
  const input = { question: (packet.header ?? "") + pieces.join(""), sources: packet.sources }
  return sha256Json(input) === inputHash && sha256Json([input, calculation]) === packet.calculationSha256
}

function completedOwnerRequest(row: PreviousRequest) {
  return row.role === "root" && row.kind === "ordinary" && row.status === 200 && row.finishedAtMs !== null
}

// OpenCode 2 selects the Responses route based on the active OAuth method.
const responseEndpoints = new Set(["https://chatgpt.com/backend-api/codex/responses", "https://api.openai.com/v1/responses"])
const normalize = (text: string) => text.replace(/\s+/g, " ").trim()
export const nativeSummaryHash = (text: string) => createHash("sha256").update(normalize(text)).digest("hex")
const hasText = (text: string, witness: string | undefined) => !!witness?.trim() && normalize(text).includes(normalize(witness))
type Usage = { input: number; output: number; total: number; cachedInput?: number | null; reasoningOutput?: number | null }
type NativeObservation = RequestObservation & {
  sessionID: string
  agent?: string
  dispatchAtMs: number | null
  requestBytes: number
  responseBytes: number | null
  httpStatus: number | null
  media: ReturnType<typeof responseMedia> | null
  usage: Usage | null
  summaryResponseSha256: string | null
}
type Beginning = {
  sessionID: string; kind: "primary" | "compaction" | "generate"; bytes: number
  agent?: string
  messages: Message[]; tools: string[]
  investigationSchema: ReturnType<typeof investigationSchema>
  decisionCheckIsolated?: boolean
  calculationIsolated?: boolean
  lessonIsolated?: boolean
}
type Terminal = { status: number; bytes: number; usage: Usage | null; summary?: string; answerDigest?: string
  httpStatus?: number; media?: ReturnType<typeof responseMedia>; invalidFraming?: boolean; outputBudgetExhausted?: boolean
  streamLimit?: "response-bytes" | "output-delta" }

function responseMedia(headers: Headers) {
  const mime = headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  switch (mime) {
    case undefined: case "": return "missing"
    case "text/event-stream": return "sse"
    case "text/plain": return "text"
    case "application/octet-stream": return "binary"
    case "application/json": return "json"
    case "text/html": return "html"
    default: return "other"
  }
}
type Brief = Pick<SessionHttpRequest, "model" | "kind" | "sessionID">

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function responseUsage(value: unknown, profile?: NativeProfile): Usage | null {
  const row = record(value)
  if (!row || !count(row.input_tokens) || !count(row.output_tokens) || !count(row.total_tokens) ||
      row.total_tokens !== row.input_tokens + row.output_tokens || row.total_tokens === 0) return null
  const usage: Usage = { input: row.input_tokens, output: row.output_tokens, total: row.total_tokens }
  if (profile) {
    const cached = record(row.input_tokens_details)?.cached_tokens
    const reasoning = record(row.output_tokens_details)?.reasoning_tokens
    usage.cachedInput = count(cached) && cached <= usage.input ? cached : null
    usage.reasoningOutput = count(reasoning) && reasoning <= usage.output ? reasoning : null
  }
  return usage
}

export function readNativeCompletion(event: unknown, summary: boolean, profile?: NativeProfile) {
  const row = record(event)
  if (row?.type !== "response.completed" && row?.type !== "response.incomplete" &&
      row?.type !== "response.failed" && row?.type !== "error") return undefined
  const response = record(row.response)
  const usage = responseUsage(response?.usage, profile)
  const output = Array.isArray(response?.output) ? response.output : []
  const text = output.flatMap(value => {
    const item = record(value)
    if (item?.type !== "message" || item.role !== "assistant" || !Array.isArray(item.content)) return []
    return item.content.flatMap(part => {
      const entry = record(part)
      return entry?.type === "output_text" && typeof entry.text === "string" ? [entry.text] : []
    })
  }).join("")
  return { status: row.type === "response.completed" && usage ? 200 : 502, usage,
    ...(profile && row.type === "response.incomplete" && record(response?.incomplete_details)?.reason === "max_output_tokens" &&
      { outputBudgetExhausted: true }),
    ...(!summary && text && (!profile || profile === "research-long-v1") ? { answerDigest: wireDigest(text) } : {}),
    ...(summary && text ? { summary: text } : {}) }
}

export function nativeBody(text: string, id: string, profile?: NativeProfile) {
  const body = record(JSON.parse(text))
  if (!body || body.model !== id || body.stream !== true || !Array.isArray(body.input) ||
      (body.tools !== undefined && !Array.isArray(body.tools)))
    throw new Error("NATIVE_RESPONSES_SHAPE_UNAVAILABLE")
  const tools = (body.tools ?? []).map((value: unknown) => {
    const tool = record(value)
    if (tool?.type !== "function" || typeof tool.name !== "string") throw new Error("NATIVE_HOSTED_TOOL_BLOCKED")
    return tool.name
  })
  const messages: Message[] = body.input.flatMap(value => {
    const row = record(value)
    if (!row) return []
    const tool = row.type === "function_call_output" || row.type === "custom_tool_call_output"
    if (!tool && row.type !== "message" && row.type !== undefined) return []
    const parts = wireTextParts(tool ? row.output : row.content)
    return [{ role: tool ? "tool" : typeof row.role === "string" ? row.role : undefined,
      ...(tool && typeof row.call_id === "string" && { tool_call_id: row.call_id }),
      content: parts.length === 1 ? parts[0] : parts.map(text => ({ type: "text", text })) }]
  })
  if (typeof body.instructions === "string") messages.unshift({ wireSource: "responses.instructions", content: body.instructions })
  // The pinned OAuth hook removes maxTokens for the Codex endpoint. Keep its wire format.
  const bytes = Buffer.byteLength(text)
  if (bytes > limitsFor(profile).requestBytes) throw new Error("NATIVE_REQUEST_BYTES_EXCEEDED")
  const decisionCheck = hasDecisionCheckHeader(messages, true)
  const calculation = hasCalculationHeader(messages, true)
  const lesson = hasHeader(messages, true, lessonHeader)
  const items = body.input
  const isolated = (header: string) => decisionCheckPacket(messages, true, header) !== undefined &&
    body.previous_response_id == null && body.conversation == null && items.every(value => {
      const row = record(value)
      return row && (row.type === undefined || row.type === "message") && singleText(row.content) !== undefined &&
        row.tool_calls === undefined && row.tool_call_id === undefined
    })
  return { bytes, messages, tools, investigationSchema: investigationSchema(body.tools, messages),
    ...(decisionCheck && {decisionCheckIsolated: isolated(decisionHeader)}),
    ...(calculation && {calculationIsolated: isolated(calculationHeader) && body.prompt == null}),
    ...(lesson && {lessonIsolated: isolated(lessonHeader)}),
  }
}

export function startNativeObserver(options: {
  postAnswer?: true
  decisionCompletion?: true
  independentCalculation?: true
  id: string; classify: (messages: Message[], requestId: number) => Pick<RequestObservation, "role" | "phase">
  stale: string; correction: string; skill: () => string | undefined
  profile?: NativeProfile
  deferSummaryHold?: boolean
  allowedTools?: { root: readonly string[]; checker: readonly string[] }
  requiredTools?: { root: readonly string[]; checker: readonly string[] }
  primaryToolScope?: (phase: string | null, tools: readonly string[]) => boolean
  allowedAgents?: { root: string; checker: string }
  onReceipt?: (row: Readonly<NativeObservation>, stage: "admission" | "terminal") => Promise<void>
}) {
  nativeModel("openai/" + options.id)
  const limits = limitsFor(options.profile)
  const requests: NativeObservation[] = []
  const key = randomBytes(24).toString("hex")
  const deadline = performance.now() + limits.armMs
  let pending: NativeObservation | undefined, baselineSummary: string | undefined
  let root: string | undefined, checker: string | undefined, problem: string | null = null
  let priorCalculationInputHash: string | undefined
  let requestBytes = 0, responseBytes = 0, outputTokens = 0, outstanding = 0
  const readyPids = new Set<number>()
  let armed = !options.deferSummaryHold
  let released = false
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const releaseSummary = () => { released = true; release() }
  const fail = (why: string) => { problem ??= why; releaseSummary(); return new Response(null, { status: 409 }) }
  const timer = setTimeout(() => { fail("NATIVE_ARM_DEADLINE") }, limits.armMs)
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 120, development: false,
    maxRequestBodySize: 2 * limits.requestBytes + limits.responseBytes,
    async fetch(request) {
      if (request.method !== "POST" || request.headers.get("authorization") !== "Bearer " + key)
        return new Response(null, { status: 404 })
      if (performance.now() >= deadline) return fail("NATIVE_ARM_DEADLINE")
      switch (new URL(request.url).pathname) {
        case "/ready": {
          const pid = await request.json()
          if (!count(pid) || pid === 0) return fail("NATIVE_OBSERVER_PID_INVALID")
          readyPids.add(pid)
          return new Response(null, { status: 204 })
        }
        case "/fail": {
          const why = await request.json()
          return fail(typeof why === "string" && /^NATIVE_[A-Z0-9_]+$/.test(why) ? why : "NATIVE_OBSERVER_FAILED")
        }
        case "/begin": {
          const input = await request.json() as Beginning
          if (problem) return fail(problem)
          const role = input.sessionID === root ? "root" : input.sessionID === checker ? "checker" : "other"
          if (role === "other") return fail("NATIVE_UNBOUND_SESSION")
          const { phase } = options.classify(input.messages, requests.length + 1)
          const generate = input.kind === "generate"
          const decisionHeaderPresent = hasDecisionCheckHeader(input.messages, true)
          const decisionCheck = decisionHeaderPresent || phase === "decision-check"
          const calculation = hasCalculationHeader(input.messages, true) || phase === "calculation"
          let inputHash: string | undefined
          if (calculation) {
            if (!options.decisionCompletion || !options.independentCalculation) return fail("NATIVE_CALCULATION_DISABLED")
            if (!generate || options.profile !== "learned-transfer-v1" || role !== "root" || phase !== "calculation" ||
                decisionCheck || input.tools.length || input.calculationIsolated !== true ||
                !(inputHash = calculationInputHash(input.messages, true))) return fail("NATIVE_CALCULATION_ISOLATION")
            if (outstanding) return fail("NATIVE_CALCULATION_OVERLAP")
            if (requests.filter(row => row.phase === "calculation").length >= maxCalculations)
              return fail("NATIVE_CALCULATION_LIMIT")
            if (!followsFinalOwner(requests.at(-1))) return fail("NATIVE_CALCULATION_ORDER")
          }
          if (decisionCheck) {
            // Refusal precedes admission. Keep only the first failed condition,
            // never request content, tool names, model output or session IDs.
            if (!generate) return fail("NATIVE_DECISION_CHECK_KIND")
            if (!options.decisionCompletion) return fail("NATIVE_DECISION_CHECK_DISABLED")
            if (options.profile !== "learned-transfer-v1") return fail("NATIVE_DECISION_CHECK_PROFILE")
            if (role !== "root") return fail("NATIVE_DECISION_CHECK_OWNER")
            if (phase !== "decision-check") return fail("NATIVE_DECISION_CHECK_PHASE")
            if (!decisionHeaderPresent) return fail("NATIVE_DECISION_CHECK_HEADER")
            if (input.tools.length) return fail("NATIVE_DECISION_CHECK_TOOLS")
            if (input.decisionCheckIsolated !== true) return fail("NATIVE_DECISION_CHECK_ISOLATION")
            if (outstanding) return fail("NATIVE_DECISION_CHECK_OVERLAP")
            if (!requests.some(row => row.role === "root" && row.kind === "ordinary" && row.status === 200 &&
                row.phase !== "post-answer" && row.phase !== "decision-check"))
              return fail("NATIVE_DECISION_CHECK_NO_OWNER_TURN")
            if (requests.filter(row => row.phase === "decision-check").length >= maxDecisionChecks)
              return fail("NATIVE_DECISION_CHECK_LIMIT")
            if (options.independentCalculation &&
                !followsCalculation(requests.at(-1), decisionCheckPacket(input.messages, true), priorCalculationInputHash))
              return fail("NATIVE_DECISION_CHECK_CALCULATION")
          }
          if (requests.some(row => row.phase === "calculation" && row.finishedAtMs === null))
            return fail("NATIVE_CALCULATION_IN_PROGRESS")
          if (requests.some(row => row.phase === "decision-check" && row.finishedAtMs === null))
            return fail("NATIVE_DECISION_CHECK_IN_PROGRESS")
          if (options.decisionCompletion && options.postAnswer &&
              (phase === "post-answer" || hasHeader(input.messages, true, lessonHeader)) &&
              (!generate || input.lessonIsolated !== true || !hasHeader(input.messages, true, lessonHeader) ||
                requests.at(-1)?.phase !== "final" || requests.at(-1)?.status !== 200 ||
                !requests.some(row => row.phase === "decision-check" && row.status === 200)))
            return fail("NATIVE_LESSON_UNVERIFIED")
          if (generate && !decisionCheck && !calculation && (!options.postAnswer || options.profile !== "learned-transfer-v1" || role !== "root" ||
              !requests.length || outstanding || input.tools.length ||
              input.messages.some(m => m.role === "assistant" || m.role === "tool") ||
              input.messages.filter(m => m.role === "user").length !== 1 ||
              phase !== "post-answer"))
            return fail("NATIVE_AUXILIARY_GENERATION_BLOCKED")
          if (options.postAnswer && requests.some(r => r.phase === "post-answer")) return fail("NATIVE_PROPOSAL_ALREADY_ISSUED")
          if (options.allowedAgents && !(options.profile === "learned-transfer-v1" && input.kind === "compaction") &&
              input.agent !== options.allowedAgents[role])
            return fail("NATIVE_AGENT_IDENTITY_MISMATCH")
          if (options.profile === "discovery-v1" && input.kind !== "primary") return fail("NATIVE_DISCOVERY_NONPRIMARY_BLOCKED")
          if ((options.profile === "handoff-v1" || options.profile === "learned-transfer-v1") &&
              input.kind !== "primary" && input.kind !== "compaction" && !generate)
            return fail("NATIVE_HANDOFF_GENERATION_KIND_BLOCKED")
          if (input.kind === "compaction" && role !== "root" && options.profile !== "research-long-v1")
            return fail("NATIVE_AUXILIARY_COMPACTION_BLOCKED")
          const allowedTools = options.allowedTools?.[role]
          const requireTools = options.profile !== "learned-transfer-v1" || input.kind === "primary"
          const scoped = options.decisionCompletion && options.profile === "learned-transfer-v1" &&
            role === "root" && input.kind === "primary" && options.primaryToolScope
          if ((allowedTools && input.tools.some(tool => !allowedTools.includes(tool))) ||
              (scoped ? !scoped(phase, input.tools) : requireTools && options.requiredTools?.[role].some(tool => !input.tools.includes(tool))))
            return fail("NATIVE_TOOL_SCOPE_UNEXPECTED")
          if (requests.length >= limits.calls) return fail("NATIVE_PROVIDER_CALL_BUDGET")
          if (outputTokens + (outstanding + 1) * limits.outputTokens > limits.armOutputTokens)
            return fail("NATIVE_OUTPUT_RESERVATION_EXCEEDED")
          if (responseBytes + (outstanding + 1) * limits.responseBytes > limits.armResponseBytes)
            return fail("NATIVE_RESPONSE_RESERVATION_EXCEEDED")
          if (!count(input.bytes) || input.bytes > limits.requestBytes || requestBytes + input.bytes > limits.armRequestBytes)
            return fail("NATIVE_REQUEST_BYTES_EXCEEDED")
          requestBytes += input.bytes
          outstanding++
          const contents = input.messages.map(message => wireTextParts(message.content).join("\n"))
          const text = contents.join("\n")
          const kind = input.kind === "compaction" ? "summary" : "ordinary"
          const startedAtMs = performance.now()
          const row: NativeObservation = {
            id: requests.length + 1, kind, role, phase,
            sessionID: input.sessionID, startedAtMs, startedAtEpochMs: Date.now(), dispatchAtMs: null, finishedAtMs: null,
            ...(options.profile && { agent: input.agent }),
            requestBytes: input.bytes, responseBytes: null, httpStatus: null, media: null, usage: null, summaryResponseSha256: null,
            stale: text.includes(options.stale), correction: text.includes(options.correction),
            oldSummary: contents.some(value => hasText(value, baselineSummary)),
            skill: contents.some(value => hasText(value, options.skill())), tools: input.tools, status: null,
            investigationSchema: input.investigationSchema,
            calculatedFieldCount: calculatedFieldCount(input.messages),
            ...screenDelivery(input.messages),
          }
          requests.push(row)
          if (calculation) priorCalculationInputHash = inputHash
          if (armed && role === "root" && kind === "summary" && row.stale && !row.correction && !pending && !released) {
            pending = row
            await gate
          }
          if (problem || request.signal.aborted) return fail(problem ?? "NATIVE_REQUEST_CANCELLED")
          row.dispatchAtMs = performance.now()
          try { await options.onReceipt?.(row, "admission") }
          catch { return fail("NATIVE_ADMISSION_RECEIPT_FAILED") }
          if (options.profile && (problem || request.signal.aborted)) return fail(problem ?? "NATIVE_REQUEST_CANCELLED")
          return Response.json(row.id)
        }
        case "/finish": {
          const { id, terminal } = await request.json() as { id: number; terminal: Terminal }
          const row = requests[id - 1]
          if (!row || row.dispatchAtMs === null || row.finishedAtMs !== null) return fail("NATIVE_REQUEST_CORRELATION")
          row.status = terminal.status
          row.finishedAtMs = performance.now()
          row.responseBytes = terminal.bytes
          row.httpStatus = terminal.httpStatus ?? null
          row.media = terminal.media ?? null
          row.usage = terminal.usage
          if (terminal.answerDigest) row.answerDigest = terminal.answerDigest
          responseBytes += terminal.bytes
          outstanding--
          outputTokens += terminal.usage?.output ?? 0
          try { await options.onReceipt?.(row, "terminal") }
          catch { return fail("NATIVE_TERMINAL_RECEIPT_FAILED") }
          if (terminal.summary) {
            row.summaryResponseSha256 = nativeSummaryHash(terminal.summary)
            if (row === pending && row.status === 200) baselineSummary = terminal.summary
          }
          if (responseBytes > limits.armResponseBytes) return fail("NATIVE_RESPONSE_BYTES_EXCEEDED")
          if (outputTokens > limits.armOutputTokens) return fail("NATIVE_ARM_OUTPUT_LIMIT_EXCEEDED")
          if (row.usage && row.usage.output > limits.outputTokens) return fail("NATIVE_PROVIDER_OUTPUT_LIMIT_VIOLATED")
          if (terminal.invalidFraming) return fail("NATIVE_RESPONSES_STREAM_REQUIRED")
          if (terminal.outputBudgetExhausted) return fail("NATIVE_PROVIDER_OUTPUT_EXHAUSTED")
          if (terminal.streamLimit === "response-bytes") return fail("NATIVE_RESPONSE_BYTES_EXCEEDED")
          if (terminal.streamLimit === "output-delta") return fail("NATIVE_OUTPUT_DELTA_BYTES_EXCEEDED")
          if (row.status !== 200) return fail("NATIVE_RESPONSE_" + row.status)
          return new Response(null, { status: 204 })
        }
        default: return new Response(null, { status: 404 })
      }
    },
  })
  const pluginOptions = { endpoint: "http://127.0.0.1:" + server.port, key, id: options.id,
    ...(options.postAnswer && { postAnswer: true }),
    ...(options.decisionCompletion && { decisionCompletion: true }),
    ...(options.profile && { profile: options.profile }) }
  return {
    setupOptions: pluginOptions,
    async stage(directory: string) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const bundle = await Bun.build({ entrypoints: [fileURLToPath(import.meta.url)], naming: "index.js", target: "bun" })
      if (!bundle.success || bundle.outputs.length !== 1) throw new Error("NATIVE_OBSERVER_BUNDLE_UNAVAILABLE")
      await writeFile(join(directory, "index.js"), await bundle.outputs[0]!.text(), { flag: "wx" })
      await writeFile(join(directory, "package.json"), JSON.stringify({
        name: nativeObserverID, type: "module", exports: "./index.js",
      }), { flag: "wx" })
      return { package: pathToFileURL(directory).href, options: pluginOptions }
    },
    requests, held: () => pending, releaseSummary,
    armSummaryHold() { armed = true },
    observeApplied: (_summary: string) => { /* The summary witness comes from the held provider response. */ },
    bindRoot(sessionID: string) { if (root) throw new Error("Native observer root already bound"); root = sessionID },
    bindChecker(sessionID: string) { if (checker || sessionID === root) throw new Error("Invalid native observer checker"); checker = sessionID },
    ready: (pid?: number) => !problem && (pid === undefined ? readyPids.size > 0 : readyPids.has(pid)),
    failure: () => problem,
    usage: () => requests.length && requests.every(row => row.finishedAtMs !== null && row.usage !== null)
      ? requests.reduce((sum, row) => sum + (row.usage?.total ?? 0), 0) : null,
    stop() { clearTimeout(timer); releaseSummary(); server.stop(true) },
  }
}

function wireResponse(response: Response, summary: boolean, signal: AbortSignal,
  finish: (terminal: Terminal) => Promise<unknown>, profile?: NativeProfile) {
  const limits = limitsFor(profile)
  const reader = response.body?.getReader()
  if (!reader) throw new Error("NATIVE_EMPTY_RESPONSE")
  const decoder = new TextDecoder()
  let bytes = 0, outputBytes = 0, text = "", reported = false, framed = false
  const abort = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener("abort", abort, { once: true })
  const note = async (result: Omit<Terminal, "bytes">) => {
    if (reported) return
    reported = true
    await finish({ ...result, bytes })
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted()
        const { value, done } = await reader.read()
        signal.throwIfAborted()
        if (done) {
          if (!reported) await note({ status: 502, usage: null, invalidFraming: !framed })
          signal.removeEventListener("abort", abort)
          controller.close()
          return
        }
        bytes += value.byteLength
        if (bytes > limits.responseBytes) {
          await note({ status: 413, usage: null, ...(profile && { streamLimit: "response-bytes" as const }) })
          throw new Error("NATIVE_RESPONSE_BYTES_EXCEEDED")
        }
        text += decoder.decode(value, { stream: true })
        let end: number
        while ((end = text.indexOf("\n")) !== -1) {
          const line = text.slice(0, end).trimEnd()
          text = text.slice(end + 1)
          if (!line || line.startsWith(":") || /^(event|id|retry):/.test(line)) continue
          if (!line.startsWith("data:")) {
            await note({ status: 502, usage: null, invalidFraming: true })
            throw new Error("NATIVE_RESPONSES_STREAM_REQUIRED")
          }
          framed = true
          if (line.slice(5).trim() === "[DONE]") continue
          const event = record(JSON.parse(line.slice(5)))
          if (typeof event?.delta === "string") outputBytes += Buffer.byteLength(event.delta)
          if (outputBytes > limits.outputDeltaBytes) {
            await note({ status: 413, usage: null, ...(profile && { streamLimit: "output-delta" as const }) })
            throw new Error("NATIVE_OUTPUT_DELTA_BYTES_EXCEEDED")
          }
          const result = readNativeCompletion(event, summary, profile)
          if (result) await note(result)
        }
        controller.enqueue(value)
        if (reported) {
          signal.removeEventListener("abort", abort)
          abort()
          controller.close()
        }
      } catch {
        signal.removeEventListener("abort", abort)
        abort()
        await note({ status: signal.aborted ? 408 : 502, usage: null }).catch(() => undefined)
        controller.error(new Error("NATIVE_RESPONSE_UNAVAILABLE"))
      }
    },
    async cancel() {
      signal.removeEventListener("abort", abort)
      abort()
      await note({ status: 499, usage: null }).catch(() => undefined)
    },
  })
  const headers = new Headers(response.headers)
  headers.set("content-type", "text/event-stream")
  return new Response(stream, { status: response.status, headers })
}

async function setup(ctx: Plugin.Context) {
  const { endpoint: control, key, id, profile } = ctx.options
  if (ctx.app.version !== "2.3.2" || typeof control !== "string" ||
      !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(control) || typeof key !== "string" ||
      !/^[a-f0-9]{48}$/.test(key) || typeof id !== "string" ||
      (profile !== undefined && profile !== "discovery-v1" && profile !== "handoff-v1" && profile !== "learned-transfer-v1" &&
        profile !== "research-long-v1"))
    throw new Error("NATIVE_OBSERVER_OPTIONS_INVALID")
  nativeModel("openai/" + id)

  async function rpc(path: string, value: unknown, signal = AbortSignal.timeout(4000)) {
    const response = await fetch(control + path, {
      method: "POST", body: JSON.stringify(value), redirect: "error", signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
    })
    if (!response.ok) throw new Error("NATIVE_OBSERVER_REFUSED")
    return response
  }

  async function deny(reason: string): Promise<never> {
    await rpc("/fail", reason).catch(() => undefined)
    throw new Error(reason)
  }

  const ids = new WeakMap<Request, { id: number; signal: AbortSignal }>()
  const postAnswer = profile === "learned-transfer-v1" && ctx.options.postAnswer === true
  const decisionCompletion = profile === "learned-transfer-v1" && ctx.options.decisionCompletion === true
  const allowGenerate = postAnswer || decisionCompletion
  const check = (brief: Brief) => brief.model.providerID === "openai" && brief.model.id === id &&
    (brief.kind === "primary" || brief.kind === "compaction" || (allowGenerate && brief.kind === "generate"))

  const registrations: Registration[] = []
  try {
    registrations.push(await ctx.session.hook("title", input => { input.result = "Paired benchmark" }))
    if (!allowGenerate) registrations.push(await ctx.session.hook("generate", () => deny("NATIVE_AUXILIARY_GENERATION_BLOCKED")))
    registrations.push(await ctx.session.hook("retry", input => { input.decision = { retry: false } }))
    registrations.push(await ctx.session.hook("experimental.ws.handshake", () => deny("NATIVE_WEBSOCKET_BLOCKED")))
    registrations.push(await ctx.session.hook("http.request", async input => {
      const { request } = input
      if (!check(input) || !responseEndpoints.has(request.url) || request.method !== "POST" ||
          !request.headers.has("authorization") || request.headers.has("content-encoding"))
        return deny("NATIVE_OAUTH_RESPONSES_REQUIRED")
      let parsed: ReturnType<typeof nativeBody>
      try { parsed = nativeBody(await request.clone().text(), id, profile) }
      catch (error) {
        return deny(profile && error instanceof Error && error.message === "NATIVE_REQUEST_BYTES_EXCEEDED"
          ? error.message : "NATIVE_REQUEST_SHAPE_OR_BUDGET")
      }
      const admissionSignal = AbortSignal.any([request.signal, AbortSignal.timeout(75_000)])
      const admitted = await rpc("/begin", {
        sessionID: input.sessionID, kind: input.kind, ...parsed, ...(profile && { agent: input.agent }),
      } satisfies Omit<Beginning, "kind"> & { kind: string }, admissionSignal)
      const requestID = await admitted.json()
      if (!count(requestID) || requestID === 0) return deny("NATIVE_REQUEST_CORRELATION")
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(limitsFor(profile).requestMs)])
      ids.set(request, { id: requestID, signal })
    }))
    registrations.push(await ctx.session.hook("http.response", async (input: SessionHttpResponse) => {
      const binding = ids.get(input.request)
      if (!binding) return deny("NATIVE_REQUEST_CORRELATION")
      const httpStatus = input.response.status, media = responseMedia(input.response.headers)
      const finish = (terminal: Terminal) => rpc("/finish", { id: binding.id, terminal: { ...terminal, httpStatus, media } })
      if (!input.response.ok) {
        void input.response.body?.cancel().catch(() => undefined)
        await finish({ status: input.response.status, bytes: 0, usage: null })
        return
      }
      if (!input.response.body) {
        await finish({ status: 502, bytes: 0, usage: null, invalidFraming: true })
        return
      }
      const observed = wireResponse(input.response, input.kind === "compaction", binding.signal, finish, profile)
      if (profile === "learned-transfer-v1" && input.kind === "primary") {
        // OpenCode may dispatch a tool as soon as its argument frame arrives.
        // Let the bounded observer validate and commit the terminal usage
        // before exposing any owner bytes, equally for every comparison arm.
        const bytes = await observed.arrayBuffer()
        binding.signal.throwIfAborted()
        input.response = new Response(bytes, {status: observed.status, headers: observed.headers})
      } else input.response = observed
    }))
    await rpc("/ready", process.pid)
    return async () => { for (const registration of registrations.reverse()) await registration.dispose() }
  } catch (error) {
    for (const registration of registrations.reverse()) await registration.dispose()
    throw error
  }
}

export default { id: nativeObserverID, setup } satisfies Plugin.Plugin
