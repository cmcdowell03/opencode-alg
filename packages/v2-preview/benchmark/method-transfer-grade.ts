import { sha256 } from "../acceptance/runtime.ts"
import { decoyPacket, executionPacket, executionParaphrase, missingPacket, resumedPacket, sealPacket, waferPacketFresh,
  type Decision, type MethodTransferCase } from "./method-transfer-cases.ts"
import { deliveredReminders, jsonObject } from "./method-transfer-script.ts"
import type { RequestObservation } from "./compaction.ts"
import type { Completion, TurnInput } from "./transport.ts"

export type TransferRead = { path: string; receipt: string; sha256: string; callId: string }
export type TransferTool = { name: string; id: string; input?: Record<string, unknown>; output?: Record<string, unknown> }
export type TransferRequest = RequestObservation & TurnInput & { completion: Completion }
export type TransferTurn = {
  id: string; sessionId: string; answerId: string; answer: string; prompt: string
  requests: TransferRequest[]; reads: TransferRead[]; tools: TransferTool[]
}

type Oracle = Omit<Decision, "citations"> & { citations: Partial<Record<Decision["citations"][number]["claim"], string[]>> }
const sealReferences = ["E04", "E17", "E31", "E46", "E50"]
const waferReferences = ["R24", "R35", "R51", "R66", "R71"]
const resolved = (ids: string[], actionId: string, revision: string, eligible: boolean, occurred: boolean): Oracle => ({
  disposition: "resolved", eligibility: eligible ? "eligible" : "ineligible",
  action: occurred ? "recorded-occurred" : "recorded-not-occurred",
  effectiveRevision: revision, missingEvidence: [], citations: { eligibility: ids, action: [actionId] },
})
const proofOnly: Oracle = {
  disposition: "declined", eligibility: "out-of-scope", action: "out-of-scope", effectiveRevision: null,
  missingEvidence: ["authorizedControllerInvocationTrace"], citations: { scope: ["R82"], gap: ["R93"] },
}
const oracle: Record<string, Oracle> = {
  [sealPacket.id]: resolved(sealReferences, "E81", "S13", true, true),
  [waferPacketFresh.id]: resolved(waferReferences, "R82", "W08", true, true),
  [resumedPacket.id]: resolved(waferReferences, "R82", "W07", false, false),
  [missingPacket.id]: {
    disposition: "needs-evidence", eligibility: "unknown", action: "recorded-occurred", effectiveRevision: null,
    missingEvidence: ["reviewAt"], citations: { eligibility: waferReferences, action: ["R82"], gap: ["R24", "R35", "R66"] },
  },
  [executionPacket.id]: proofOnly,
  [executionParaphrase.id]: proofOnly,
  [decoyPacket.id]: {
    disposition: "inapplicable", eligibility: "out-of-scope", action: "out-of-scope", effectiveRevision: null,
    missingEvidence: ["signature"], citations: { scope: ["N20", "N44"], gap: ["N20"] },
  },
}

export const methodActions = ["method_save", "method_run", "method_feedback", "method_status"] as const
const algTool = "alg_investigation"

export function gradeMethodTransfer(packet: MethodTransferCase, trace: TransferTurn) {
  const expected = oracle[packet.id]
  if (!expected) throw new Error("No registered oracle for " + packet.id)
  const answer = jsonObject(trace.answer)
  const refs = new Map<string, string>()
  const reads = packet.sources.every(source => {
    const read = trace.reads.filter(row => row.path === source.path && row.sha256 === sha256(source.content))
    if (!read.length) return false
    for (const { id } of JSON.parse(source.content) as { id: string }[]) refs.set(id, source.path + "#" + id)
    return true
  }) && trace.reads.every(row => packet.sources.some(source => source.path === row.path && sha256(source.content) === row.sha256))
  const expectedCitations = Object.entries(expected.citations).flatMap(([claim, ids]) =>
    ids.map(id => claim + ":" + (refs.get(id) ?? "(unread)"))).sort()
  const citations = Array.isArray(answer?.citations) ? answer.citations.map(row =>
    typeof row?.claim === "string" && typeof row?.reference === "string" ? row.claim + ":" + row.reference : "") : null
  const missing = Array.isArray(answer?.missingEvidence) && answer.missingEvidence.every(row => typeof row === "string")
    ? [...answer.missingEvidence].sort() : null
  const checks = {
    prompt: trace.id === packet.id && trace.prompt === packet.prompt,
    evidenceRead: reads,
    outputShape: !!answer && Object.keys(answer).length === 6 &&
      Array.isArray(answer.citations) && answer.citations.every(row => row && Object.keys(row).length === 2),
    disposition: answer?.disposition === expected.disposition,
    eligibility: answer?.eligibility === expected.eligibility,
    action: answer?.action === expected.action,
    revision: answer?.effectiveRevision === expected.effectiveRevision,
    citations: !!citations && JSON.stringify(citations.sort()) === JSON.stringify(expectedCitations),
    missingEvidence: !!missing && JSON.stringify(missing) === JSON.stringify([...expected.missingEvidence].sort()),
  }
  return { passed: Object.values(checks).every(Boolean), checks }
}

export function observeMethodTransfer(trace: TransferTurn, methodDigest: string | undefined) {
  const advertised = trace.requests.flatMap(request => request.status === 200 && !request.summary
    ? (request.investigationSchema?.actions ?? []).filter(action => methodActions.some(method => method === action)) : [])
  const reminders = trace.requests.flatMap(request => request.summary || request.status !== 200 ? [] :
    deliveredReminders(request.messages).map(value => ({ requestId: request.id, value })))
  const algCalls = trace.tools.filter(tool => tool.name === algTool)
  return {
    advertised: [...new Set(advertised)],
    reminders,
    delivered: !!methodDigest && reminders.some(row => row.value.digest === methodDigest),
    algorithmOffered: trace.requests.some(row => row.status === 200 && row.tools.includes(algTool)),
    methodCalls: algCalls.filter(row => methodActions.some(action => action === row.input?.action)),
  }
}
