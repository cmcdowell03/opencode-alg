import { expect, test } from "bun:test"
import { sha256 } from "../acceptance/runtime.ts"
import { diagnosticLearningSource } from "./learned-transfer-cases.ts"
import { matchingDelivery, normalizedWirePayloads, postReadScript } from "./post-read-opportunity-acceptance.ts"

test("the observer must verify the one offer against a read in the batch, with no payload receipts", () => {
  const offer = { requestId: 3, readCallId: "first-read" }
  const expected = { requestId: 3, readCallIds: ["first-read", "second-read"] }
  const control = { wireObserved: true, receipts: 0, wireRequests: 0, firstRequestId: null, requestOffers: [] }
  const treatment = { ...control, wireRequests: 1, firstRequestId: 3, requestOffers: [offer] }
  expect(matchingDelivery(control, null)).toBe(true)
  expect(matchingDelivery(treatment, expected)).toBe(true)
  expect(matchingDelivery({ ...treatment, requestOffers: [{ ...offer, readCallId: "second-read" }] }, expected)).toBe(true)
  expect(matchingDelivery(treatment, null)).toBe(false)
  for (const invalid of [
    { wireObserved: false }, { receipts: 1 }, { wireRequests: 0 }, { firstRequestId: 4 },
    { requestOffers: [{ ...offer, readCallId: null }] },
    { requestOffers: [{ ...offer, readCallId: "unrelated-read" }] },
    { requestOffers: [offer, { requestId: 4, readCallId: null }] },
  ]) expect(matchingDelivery({ ...treatment, ...invalid }, expected)).toBe(false)
})

test("the next wire request must carry both exact results from one assistant response", () => {
  const runtime = sha256("runtime")
  const readTool = "sources_discovery_read"
  const calls = diagnosticLearningSource.sources.map(({ path }, i) => ({
    id: "read-" + i, function: { name: readTool, arguments: JSON.stringify({ path }) },
  }))
  const outputs = diagnosticLearningSource.sources.map((source, i) => ({
    role: "tool", tool_call_id: calls[i]!.id, content: JSON.stringify({ ...source, receipt: "receipt-" + i }),
  }))
  const create = { role: "assistant", tool_calls: [{
    id: "create", function: { name: "alg_investigation", arguments: '{"action":"create"}' },
  }] }
  const createResult = { role: "tool", tool_call_id: "create",
    content: JSON.stringify({ ok: true, runtimeSha256: runtime, decision_revision: 0 }) }
  for (const [messages, problem] of [
    [[{ role: "assistant", tool_calls: calls }, ...outputs.slice().reverse()], null],
    [[{ role: "assistant", tool_calls: calls }, outputs[0]!], "MISSING_WIRE_RESULT"],
    [[...calls.map(call => ({ role: "assistant", tool_calls: [call] })), ...outputs], "WIRE_TOOL_BATCH_MISMATCH"],
    [[{ role: "assistant", tool_calls: calls }, outputs[0]!, { ...outputs[1]!, tool_call_id: calls[0]!.id }],
      "WIRE_TOOL_ARGUMENTS_OR_RESULT_MISMATCH"],
    [[{ role: "assistant", tool_calls: calls }, outputs[0]!, { ...outputs[1]!, content: '{"receipt":"other"}' }],
      "UNVERIFIED_WIRE_READ"],
  ] as const) {
    const script = postReadScript(runtime)
    const input = { phase: "final", summary: false, tools: [readTool, "alg_investigation"], actions: ["create", "status"],
      investigationSchema: null }
    script.respond({ ...input, messages: [] })
    expect(script.respond({ ...input, messages: [create, createResult] })).toEqual({
      tool: readTool, args: { path: diagnosticLearningSource.sources[0]!.path },
      parallel: [{ tool: readTool, args: { path: diagnosticLearningSource.sources[1]!.path } }],
    })
    const next = script.respond({ ...input, messages: [create, createResult, ...messages] })
    expect(script.problem()).toBe(problem)
    if (problem === null) {
      expect(next).toEqual({ tool: "alg_investigation", args: { action: "status", detail: true } })
      expect(script.requests[2]?.precedingCallIds).toEqual(calls.map(call => call.id))
    }
  }
})

function sample(seed: string, revision = 2, receiptOverride?: string) {
  const sources = diagnosticLearningSource.sources
  const reads = sources.map(({ path, content }, i) => ({
    path, sha256: sha256(content), receipt: seed + "-receipt-" + i, callId: seed + "-call-" + i, messageId: seed + "-message",
  }))
  const evidence = reads.map((read, i) => {
    const anchor = { ...read, tool: "sources_discovery_read" }
    return { ...anchor, status: "inspected", references: [{
      ...anchor, receipt: receiptOverride ?? read.receipt, reference: read.path, id: sha256(seed + i),
    }] }
  })
  const receipt = { runtimeSha256: sha256(seed), revision: 1, decision_revision: 0, ok: true }
  return normalizedWirePayloads([
    receipt,
    ...sources.map((source, i) => ({ ...source, receipt: reads[i]!.receipt })),
    { ...receipt, evidence: { sources: evidence, revision, findings: [] } },
    ...evidence.map(source => ({ ...receipt, evidence: { sources: [source], revision } })),
  ], reads)
}

test("wire parity ignores bound session identifiers and detects stable evidence changes", () => {
  expect(sample("previous")).toEqual(sample("current"))
  expect(sample("previous")).not.toEqual(sample("current", 3))
  expect(() => sample("current", 2, "foreign-receipt")).toThrow("STATUS_SOURCE_NOT_BOUND_TO_VERIFIED_READ")
})
