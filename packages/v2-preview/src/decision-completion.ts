import { createHash } from "node:crypto"
import { z } from "zod"
import { sha256Json } from "../../../src/persistence.ts"
import { runContainedPath } from "../../../src/store.ts"
import { parseEvidenceObject } from "./child-audit.ts"
import { checkPacket, decisionIssue, InvalidDecisionReview, reviewRefusal, type decisionChecker } from "./decision-check.ts"
import { decisionScope } from "./decision-scope.ts"
import { calculationReceipt } from "./decision-calculation.ts"
import { calculationIssue, InvalidCalculation } from "./decision-math.ts"
import { turnRestriction, type DecisionAccess, type DecisionRecovery } from "./decision-recovery.ts"
import { repeatedSourceReads } from "./evidence-reads.ts"
import { TOOL } from "./host.ts"
import { publishReceipt, readReceipt } from "./journal.ts"
import type { DeliveryHistory } from "./delivery.ts"

type Checker = Awaited<ReturnType<typeof decisionChecker>>
export type Decision = NonNullable<Awaited<ReturnType<DecisionRecovery["resolve"]>>>
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const claim = z.strictObject({ turn: hash, evidence: hash, proposalSha256: hash, attempt: hash })
const commitment = claim.extend({calculationSha256: hash})
export const failedDecision = claim.extend({ failed: z.literal(true), refusal: reviewRefusal.optional(),
  calculationIssue: calculationIssue.optional() })
const review = claim.extend({
  calculation: calculationReceipt.optional(),
  outcome: z.enum(["supports", "challenges", "missing"]),
  issue: decisionIssue,
  source: z.number().int().min(0).max(6), quoteSha256: hash,
  scope: z.array(z.enum(["requested", "excluded"])).min(1).max(12).optional(),
  scopeSha256: hash.optional(),
}).refine(r => (r.issue === "scope") === (r.source === 0) && (r.outcome === "supports"
  ? r.issue === "none" && !!r.scope && !!r.scopeSha256 &&
    (!r.calculation || ["match", "none"].includes(r.calculation.comparison))
  : !r.scope && !r.scopeSha256 && r.issue !== "none" && (r.outcome === "missing") === (r.issue === "missing")))
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
export const maxProposalBytes = 6144

// Return only fixed categories. Rejected property names and values are untrusted.
export function proposalIssue(input: unknown) {
  if (!input || typeof input !== "object" || !Object.hasOwn(input, "proposal")) return "missing"
  const proposal: unknown = Object.getOwnPropertyDescriptor(input, "proposal")?.value
  if (typeof proposal !== "string") return "not_string"
  if (!proposal.trim()) return "empty"
  if (Buffer.byteLength(proposal) > maxProposalBytes) return "too_large"
  if (Object.keys(input).some(key => key !== "action" && key !== "proposal")) return "extra_fields"
}
const path = (access: DecisionAccess, turn: string, suffix: string) =>
  runContainedPath(access.directory, access.runId, "decision-check", turn + "-" + suffix + ".json")

// Don't substitute a review for inspection, a pause, or a ledger operation.
// This conservatively recognizes decision requests without consulting summaries.
export function requestsDecision(question: string) {
  if (turnRestriction(question)) return false
  if (/\b(?:alg_investigation|record_finding|render_report|set_next_measurement|method_\w+|diagnostics|procedure|investigation status|status update|progress report|wait|acknowledge|hold off|inspect only|read only|do not answer|don't answer)\b/i.test(question)) return false
  return /\b(?:decide|assess|reassess|evaluate|determine|conclude|adjudicate|recommend|diagnose|compare|verify|resolve)\b|\b(?:is|are|was|were|does|do|can|could|should|would|did|has|have|which|why|how|what)\b[^?\n]{1,384}\?/i.test(question)
}

// Only exact, completed, unchanged calls count as repetition. Never block
// a source refresh or assume that all decision-relevant facts are known.
function repeated(packet: Decision) {
  const seen = new Set<string>()
  let repeats = repeatedSourceReads(packet.history, packet.receipts)
  for (const row of packet.history) {
    if (row.type !== "assistant") continue
    for (const part of row.content) {
      if (part.type !== "tool" || part.executed || part.state.status !== "completed") continue
      const {input, content} = part.state
      const observation = part.name === TOOL && ["status", "method_status", "method_feedback"].includes(String(input.action))
      if (!observation) continue
      const key = sha256Json([part.name, input, content])
      if (seen.has(key)) repeats++
      seen.add(key)
    }
  }
  return repeats
}

// A terminal support receipt is specific to the proposed bytes. It never
// turns a different owner response or a later observation into a checked fact.
async function verifyCommitment(access: DecisionAccess, slot: 1 | 2, key: z.infer<typeof claim>, result: z.infer<typeof review>) {
  if (!access.independentCalculation && !result.calculation) return
  const file = path(access, key.turn, slot + "-calculation")
  const saved = await readReceipt(file, commitment)
  if (!access.independentCalculation || !result.calculation || !saved ||
      sha256Json(saved) !== sha256Json({...key, calculationSha256: result.calculation.calculationSha256}))
    throw new Error("DECISION_CALCULATION_UNBOUND")
}

async function decisionSlot(access: DecisionAccess, turn: string, slot: 1 | 2) {
  const entry = await readReceipt(path(access, turn, slot + "-claim"), claim)
  if (!entry) return
  const terminal = await readReceipt(path(access, turn, slot + "-review"), z.union([review, failedDecision]))
  if (entry.turn !== turn || entry.attempt !== sha256Json([turn, entry.evidence, entry.proposalSha256, slot]) ||
      (terminal && (entry.turn !== terminal.turn || entry.attempt !== terminal.attempt ||
      entry.evidence !== terminal.evidence || entry.proposalSha256 !== terminal.proposalSha256)))
    throw new Error("DECISION_RECEIPT_MISMATCH")
  if (terminal && "outcome" in terminal) await verifyCommitment(access, slot, entry, terminal)
  return {slot, entry, result: terminal && "outcome" in terminal ? terminal : undefined, pending: !terminal,
    refusal: terminal && "failed" in terminal ? terminal.refusal : undefined,
    calculationIssue: terminal && "failed" in terminal ? terminal.calculationIssue : undefined}
}

export async function decisionState(access: DecisionAccess, packet: Decision) {
  const latest = await decisionSlot(access, packet.turn, 2) ?? await decisionSlot(access, packet.turn, 1)
  if (!latest) return
  const current = latest.entry.evidence === packet.evidence
  return {...latest, current, result: current ? latest.result : undefined}
}

// A supported delivery and a reliable source for a new lesson are separate
// decisions. Require the entire review sequence in the native decision turn.
async function learnableReview(access: DecisionAccess, packet: Decision,
  last: NonNullable<Awaited<ReturnType<typeof decisionState>>>) {
  if (packet.inherited || last.result?.outcome !== "supports") return false
  const expected = [last.result]
  if (last.slot === 2) {
    // The challenge can precede a fresh observation. Only the final support
    // authorizes the current evidence, checked again by the lesson store.
    const first = await decisionSlot(access, packet.turn, 1)
    if (first?.result?.outcome !== "challenges" || first.entry.proposalSha256 === last.entry.proposalSha256) return false
    expected.unshift(first.result)
  }
  for (const row of packet.history) {
    if (row.type !== "assistant") continue
    for (const part of row.content) {
      if (part.type !== "tool" || part.name !== TOOL) continue
      const {state} = part
      if (part.executed || state.status !== "completed" || state.metadata?.truncated) return false
      const [text] = state.content
      if (state.content.length !== 1 || text?.type !== "text") return false
      const receipt = parseEvidenceObject(text.text)
      if (receipt.ok !== true) return false
      if (state.input.action !== "check_decision") continue
      const verdict = expected.shift()
      if (!verdict || typeof state.input.proposal !== "string" ||
          digest(state.input.proposal) !== verdict.proposalSha256 || receipt.proposalSha256 !== verdict.proposalSha256 ||
          receipt.attempt !== verdict.attempt || receipt.reviewDigest !== sha256Json(verdict) ||
          receipt.outcome !== verdict.outcome || receipt.issue !== verdict.issue) return false
    }
  }
  return expected.length === 0
}

// A model may answer without calling the tool or change the proposed answer
// after support. Only a completed owner answer can close this observation.
export async function deliveredDecision(recovery: DecisionRecovery, agent: string, access: DecisionAccess,
  purpose: "delivery" | "learning" = "delivery") {
  const rows = await access.history()
  const last = rows.at(-1)?.type === "idle" ? rows.length - 2 : rows.length - 1
  const final = rows[last]
  if (final?.type !== "assistant" || final.agent !== agent || final.finish !== "stop" ||
      final.retry || final.error || !final.time.completed || final.content.some(p => p.type === "tool")) return
  const answer = final.content.flatMap(p => p.type === "text" ? [p.text] : []).join("\n")
  if (!answer.trim()) return
  const history = async (): Promise<DeliveryHistory> => {
    if (sha256Json(rows) !== sha256Json(await access.history())) throw new Error("DECISION_DELIVERY_STALE")
    return rows.slice(0, last)
  }
  const packet = await recovery.resolve(agent, false, {...access, history}, true)
  if (!packet?.complete) return
  const state = await decisionState(access, packet)
  if (!state) return
  const matched = state.result?.outcome === "supports" && state.result.proposalSha256 === digest(answer)
  const record = { turn: packet.turn, evidence: packet.evidence, proposalSha256: state.entry.proposalSha256,
    answerSha256: digest(answer), message: sha256Json(final.id), review: state.result ? sha256Json(state.result) : null,
    matched }
  await history()
  const file = path(access, packet.turn, "delivery")
  if (!await publishReceipt(file, record) && sha256Json(await readReceipt(file, z.unknown())) !== sha256Json(record))
    throw new Error("DECISION_DELIVERY_CONFLICT")
  if (!matched || (purpose === "learning" && !await learnableReview(access, packet, state))) return
  await history()
  return {packet, answer, answerId: final.id, record}
}

// Exhausting review attempts says nothing about the sufficiency of the evidence.
// The tool and the next owner turn must agree, including after a second challenge.
const finalObjection = "No review remains. Test the objection against the request and sources. Preserve supported claims. Correct errors and report only genuine gaps. Disagreement alone does not make a conclusion unknown. Finish without claiming verification."

export async function decisionGuidance(access: DecisionAccess, packet: Decision) {
  const state = await decisionState(access, packet)
  const checked = state?.result
  const ready = packet.complete && !state?.pending && state?.slot !== 2 && checked?.outcome !== "supports"
  const repeats = repeated(packet)
  function nextStep() {
    if (!packet.complete) return "Evidence coverage is incomplete. Obtain missing sources or report the limits. No verified result."
    if (checked?.outcome === "supports") return "The checker supported your proposal. Return its exact text now, with no preface."
    if (!checked) return ready
      ? `Before answering, call ${TOOL} with exactly two fields. Set action to "check_decision" and proposal to the complete final response as a string, including citations. If the arguments are invalid, correct them once. A refusal earns no review credit. Identify any evidence gaps in the proposal.`
      : "No review is available. Decide from current evidence and report genuine gaps without claiming verification."
    const focus = checked.issue === "scope"
      ? "Compare the proposal to the user's requested scope. Apply any specified treatment of excluded questions."
      : "Reopen only the disputed point (" + checked.issue + ", source " + checked.source + ")."
    const response = ready
      ? "Test the objection against the request and sources. Preserve supported claims. If a correction is warranted, check the revised answer once. Otherwise keep the supported answer without claiming verification."
      : finalObjection
    return focus + " " + response
  }
  const direction = [
    "Follow the current user's request. If asked only to inspect, wait, or acknowledge, do exactly that and skip review.",
    "For a decision, answer every part in the requested format using inspected evidence. Prior waiting instructions have expired.",
    "Map each conclusion to a specific question. A required field alone does not ask for a judgment. Use the prescribed placeholder for unasked items. Permission, qualification and actual events are separate conclusions.",
    "Use only the steps of a saved method that fit the current question. Distinguish excluded questions from missing evidence. No ledger, status or method feedback is required. Read again only for a concrete gap or freshness need.",
    repeats ? "Repeated calls returned unchanged information. Stop repeating those calls." : "",
    nextStep(),
  ].filter(Boolean).join(" ")
  return {direction, ready, repeats}
}

type ReviewCall = { sessionID: string; agent: string; messageID: string; id: string }

// The host can still be streaming the assistant row that invoked us. Its
// changing envelope is not evidence. Only exclude our own single running
// call, checking its identity and input again at every freshness boundary.
function reviewHistory(rows: DeliveryHistory, call: ReviewCall, proposal: string) {
  const last = rows.at(-1)
  if (last?.type !== "assistant" || last.agent !== call.agent || last.id !== call.messageID ||
      last.error || last.retry || (last.finish && last.finish !== "tool-calls"))
    throw new Error("DECISION_CALL_STALE")
  const tools = last.content.filter(p => p.type === "tool")
  const part = tools[0]
  if (tools.length !== 1) throw new Error("DECISION_REQUIRES_SINGLE_CALL")
  if (!part || part.executed || part.name !== TOOL || part.id !== call.id || part.state.status !== "running" ||
      part.state.input.action !== "check_decision" || part.state.input.proposal !== proposal)
    throw new Error("DECISION_CALL_MISMATCH")
  return rows.slice(0, -1)
}

export async function checkDecision(checker: Checker, recovery: DecisionRecovery, access: DecisionAccess,
  call: ReviewCall, proposal: string) {
  const {sessionID, agent} = call
  const history = async () => reviewHistory(await access.history(), call, proposal)
  const resolve = () => recovery.resolve(agent, false, {...access, history}, true)
  const packet = await resolve()
  if (!packet) throw new Error("DECISION_CONTEXT_UNAVAILABLE")
  if (!packet.complete) throw new Error("DECISION_EVIDENCE_INCOMPLETE")
  if (!requestsDecision(packet.question)) throw new Error("DECISION_NOT_REQUESTED")
  if (proposalIssue({proposal})) throw new Error("DECISION_PROPOSAL_INVALID")
  const state = await decisionState(access, packet)
  const proposalSha256 = digest(proposal)
  if (state?.pending || state?.slot === 2 || state?.result?.outcome === "supports" ||
      (state?.result && state.entry.proposalSha256 === proposalSha256))
    throw new Error("DECISION_REVIEW_ALREADY_RESERVED")
  const slot = state ? 2 : 1
  const attempt = sha256Json([packet.turn, packet.evidence, proposalSha256, slot])
  const key = {turn: packet.turn, evidence: packet.evidence, proposalSha256, attempt}
  const recheck = async () => {
    const fresh = await resolve()
    if (!fresh?.complete || fresh.turn !== packet.turn || fresh.evidence !== packet.evidence ||
        sha256Json(fresh.receipts) !== sha256Json(packet.receipts))
      throw new Error("DECISION_REVIEW_STALE")
  }
  const retry = state?.current && state.entry.proposalSha256 === proposalSha256 ? state.refusal : undefined
  const commitCalculation = access.independentCalculation ? async (calculationSha256: string) => {
    if (!await publishReceipt(path(access, packet.turn, slot + "-calculation"), {...key, calculationSha256}))
      throw new Error("DECISION_CALCULATION_UNBOUND")
  } : undefined
  const input = {sessionID, agent, proposal, question: packet.question, sources: packet.sources, recheck, attempt, retry,
    commitCalculation, priorCalculationIssue: state?.current ? state.calculationIssue : undefined}
  checkPacket(input)
  await recheck()
  if (!await publishReceipt(path(access, packet.turn, slot + "-claim"), key))
    throw new Error("DECISION_REVIEW_ALREADY_RESERVED")
  const terminal = path(access, packet.turn, slot + "-review")
  let result: z.infer<typeof review>
  try {
    const { outcome, issue, source, quote, scope, calculation } = await checker.check(input)
    const fields = decisionScope(packet.question, proposal).fields
    const roles = scope?.map((w, i) => ({field: fields[i] ?? "$", role: typeof w === "number" ? "requested" : "excluded"}))
      .sort((a, b) => a.field < b.field ? -1 : a.field > b.field ? 1 : 0)
    result = review.parse({...key, outcome, issue, source, quoteSha256: digest(quote), ...(calculation && {calculation}),
      ...(roles && {scope: roles.map(r => r.role), scopeSha256: sha256Json([fields, scope])})})
    await verifyCommitment(access, slot, key, result)
    await recheck()
  } catch (error) {
    const refusal = error instanceof InvalidDecisionReview ? {issue: error.reason, detail: error.detail} : undefined
    if (!await publishReceipt(terminal, { ...key, failed: true, refusal,
      ...(error instanceof InvalidCalculation && {calculationIssue:error.issue}) }))
      throw new Error("DECISION_REVIEW_ALREADY_RESERVED")
    if (refusal) throw new InvalidDecisionReview(refusal.issue, refusal.detail, {attempt, proposalSha256})
    throw error
  }
  if (!await publishReceipt(terminal, result))
    throw new Error("DECISION_REVIEW_ALREADY_RESERVED")
  const { outcome, issue, source } = result
  return {
    outcome, issue, proposalSha256, attempt, reviewDigest: sha256Json(result),
    ...(result.calculation && {calculation: result.calculation}),
    reference: source === 0 ? "current-request" : packet.sources[source - 1]!.reference,
    ...(result.scope && {scope: result.scope, scopeSha256: result.scopeSha256}),
    next: outcome === "supports" ? "Return the exact proposal now." :
      slot === 1 && result.calculation?.comparison === "conflict"
        ? "The independent calculation disagrees. Recompute from the cited sources, including units and dependencies. Recheck only a warranted revision." :
      slot === 1 ? "Test the objection. Recheck only a warranted revision. Never resubmit unchanged text or claim verification without support." :
        finalObjection,
  }
}
