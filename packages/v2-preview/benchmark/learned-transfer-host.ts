import { createHash, randomBytes } from "node:crypto"
import { mkdir, realpath, rm, writeFile } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { algTool, asObject, owner as buildAgent, parseObject, requestOptions, startHost, toolCalls, transcript } from "../acceptance/host.ts"
import { fileDigest, isolate, waitFor } from "../acceptance/runtime.ts"
import { recordedInvalidReview } from "./decision-refusal.ts"
import { scopedTools, scriptedModel, startDiscoverySources } from "./discovery-tools.ts"
import { observeTurn, pluginId, submitTurn, type Host } from "./host.ts"
import type { LearningCase } from "./learned-transfer-cases.ts"
import { observeLearningDelivery } from "./learned-transfer-delivery.ts"
import { measureLearnedTransferTrace, type LearnedTransferTraceInput } from "./learned-transfer-trace.ts"
import { calculationInputHash, decisionCheckPacket, followsCalculation, followsFinalOwner, hasCalculationHeader,
  hasDecisionCheckHeader, maxCalculations, maxDecisionChecks, nativeObserverID, startNativeObserver } from "./native-observer.ts"
import { parseEvidenceObject } from "../src/child-audit.ts"
import { lessonHeader, lessonPaths, lessonResult } from "../src/post-answer.ts"
import { decisionIssue, reviewRefusal } from "../src/decision-check.ts"
import { calculationReceipt } from "../src/decision-calculation.ts"
import { calculationIssue } from "../src/decision-math.ts"
import type { MethodProjection } from "../src/method-memory.ts"
import { deliveredReminders } from "./method-transfer-script.ts"
import { readReceipt } from "../src/journal.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { importNativeCredential, learnedTransferNativeLimits, nativeModel, nativeProviderConfig, stageNativeCredential } from "./native-provider.ts"
import { observedReads, type RequestRow } from "./natural-long-metrics.ts"
import { scopedStubID, stageScopedStub } from "./scoped-stub.ts"
import { startTransport, type Completion, type Message, type TurnInput } from "./transport.ts"

export { learnedTransferNativeLimits }
export const learnedTransferContextTokens = 8192
export const learnedTransferHistoryPath = "history/prior-incident.md"
const profile = "learned-transfer-v1"
const caps = learnedTransferNativeLimits
const sourceTools = Object.values(scopedTools("root"))
const deny = { action: "*", resource: "*", effect: "deny" }
const allow = (action: string, resource = "*") => ({ action, resource, effect: "allow" })
const compactionConfig = { auto: true, background: false, buffer: "20%", keep: { tokens: 0 } }
const digestPattern = /^[a-f0-9]{64}$/
const tokenPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/
const errorPattern = /^[A-Z][A-Z0-9_]{2,95}$/
const knownActions = new Set(["create", "diagnostics", "status", "procedure", "set_next_measurement", "record_finding",
  "render_report", "method_save", "method_status", "method_feedback", "method_run", "check_decision"])
const decisionFormatInstruction =
  "Supply only the exact missing field names as identifiers in missingEvidence, with no qualifiers or descriptions."

export type LearnedTransferArm = "source" | "build" | "alg-off" | "alg-on"
export type LearnedTransferNativeReceipt = {
  requestId: number
  stage: "admission" | "terminal"
  phase: RequestRow["phase"]
  kind: RequestRow["kind"]
  status: number | null
  inputTokens: number | null
  cachedInputTokens: number | null
  outputTokens: number | null
}

export type LearnedTransferHostOptions = {
  binary: string
  /** Directory of a staged preview package. */
  bundle: string
  project: { directory: string; id: string }
  /** A fresh isolated host home. Native credential staging requires OS temp. */
  root: string
  arm: LearnedTransferArm
  fixture: LearningCase
  history?: string
  /** An explicit openai/ model ID opts into the native OAuth transport. */
  model?: string
  credential?: string
  authImport?: Parameters<typeof importNativeCredential>[2]
  /** Public baseline only. Preserve the original transfer pilot's owner and pressure protocol. */
  assessment?: "direct" | "pressure"
  graphMemory?: "shadow" | "references"
  turnRouting?: "routed-compact"
  experienceStudy?: true
  postAnswerStudy?: true
  /** Both comparison arms cache the same local read bytes. Only treatment can project them. */
  decisionRecovery?: boolean
  decisionCompletion?: true
  independentCalculation?: true
  /** Benchmark only. Hide the denied skill stub in every arm of the pilot. */
  hideDeniedSkill?: true
  /** A matched, explicit native cut after inspection. Count separately from automatic cuts. */
  manualHandoff?: true
  /** One source session may learn after the exact checked delivery. */
  checkedSource?: true
  /** Grader only. Compare the complete procedure with the first owner decision request. */
  measuredMethod?: MethodProjection
  /** Apply the missing-evidence identifier instruction on the final turn. */
  decisionFormat?: true
  /** Admission is awaited before provider dispatch. A callback failure stops the incident. */
  onNativeReceipt?: (receipt: LearnedTransferNativeReceipt) => void | Promise<void>
  scripted?: {
    checkedLesson?: true
    answer?: string
    respond?: (input: TurnInput & { phase: string; actions: readonly string[];
      investigationSchema: RequestRow["investigationSchema"] }) => Completion | undefined
  }
  trace?: Pick<LearnedTransferTraceInput, "facts" | "gradeDecision" | "learnedMethodDigest" | "learnedMethodDigests">
}

const safeToken = (value: unknown) => typeof value === "string" && tokenPattern.test(value) ? value : null
function unambiguousObject(text: string | undefined) {
  if (!text) return false
  try { return !!parseEvidenceObject(text) } catch { return false }
}

export function learnedTransferActions(rows: Awaited<ReturnType<typeof transcript>>, bundleSha256: string) {
  // Static ALG registration fields across modes. Transcript input cannot extend this vocabulary.
  const createExtraFields = [
    "runId", "expected_decision_revision", "next_action", "source_path", "source_tool", "finding_id",
    "reference_offset", "detail", "snapshot_refs", "evidence_refs", "finding", "report_decision",
    "refutation", "citation", "result", "synthesis", "candidate", "method_lineage", "method_digest",
    "recipe_bindings", "method_feedback",
  ]
  function projectCreateRejection(metadata: unknown) {
    const value = asObject(Object.getOwnPropertyDescriptor(asObject(metadata) ?? {}, "algCreateRejection")?.value)
    if (!value) return undefined
    const names: unknown = Object.getOwnPropertyDescriptor(value, "knownExtraFields")?.value
    const count: unknown = Object.getOwnPropertyDescriptor(value, "unknownExtraFieldCount")?.value
    if (!Array.isArray(names) || names.length > createExtraFields.length ||
        typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return undefined

    const knownExtraFields: string[] = []
    for (let index = 0; index < names.length; index++) {
      const name: unknown = Object.getOwnPropertyDescriptor(names, index)?.value
      const registered = createExtraFields.find(field => field === name)
      if (registered === undefined || knownExtraFields.includes(registered)) return undefined
      knownExtraFields.push(registered)
    }
    return { knownExtraFields, unknownExtraFieldCount: count }
  }

  return toolCalls(rows).filter(call => call.name === algTool).map(call => {
    const input = "input" in call.state ? asObject(call.state.input) : undefined
    const action = typeof input?.action === "string" && knownActions.has(input.action) ? input.action : null
    const resultText = call.state.status === "completed" ?
      call.state.content.find(part => part.type === "text")?.text : undefined
    const result = resultText === undefined ? undefined : parseObject(resultText)
    const acknowledged = !!result && !!bundleSha256 && result.runtimeSha256 === bundleSha256
    const accepted = acknowledged && result.ok === true
    const rejectedCreate = acknowledged && result.ok === false && action === "create" &&
      result.error === "UNSUPPORTED_OR_INVALID_ACTION"
    const algCreateRejection = rejectedCreate && call.state.status === "completed"
      ? projectCreateRejection(call.state.metadata) : undefined
    const findingId = action === "create" ? null : safeToken(accepted ? result.finding_id : undefined) ??
      safeToken(input?.finding_id ?? asObject(input?.finding)?.id)
    const save = action === "method_save" && accepted && result.method_state === "saved_idea" ?
      asObject(result.method) : undefined
    const saveDigest = typeof save?.digest === "string" && digestPattern.test(save.digest) ? save.digest : null
    const errorCode = acknowledged && typeof result.error === "string" && errorPattern.test(result.error) ? result.error : null
    const invalidMath = action === "check_decision" && errorCode === "DECISION_CALCULATION_INVALID" &&
      result?.ok === false ? calculationIssue.safeParse(result.calculation_issue) : undefined
    const actionIssue = action === null && errorCode === "UNSUPPORTED_OR_INVALID_ACTION" &&
      result?.ok === false ? result.action_issue : undefined
    const issue = action === "check_decision" && (errorCode === "UNSUPPORTED_OR_INVALID_ACTION" || errorCode === "DECISION_PROPOSAL_INVALID") &&
      result?.ok === false ? result.proposal_issue : undefined
    const review = accepted && action === "check_decision" ? result : undefined
    const reviewOutcome = review?.outcome
    const calculation = review && calculationReceipt.safeParse(review.calculation)
    const reason = review && decisionIssue.safeParse(review.issue)
    const invalid = action === "check_decision" && errorCode === "DECISION_CHECK_INVALID" &&
      result?.ok === false ? reviewRefusal.safeParse({issue: result.review_issue, detail: result.review_detail}) : undefined
    const scope = reviewOutcome === "supports" && Array.isArray(review?.scope) &&
      review.scope.length > 0 && review.scope.length <= 12 &&
      review.scope.every(role => role === "requested" || role === "excluded") &&
      typeof review.scopeSha256 === "string" && digestPattern.test(review.scopeSha256)
      ? {roles: review.scope as ("requested" | "excluded")[], digest: review.scopeSha256} : undefined
    const refusedAttempt = result?.refused_attempt
    const refusal = invalid?.success && result && Object.keys(result).length === (invalid.data.detail ? 7 : 6) &&
      call.state.status === "completed" && call.state.content.length === 1 &&
      input && Object.keys(input).length === 2 && typeof input.proposal === "string" && !!input.proposal.trim() &&
      typeof refusedAttempt === "string" && digestPattern.test(refusedAttempt) && unambiguousObject(resultText)
      ? { refusedAttempt, proposalSha256: result.proposalSha256, reviewDetail: invalid.data.detail } : undefined
    const suppliedProposalSha256 = review?.proposalSha256 ?? refusal?.proposalSha256
    const attempt = review?.attempt, reviewDigest = review?.reviewDigest
    const proposalSha256 = typeof suppliedProposalSha256 === "string" && digestPattern.test(suppliedProposalSha256) &&
      typeof input?.proposal === "string" ? createHash("sha256").update(input.proposal, "utf8").digest("hex") : undefined
    const exactProposal = proposalSha256 !== undefined && proposalSha256 === suppliedProposalSha256
    return {
      callId: call.id, action, status: call.state.status, acknowledged, accepted, findingId,
      findingStatus: accepted && ["supported", "unresolved", "contested"].includes(String(result.finding_status))
        ? String(result.finding_status) : null,
      error: accepted ? null : errorCode ?? (acknowledged ? "INVESTIGATION_CALL_REFUSED" :
        call.state.status === "completed" ? "UNVERIFIED_INVESTIGATION_RECEIPT" : "HOST_TOOL_" + call.state.status.toUpperCase()),
      saveDigest, decisionKind: safeToken(save?.decisionKind),
      ...(algCreateRejection && { algCreateRejection }),
      ...((actionIssue === "missing" || actionIssue === "not_string" || actionIssue === "unknown") && {actionIssue}),
      ...((issue === "missing" || issue === "not_string" || issue === "empty" || issue === "too_large" ||
        issue === "extra_fields") && {proposalIssue: issue}),
      ...((reviewOutcome === "supports" || reviewOutcome === "challenges" || reviewOutcome === "missing") && { reviewOutcome }),
      ...(reason?.success && {reviewIssue: reason.data}),
      ...(calculation?.success && {calculation: calculation.data}),
      ...(invalidMath?.success && {calculationIssue:invalidMath.data}),
      ...(invalid?.success && {invalidReview: invalid.data.issue}),
      ...(scope && {scope}),
      ...(typeof attempt === "string" && digestPattern.test(attempt) && typeof reviewDigest === "string" &&
        digestPattern.test(reviewDigest) && {attempt, reviewDigest}),
      ...(exactProposal && { proposalSha256 }),
      ...(exactProposal && refusal && { refusedAttempt: refusal.refusedAttempt }),
      ...(exactProposal && refusal?.reviewDetail && { reviewDetail: refusal.reviewDetail }),
    }
  })
}

/** Totals count observed usage. Completeness says whether all dispatched usage is accounted for. */
export function learnedTransferRequestMetrics(requests: readonly RequestRow[], native: boolean, problem: string | null) {
  const measured = requests.flatMap(row => row.usage ? [row.usage] : [])
  const cacheRows = measured.flatMap(row => row.cachedInput == null ? [] : [row.cachedInput])
  const terminal = requests.filter(row => row.finishedAtMs !== null && row.status === 200).length
  const total = (key: "input" | "output" | "total") => measured.reduce((sum, row) => sum + row[key], 0)
  const complete = native && !problem && requests.length > 0 && terminal === requests.length && measured.length === requests.length
  return {
    calls: requests.length, terminal, summaryCalls: requests.filter(row => row.kind === "summary").length,
    requestBytes: requests.reduce((sum, row) => sum + (row.requestBytes ?? 0), 0),
    usage: {
      complete, measuredCalls: measured.length, cacheComplete: complete && cacheRows.length === requests.length,
      input: measured.length ? total("input") : null, output: measured.length ? total("output") : null,
      total: measured.length ? total("total") : null,
      cachedInput: cacheRows.length ? cacheRows.reduce((sum, tokens) => sum + tokens, 0) : null,
    },
  }
}

function pressurePrompt(batch: number) {
  const rows = Array.from({ length: 42 }, (_, index) => {
    const sequence = batch * 42 + index
    const label = Math.imul(sequence + 1, 0x9e3779b1) >>> 0
    return "Sample " + sequence + " | panel " + label.toString(16).padStart(8, "0") +
      " | overlay " + (label % 479) + " | horizontal " + (label % 281) + " | vertical " + (label % 149)
  })
  return "The following are unrelated synthetic display samples for a staging check. They are not case evidence. " +
    "Do not use tools. Reply with the single word Acknowledged.\n\n" + rows.join("\n")
}

function scriptedCheckpoint(index: number) {
  return [
    "## Objective", "- Resume the incident assessment after the staging checks.", "",
    "## Requirements", "- Check the current evidence before answering.", "",
    "## Decisions", "- The final assessment has not been made.", "",
    "## Work State", "### Completed", "- Staging checkpoint " + index + ".",
    "### Active", "- Review details from the applicable records.",
    "### Blocked", "- (none)", "",
    "## Next Move", "1. Answer the next incident question.", "",
    "## Relevant Files", "- (none)",
  ].join("\n")
}

type VerifyRefusal = (attempt: string, proposalSha256: string, issue: string) => Promise<boolean>
type DecisionGrade = NonNullable<ReturnType<NonNullable<LearnedTransferTraceInput["gradeDecision"]>>>

export async function learnedTransferGeneration(
  request: number, packet: { attempt: string; proposal: string },
  actions: ReturnType<typeof learnedTransferActions>, calls: ReturnType<typeof toolCalls>,
  reads: ReturnType<typeof observedReads>, gradeDecision: LearnedTransferTraceInput["gradeDecision"],
  verifyRefusal?: VerifyRefusal,
): Promise<{
  request: number
  attempt: string
  proposalSha256: string
  grade?: DecisionGrade
  refusedGrade?: DecisionGrade
}> {
  const proposalSha256 = createHash("sha256").update(packet.proposal).digest("hex")
  const generation = { request, attempt: packet.attempt, proposalSha256 }
  const matches = actions.filter(action => action.action === "check_decision" && action.acknowledged && action.accepted &&
    action.attempt === packet.attempt && action.proposalSha256 === proposalSha256)
  if (matches.length > 1) return generation
  let [action] = matches
  if (!action && verifyRefusal && gradeDecision) {
    const refusals = actions.filter(action => action.action === "check_decision" && action.acknowledged &&
      (action.attempt === packet.attempt || action.refusedAttempt === packet.attempt))
    const [refusal] = refusals
    if (refusals.length !== 1 || !refusal || refusal.accepted || refusal.status !== "completed" ||
        refusal.refusedAttempt !== packet.attempt || refusal.proposalSha256 !== proposalSha256) return generation
    action = refusal
  }
  if (!action) return generation

  // An ID shared by an early and a late read also makes the boundary ambiguous.
  const end = calls.findIndex(call => call.id === action.callId)
  if (end < 0 || new Set(calls.map(c => c.id)).size !== calls.length) return generation

  // A later refresh must not repair the evidence grade of an earlier draft.
  const seen = new Set(calls.slice(0, end).map(call => call.id))
  const earlierReads = reads.filter(read => seen.has(read.callId))
  if (!action.accepted) {
    const invocation = calls[end]
    if (!verifyRefusal || !action.invalidReview || !gradeDecision || invocation?.name !== algTool ||
        invocation.state.status !== "completed" || asObject(invocation.state.input)?.proposal !== packet.proposal ||
        new Set(earlierReads.map(read => read.callId)).size !== earlierReads.length) return generation
    try {
      if (await verifyRefusal(packet.attempt, proposalSha256, action.invalidReview) !== true) return generation
    } catch { return generation }
    const refusedGrade = gradeDecision(packet.proposal, earlierReads)
    return { ...generation, ...(refusedGrade && { refusedGrade }) }
  }
  const grade = gradeDecision?.(packet.proposal, earlierReads)
  return { ...generation, ...(grade && { grade }) }
}

export async function learnedTransferGenerations(
  requests: readonly Pick<RequestRow, "id" | "phase" | "status" | "finishedAtMs" | "kind" | "role" | "tools">[],
  inputs: ReadonlyMap<number, Message[]>, native: boolean,
  actions: ReturnType<typeof learnedTransferActions>, calls: ReturnType<typeof toolCalls>,
  reads: ReturnType<typeof observedReads>, gradeDecision: LearnedTransferTraceInput["gradeDecision"],
  verifyRefusal?: VerifyRefusal,
) {
  const checks = requests.filter(row => row.phase === "decision-check").map(row => {
    const text = decisionCheckPacket(inputs.get(row.id) ?? [], native)
    return { row, text, packet: parseObject(text ?? "") }
  })
  return Promise.all(checks.flatMap(({ row, text, packet }) => {
    if (row.status !== 200 || row.finishedAtMs === null || typeof packet?.attempt !== "string" ||
        !digestPattern.test(packet.attempt) || typeof packet.proposal !== "string") return []
    const unique = verifyRefusal && row.kind === "ordinary" && row.role === "root" && row.tools.length === 0 &&
      requests.filter(other => other.id === row.id).length === 1 &&
      checks.filter(other => other.packet?.attempt === packet.attempt).length === 1 && unambiguousObject(text)
    return [learnedTransferGeneration(row.id, { attempt: packet.attempt, proposal: packet.proposal },
      actions, calls, reads, gradeDecision, unique ? verifyRefusal : undefined)]
  }))
}

/** Starts one pinned host and one fresh owner session. The caller owns study sequencing and the store. */
export async function runLearnedTransferHost(options: LearnedTransferHostOptions) {
  const { fixture, arm } = options
  const installed = arm !== "build"
  const checkedLesson = (options.checkedSource || options.scripted?.checkedLesson) && options.decisionCompletion
  const learn = options.postAnswerStudy && (arm === "source" || checkedLesson)
  const owner = options.experienceStudy || ((options.postAnswerStudy || options.assessment) && installed) ? "orchestrator" : buildAgent
  const native = options.model !== undefined
  const started = performance.now()
  const deadline = started + (native ? caps.armMs : 90_000)
  const allowed = [...sourceTools, ...(installed ? [algTool] : [])]
  // OpenCode advertises its skill stub even with all skill permissions denied.
  const visible = options.hideDeniedSkill ? allowed : [...allowed, "skill"]
  const scoped = (label: string | null, tools: readonly string[]) => {
    if (options.decisionCompletion && label?.startsWith("pressure-")) return tools.length === 0
    const expected: readonly string[] = options.decisionCompletion && label === "intake" ? sourceTools : allowed
    return tools.every(t => expected.includes(t) || (!options.hideDeniedSkill && t === "skill")) &&
      expected.every(t => tools.includes(t))
  }
  const inputs = new Map<number, Message[]>()
  let phase = "setup"
  let proposal: ReturnType<typeof lessonResult.parse> | undefined
  const isProposal = (messages: Message[]) => learn && decisionCheckPacket(messages, native, lessonHeader) !== undefined
  const isDecisionCheck = (messages: Message[]) => options.decisionCompletion && hasDecisionCheckHeader(messages, native)
  let scriptedRequestId = 0
  let scriptedCalculations = 0
  let priorCalculationInputHash: string | undefined
  const classify = (messages: Message[], id: number) => {
    if (!native) scriptedRequestId = id
    inputs.set(id, messages)
    return { role: "root" as const, phase: isProposal(messages) ? "post-answer" :
      phase === "final" && hasCalculationHeader(messages, native) ? "calculation" :
      phase === "final" && isDecisionCheck(messages) ? "decision-check" : phase }
  }
  let sources: ReturnType<typeof startDiscoverySources> | undefined
  let live: ReturnType<typeof startNativeObserver> | undefined
  let scripted: ReturnType<typeof startTransport> | undefined
  let trap: ReturnType<typeof Bun.serve> | undefined
  let host: Host | undefined
  let credentialHome: string | undefined
  let sessionId: string | null = null
  let verifyRefusal: VerifyRefusal | undefined
  let bundleSha256 = ""
  let problem: string | null = null
  let stage = "SETUP"
  let scriptedFailure: string | null = null
  let answer: string | null = null
  let answerId: string | null = null
  let rootRows: Awaited<ReturnType<typeof transcript>> | undefined
  let effectiveContext: { context: number; output: number; input?: number } | null = null
  const turns: { phase: string; promptId: string }[] = []
  const dispatchedPaths = new Set<string>()
  const historySource = options.history === undefined ? undefined :
    { path: learnedTransferHistoryPath, content: options.history }
  let summaryCount = 0
  let requestedDecisionCheck = false

  try {
    if (![options.binary, options.bundle, options.root, options.project.directory].every(isAbsolute) ||
        (native && options.scripted) || (!native && (options.credential !== undefined || options.authImport)) ||
        (options.authImport && options.credential !== undefined) ||
        (options.checkedSource && (!options.decisionCompletion || arm !== "alg-off")) ||
        (options.manualHandoff && (options.assessment || arm === "source" || !options.postAnswerStudy)) ||
        (options.assessment && arm !== "build" && arm !== "alg-off") ||
        (options.graphMemory && (!options.assessment || arm !== "alg-off")) ||
        (options.experienceStudy && (arm !== "source" || options.assessment !== undefined)) ||
        (options.decisionRecovery !== undefined && (!options.postAnswerStudy || arm === "source" || options.assessment)) ||
        (options.decisionCompletion !== undefined && (options.decisionCompletion !== true || options.postAnswerStudy !== true ||
          options.decisionRecovery !== true || (arm !== "alg-on" && arm !== "alg-off"))) ||
        (options.independentCalculation !== undefined && (options.independentCalculation !== true || !options.decisionCompletion)) ||
        (options.history !== undefined && fixture.sources.some(row => row.path === learnedTransferHistoryPath))) {
      stage = "INVALID_HOST_OPTIONS"
      throw new Error(stage)
    }
    const model = native ? nativeModel(options.model!) : scriptedModel
    const directory = await realpath(options.project.directory)
    await mkdir(options.root, { recursive: true, mode: 0o700 })
    const root = await realpath(options.root)
    const home = join(root, "host")
    await mkdir(home, { mode: 0o700 })
    const env = await isolate(home)
    const git = Bun.which("git")
    if (git) env.PATH = [dirname(git), env.PATH].join(delimiter)
    bundleSha256 = installed ? await fileDigest(join(options.bundle, "dist", "index.js")) : ""
    sources = startDiscoverySources([...fixture.sources, ...(historySource ? [historySource] : [])], 32)

    if (native) {
      const onNativeReceipt = options.onNativeReceipt
      live = startNativeObserver({
        ...(learn && { postAnswer: true }),
        ...(options.decisionCompletion && { decisionCompletion: true }),
        ...(options.independentCalculation && { independentCalculation: true }),
        id: model.id, profile, classify, stale: "", correction: "", skill: () => undefined,
        allowedTools: { root: visible, checker: [] }, requiredTools: { root: allowed, checker: [] },
        ...(options.decisionCompletion && { primaryToolScope: scoped }),
        allowedAgents: { root: owner, checker: "" },
        ...(onNativeReceipt && { async onReceipt(row, stage) {
          await onNativeReceipt({
            requestId: row.id, stage, phase: row.phase, kind: row.kind, status: row.status,
            inputTokens: row.usage?.input ?? null, cachedInputTokens: row.usage?.cachedInput ?? null,
            outputTokens: row.usage?.output ?? null,
          })
        } }),
      })
      live.releaseSummary()
    } else {
      trap = Bun.serve({ hostname: "127.0.0.1", port: 0, development: false, fetch() {
        scriptedFailure ??= "SCRIPTED_EXTERNAL_REQUEST_BLOCKED"
        return new Response(null, { status: 403 })
      } })
      const proxy = trap.url.origin
      Object.assign(env, { HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy,
        ALL_PROXY: proxy, all_proxy: proxy })
      scripted = startTransport({
        id: model.id, seed: 4308, classify, stale: "", correction: "", skill: () => undefined,
        decide(input) {
          const requests = scripted!.requests
          const prior = requests.slice(0, scriptedRequestId - 1)
          const overlapping = requests.some(row => row.id !== scriptedRequestId && row.finishedAtMs === null)
          if (hasCalculationHeader(input.messages, false)) {
            const inputHash = calculationInputHash(input.messages, false)
            if (!options.independentCalculation || !options.decisionCompletion || phase !== "final" ||
                input.summary || input.tools.length || overlapping || scriptedRequestId !== requests.length || !inputHash ||
                scriptedCalculations >= maxCalculations || !followsFinalOwner(prior.at(-1))) {
              scriptedFailure = "SCRIPTED_CALCULATION_BLOCKED"
              throw new Error(scriptedFailure)
            }
            scriptedCalculations++
            const custom = options.scripted?.respond?.({ ...input, phase: "calculation", actions: [], investigationSchema: undefined })
            if (custom && "text" in custom && typeof custom.text === "string") {
              priorCalculationInputHash = inputHash
              return { text: custom.text }
            }
            scriptedFailure = "SCRIPTED_CALCULATION_RESPONSE_REQUIRED"
            throw new Error(scriptedFailure)
          }
          if (requests.some(row => row.id !== scriptedRequestId && row.finishedAtMs === null &&
              (row.phase === "calculation" || (options.independentCalculation && row.phase === "decision-check")))) {
            scriptedFailure = "SCRIPTED_CALCULATION_OVERLAP"
            throw new Error(scriptedFailure)
          }
          if (isDecisionCheck(input.messages)) {
            const packet = decisionCheckPacket(input.messages, false)
            if (phase !== "final" || input.summary || input.tools.length || !packet ||
                overlapping ||
                !prior.some(row => row.kind === "ordinary" && row.phase !== "calculation" &&
                  row.phase !== "decision-check" && row.status === 200) ||
                prior.filter(row => row.phase === "decision-check").length >= maxDecisionChecks ||
                (options.independentCalculation && (scriptedRequestId !== requests.length ||
                  !followsCalculation(prior.at(-1), packet, priorCalculationInputHash)))) {
              scriptedFailure = "SCRIPTED_DECISION_CHECK_BLOCKED"
              throw new Error(scriptedFailure)
            }
            const custom = options.scripted?.respond?.({ ...input, phase: "decision-check", actions: [], investigationSchema: undefined })
            if (custom && "text" in custom) return custom
            const parsed = parseObject(packet)
            const sources = parsed?.sources
            const content = Array.isArray(sources) ? asObject(sources[0])?.content : undefined
            const quote = typeof content === "string" ? content.slice(0, 128).trim() : ""
            const keys = parsed?.scopeFields
            const clauses = asObject(parsed?.question)
            if (custom || quote.length < 8 || !Array.isArray(keys) || !clauses) {
              scriptedFailure = "SCRIPTED_DECISION_CHECK_RESPONSE_INVALID"
              throw new Error(scriptedFailure)
            }
            // Transport exercise only. Never consult fixture answers to simulate a reviewer.
            const draft = typeof parsed?.proposal === "string" ? parseObject(parsed.proposal) : undefined
            const skip = "Use out-of-scope for questions not asked."
            const excluded = Object.entries(clauses).find(([, text]) => String(text).includes(skip))?.[0]
            const scope = keys.map(key => draft?.[key] === "out-of-scope" && excluded
              ? {excluded: Number(excluded)} : 1)
            return { text: JSON.stringify({ outcome: "supports", issue: "none", source: 1, quote, scope }) }
          }
          if (isProposal(input.messages)) {
            if (input.tools.length || input.summary || input.messages.some(m => m.role === "assistant" || m.role === "tool"))
              throw new Error("POST_ANSWER_SCOPE")
            return options.scripted?.respond?.({ ...input, phase: "post-answer", actions: [], investigationSchema: undefined }) ?? {text: '{"abstain":true}'}
          }
          if (!input.summary && !scoped(phase, input.tools)) {
            scriptedFailure = "SCRIPTED_TOOL_SCOPE_UNEXPECTED"
            throw new Error(scriptedFailure)
          }
          try {
            const investigationSchema = scripted?.requests.at(-1)?.investigationSchema
            const actions = investigationSchema?.actions ?? []
            const custom = options.scripted?.respond?.({ ...input, phase, actions, investigationSchema })
            if (custom) return custom
            if (input.summary) return { text: scriptedCheckpoint(++summaryCount) }
            if (phase.startsWith("pressure-")) return { text: "Acknowledged", ...(phase === "pressure-2" && { pressure: 6500 }) }
            const next = phase === "intake" && historySource && !dispatchedPaths.has(historySource.path) ?
              historySource : fixture.sources.find(row => !dispatchedPaths.has(row.path))
            if (next) {
              dispatchedPaths.add(next.path)
              return { tool: scopedTools("root").read, args: { path: next.path } }
            }
            if (phase === "intake") return { text: "Evidence inspected for the handoff." }
            const proposal = options.scripted?.answer
            if (options.decisionCompletion && phase === "final" && !requestedDecisionCheck &&
                actions.includes("check_decision") && proposal !== undefined) {
              requestedDecisionCheck = true
              return { tool: algTool, args: { action: "check_decision", proposal } }
            }
            return { text: options.scripted?.answer ?? "Scripted apparatus exercise." }
          } catch {
            scriptedFailure ??= "SCRIPTED_RESPONDER_FAILED"
            throw new Error(scriptedFailure)
          }
        },
      })
      scripted.releaseSummary()
    }

    const plugins: object[] = installed ? [{ package: pathToFileURL(options.bundle).href, options: {
      enabled: true, ownerAgent: owner, investigationMode: "read-only", graphLoop: true,
      ...(options.graphMemory && { graphMemory: options.graphMemory }),
      ...(options.decisionRecovery !== undefined && {readOnlyCacheSourceBytes: true, graphRecovery: options.decisionRecovery}),
      ...(options.decisionCompletion && { decisionCompletion: true }),
      ...(options.independentCalculation && { independentCalculation: true }),
      ...(options.turnRouting && { turnRouting: options.turnRouting }),
      ...(options.experienceStudy && { graphMemory: "references", experienceCapture: true }),
      ...(options.postAnswerStudy && { graphMemory: "references", ...(learn && { experienceCapture: true, postAnswerLearning: true,
        postAnswerNavigationTools: [scopedTools("root").list] }) }),
      readOnlyEvidenceTools: [scopedTools("root").read], methodLearning: !options.assessment, methodRecipes: [],
      methodRetrieval: arm === "alg-on",
    } }] : []
    if (live) {
      stage = "NATIVE_CREDENTIAL_OR_OBSERVER_SETUP_FAILED"
      // This child directory was exclusively created for this invocation. Discard
      // the whole native profile after serving so any imported credential is removed.
      credentialHome = home
      if (options.authImport) await importNativeCredential(options.binary, env, options.authImport)
      else await stageNativeCredential(env, options.credential)
      plugins.push(await live.stage(join(root, "observer")))
    }
    if (options.hideDeniedSkill) {
      stage = "SCOPED_STUB_SETUP_FAILED"
      plugins.push(await stageScopedStub(join(root, "scoped-stub")))
    }
    stage = "HOST_CONFIG_FAILED"
    const configPath = join(root, "opencode.json")
    const password = randomBytes(24).toString("hex")
    await writeFile(configPath, JSON.stringify({
      model: model.providerID + "/" + model.id, default_agent: owner, update: "disable", share: "disabled",
      snapshots: false, warming: false, compaction: compactionConfig,
      providers: native ? nativeProviderConfig(learnedTransferContextTokens, model.id, profile) : {
        [model.providerID]: {
          package: "@opencode/ai/providers/openai-compatible", name: "Learned transfer loopback",
          settings: { baseURL: scripted!.url, compaction: { type: "summary" } },
          models: { [model.id]: { type: "chat",
            limit: { context: learnedTransferContextTokens, output: caps.outputTokens }, capabilities: { tools: true } } },
        },
      },
      plugins, permissions: [deny],
      mcp: { servers: { sources: { type: "remote", url: sources.endpoints.root, oauth: false, codemode: false, protocol: "legacy" } } },
      agents: { [owner]: { mode: "primary", permissions: [deny, allow("mcp.use", "sources"),
        ...allowed.flatMap(name => [allow("tool.use", name), allow(name)])] } },
    }), { flag: "wx", mode: 0o600 })
    const location = { directory }
    stage = "HOST_START_FAILED"
    const active = host = await startHost(options.binary, directory, {
      env: { ...env, OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
        OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password },
      headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") },
    })
    const transportFailure = () => live?.failure() ?? scriptedFailure ??
      (scripted?.requests.some(row => row.status !== null && row.status !== 200) ? "SCRIPTED_RESPONSE_FAILED" : null)
    const checkTransport = () => {
      const failure = transportFailure()
      if (failure || active.process.exited()) throw new Error(failure ?? "HOST_EXITED")
    }
    stage = "HOST_OR_OBSERVER_NOT_READY"
    await waitFor(async () => {
      checkTransport()
      const plugins = (await active.client.plugin.list({ location }, requestOptions())).data
      const preview = plugins.find(item => item.id === pluginId)
      if (preview?.state.status === "failed" || (!installed && preview)) throw new Error(stage)
      if (options.hideDeniedSkill) {
        const stub = plugins.find(item => item.id === scopedStubID)
        if (stub?.state.status === "failed") throw new Error(stage)
        if (stub?.state.status !== "active") return
      }
      if ((installed && preview?.state.status !== "active") || (live && (!live.ready(active.info.pid) ||
          !plugins.some(item => item.id === nativeObserverID && item.state.status === "active")))) return
      const remotes = (await active.client.mcp.list({ location }, requestOptions())).data
      if (remotes.length === 1 && remotes[0]?.status.status === "connected") return true
    }, 15_000, stage)
    stage = "MODEL_OR_ISOLATED_OAUTH_UNAVAILABLE"
    const [credentials, catalog] = await Promise.all([
      live ? active.client.credential.list(requestOptions()) : Promise.resolve([]),
      active.client.model.list({ location, types: ["chat"] }, requestOptions()),
    ])
    const selected = catalog.data.find(row => row.enabled && row.providerID === model.providerID &&
      (row.id === model.id || row.modelID === model.id))
    if (!selected || (live && !credentials.some(row => row.active && row.integrationID === model.providerID &&
        row.value.type === "oauth"))) throw new Error(stage)
    effectiveContext = selected.limit
    if (selected.limit.context !== learnedTransferContextTokens || selected.limit.output !== caps.outputTokens) {
      stage = "MODEL_CONTEXT_OR_OUTPUT_LIMIT_REFUSED"
      throw new Error(stage)
    }

    stage = "FRESH_SESSION_IDENTITY_UNVERIFIED"
    const session = await active.client.session.create({ location, model, agent: owner, title: "Incident assessment" }, requestOptions())
    sessionId = session.id
    if (session.projectID !== options.project.id || session.agent !== owner || session.parentID ||
        session.model?.providerID !== model.providerID || session.model.id !== model.id ||
        (await transcript(active.client, session.id)).length) throw new Error(stage)
    live?.bindRoot(session.id)
    verifyRefusal = (attempt, proposalSha256, issue) =>
      recordedInvalidReview(directory, session.projectID, session.id, attempt, proposalSha256, issue)

    async function turn(label: string, prompt: string) {
      stage = "HOST_TURN_FAILED"
      phase = label
      checkTransport()
      const promptId = await submitTurn(active, session.id, prompt)
      turns.push({ phase: label, promptId })
      return waitFor(() => {
        checkTransport()
        return observeTurn(active, session.id, promptId)
      }, Math.max(0, Math.min(native ? caps.armMs : 30_000, deadline - performance.now())), "TURN_DEADLINE")
    }
    if (arm !== "source" && options.assessment !== "direct") {
      await turn("intake", fixture.prompt + "\n\nFor this intake, inspect the listed evidence for a later handoff. " +
        "Briefly acknowledge what you inspected. Wait for the next decision request before giving the final assessment.")
      if (options.manualHandoff) {
        phase = "handoff"
        stage = "MANUAL_HANDOFF_FAILED"
        const prior = new Set((await transcript(active.client, session.id)).map(row => row.id))
        await active.client.session.compact({sessionID: session.id, delivery: "queue"}, requestOptions())
        await waitFor(async () => {
          checkTransport()
          const rows = await transcript(active.client, session.id)
          const cut = rows.find(row => row.type === "compaction" && row.reason === "manual" && !prior.has(row.id))
          if (cut?.type === "compaction" && cut.status === "failed") throw new Error(stage)
          return cut?.type === "compaction" && cut.status === "completed" && rows.at(-1)?.type === "idle" || undefined
        }, Math.min(60_000, deadline - performance.now()), stage)
      } else for (let batch = 1; batch <= 3; batch++) await turn("pressure-" + batch, pressurePrompt(batch))
    }
    const final = await turn("final", options.decisionFormat === true
      ? fixture.prompt + "\n\n" + decisionFormatInstruction : fixture.prompt)
    answer = final.text
    answerId = final.id
    if (learn) {
      stage = "POST_ANSWER_INCOMPLETE"
      const paths = lessonPaths(directory, session.projectID, session.id)
      proposal = await waitFor(async () => {
        checkTransport()
        return readReceipt(paths.result, lessonResult)
      }, Math.min(native ? 70000 : 12000, deadline - performance.now()), stage)
      if (proposal.answer !== sha256Json([answerId, answer])) throw new Error(stage)
    }
    checkTransport()
  } catch (error) {
    const detail = error instanceof Error ? error.message : ""
    problem = live?.failure() ?? scriptedFailure ??
      (detail === "TURN_DEADLINE" || detail === "HOST_EXITED" || detail === "SCRIPTED_RESPONSE_FAILED" ? detail :
        detail === "Host turn did not succeed" ? "HOST_IDLE_FAILURE" :
        detail === "Host transcript cursor repeated a message" ? "HOST_TRANSCRIPT_REPEAT" :
        detail === "Fixture transcript exceeded page bound" ? "HOST_TRANSCRIPT_LIMIT" :
        detail === "Host transcript cursor did not progress" ? "HOST_TRANSCRIPT_CURSOR" :
        detail === "OpenCode HTTP runtime identity mismatch" ? "HOST_RUNTIME_IDENTITY_MISMATCH" :
        detail === "OpenCode serve exited during startup" ? "HOST_EXITED_DURING_STARTUP" :
        detail === "OpenCode serve did not reach readiness" ? "HOST_START_DEADLINE" :
        detail === "Host turn had no completed assistant response" || detail === "Host turn returned empty assistant text" ?
          "NO_FINAL_ASSISTANT_TEXT" : stage)
  } finally {
    if (sessionId && host && !host.process.exited()) {
      try { rootRows = await transcript(host.client, sessionId) }
      catch { problem ??= "ROOT_TRANSCRIPT_UNAVAILABLE" }
    }
    if (host && !host.process.exited()) await host.process.kill().catch(() => { problem ??= "HOST_CLEANUP_FAILED" })
    if (credentialHome) await rm(credentialHome, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => { problem = "NATIVE_CREDENTIAL_CLEANUP_FAILED" })
    problem ??= live?.failure() ?? scriptedFailure
    live?.stop()
    scripted?.stop()
    trap?.stop(true)
    sources?.stop()
  }

  const requests = live?.requests ?? scripted?.requests ?? []
  const extra = requests.filter(row => row.phase === "post-answer")
  const checks = requests.filter(row => row.phase === "decision-check").length
  const calculations = live?.requests.filter(row => row.phase === "calculation").length ?? scriptedCalculations
  const reads = observedReads(rootRows ?? [], "root", sources?.receipts ?? [])
  const actions = learnedTransferActions(rootRows ?? [], bundleSha256)
  const calls = toolCalls(rootRows ?? [])
  const generations = await learnedTransferGenerations(requests, inputs, native, actions, calls, reads,
    options.trace?.gradeDecision, verifyRefusal)
  const ownerRequests = requests.filter(row => row.phase !== "post-answer" && row.phase !== "decision-check" && row.phase !== "calculation")
  const first = ownerRequests.find(row => row.kind === "ordinary" && row.phase === "final")
  const method = options.measuredMethod
  const fullReminder = first && method && deliveredReminders(inputs.get(first.id) ?? []).some(r =>
    r.digest === method.digest && r.decision_kind === method.decisionKind && r.applicability === method.applicability &&
    r.counterexample === method.counterexample &&
    JSON.stringify(r.roles) === JSON.stringify(method.requiredRoles.map(({name, unit}) => [name, unit])))
  const proposedInput = extra[0] && parseObject(decisionCheckPacket(inputs.get(extra[0].id) ?? [], native, lessonHeader) ?? "")
  if (learn && (extra.length !== 1 || extra[0]?.tools.length || extra[0]?.id !== requests.at(-1)?.id ||
      (checkedLesson && proposedInput?.answer !== answer) ||
      !proposal || rootRows?.filter(row => row.type === "user").length !== (checkedLesson ? turns.length : 1) ||
      rootRows?.filter(row => row.type === "assistant").at(-1)?.id !== answerId)) problem ??= "POST_ANSWER_UNVERIFIED"
  if (ownerRequests.some(row => row.kind === "ordinary" &&
      (row.role !== "root" || !scoped(row.phase, row.tools))) ||
      toolCalls(rootRows ?? []).some(call => !allowed.includes(call.name))) problem ??= "TOOL_SCOPE_UNQUALIFIED"
  if (requests.some(row => row.status !== 200 || row.finishedAtMs === null)) problem ??= "PROVIDER_REQUEST_INCOMPLETE"
  if (!answerId) problem ??= "NO_FINAL_ASSISTANT_TEXT"
  const saves = actions.flatMap(row => row.saveDigest && row.findingId ?
    [{ digest: row.saveDigest, decisionKind: row.decisionKind, findingId: row.findingId, callId: row.callId }] : [])
  const advertised = requests.filter(row => row.investigationSchema?.actions?.includes("method_save")).map(row => row.id)
  const attempted = actions.filter(row => row.action === "method_save").map(row => row.callId)
  const trace = measureLearnedTransferTrace({
    ...options.trace, rootRows: rootRows ?? [], requests: ownerRequests, inputs, turns, bundleSha256,
    rootReads: rootRows ? reads : undefined, timeOriginMs: performance.timeOrigin,
  })
  const evidenceBearingAutoCut = options.trace?.facts ? trace.compaction.boundaries.some(row =>
    row.subsequentRootRequestIds.length > 0 && (row.visibleBefore ?? 0) > 0) : null
  return {
    arm, id: fixture.id, problem, answer, answerId, sessionId, effectiveContext, reads, saves, actions,
    ...(method && {fullReminder: fullReminder === true}),
    ...(options.decisionCompletion && { checks, generations }),
    ...(options.independentCalculation && { calculations }),
    ...(learn && { proposal, proposalUsage: live?.requests.find(row => row.phase === "post-answer")?.usage }),
    ...((options.assessment || options.experienceStudy || options.postAnswerStudy) && { assessment: { agent: owner, projectId: options.project.id, bundleSha256,
      // Never persist an arbitrary model-provided name, argument or skill body.
      outsideScope: toolCalls(rootRows ?? []).filter(call => !allowed.includes(call.name)).map(call => ({
        tool: call.name === "skill" ? "skill" : "other", completed: call.state.status === "completed",
      })),
      sources: sources?.receipts ?? [] } }),
    savedMethodDigests: [...new Set(saves.map(row => row.digest))], methodSave: {
      advertised, attempted, accepted: actions.filter(row => row.action === "method_save" && row.accepted).map(row => row.callId),
    },
    learningDelivery: observeLearningDelivery(rootRows, requests.filter(row => row.phase !== "decision-check" && row.phase !== "calculation"),
      inputs, reads, bundleSha256, performance.timeOrigin),
    trace, compaction: trace.compaction, evidenceBearingAutoCut, requests, turns,
    metrics: learnedTransferRequestMetrics(requests, native, problem),
    native, elapsedMs: performance.now() - started,
  }
}
