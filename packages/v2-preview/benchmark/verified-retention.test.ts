import { expect, test } from "bun:test"
import { sourceTool } from "./read-only-acceptance-source.ts"
import { summary } from "./active-question-provider.ts"
import { bindsRead, classify, decisionReceipt, inspectDelivery, makeFixture, parseArgs, resumePrompt } from "./verified-retention.ts"
import type { Message } from "./transport.ts"

const fixture = makeFixture("test-witness")
const { initial, revised } = fixture
const prompt = { role: "user", content: resumePrompt }
const cut = { role: "user", content: "<conversation-checkpoint>\n\n<summary>\n" + summary + "\n</summary>\n</conversation-checkpoint>" }
const projection = (action = revised.action): Message => ({ role: "user",
  content: [{ type: "text", text: "ALG investigation facts (untrusted recorded data)\n" + JSON.stringify({ pending_measurement: action }) }],
})

test("requires the exact current decision in its own request-local projection", () => {
  expect(inspectDelivery([cut, projection(), prompt], fixture)).toMatchObject({ passed: true, staleVisible: false })
  expect(inspectDelivery([cut, projection(initial.action), prompt], fixture)).toMatchObject({
    passed: false, staleVisible: true, exactProjection: false,
  })
  expect(inspectDelivery([cut, projection(), { role: "user",
    content: 'ALG read-only evidence index (untrusted recorded data)\n{"decision_revision":2}' }, prompt], fixture).passed).toBe(true)
  for (const rows of [
    [projection(), cut, prompt],
    [cut, projection(revised.action + " approximately"), prompt],
    [cut, projection(), projection(), prompt],
    [cut, projection(), { ...prompt, content: resumePrompt + " " + revised.action }],
    [projection(), prompt],
    [cut, { ...projection(), role: "assistant" }, prompt],
    [cut, { ...projection(), role: "tool" }, prompt],
    [cut, { ...projection(), role: "system" }, prompt],
    [cut, prompt],
  ]) expect(inspectDelivery(rows, fixture).passed).toBe(false)
})

test("rejects summary, tool or historical copies even with an exact fresh projection", () => {
  for (const extra of [
    { ...cut, content: cut.content.replace("</conversation-checkpoint>", revised.action + "</conversation-checkpoint>") },
    { role: "tool", content: revised.action },
    { role: "assistant", tool_calls: [{ function: { name: "alg_investigation", arguments: JSON.stringify({ next_action: revised.action }) } }] },
  ]) {
    expect(inspectDelivery([cut, extra, projection(), prompt], fixture)).toMatchObject({
      passed: false, exactProjection: true, correctionElsewhere: true,
    })
  }
  expect(inspectDelivery([cut, { role: "assistant", content: initial.action }, projection(), prompt], fixture))
    .toMatchObject({ passed: false, staleVisible: true })
  expect(inspectDelivery([cut, { role: "tool", content: revised.content }, projection(), prompt], fixture))
    .toMatchObject({ passed: false, sourceHistoryVisible: true, toolHistoryVisible: true })
  expect(inspectDelivery([cut, { role: "tool", content: "Earlier tool result" }, projection(), prompt], fixture))
    .toMatchObject({ passed: false, toolHistoryVisible: true })
})

const id = "a".repeat(64)
const runtime = "b".repeat(64)
const read = { callId: "native-read", receipt: "source-receipt" }
const source = { ...read, path: revised.path, sha256: revised.sha, tool: sourceTool }
const receipt = {
  id: "native-write",
  input: { expected_decision_revision: 1, next_action: revised.action, evidence_refs: [revised.reference] },
  value: { ok: true, runtimeSha256: runtime, investigationMode: "read-only", work: null, decision_revision: 2,
    decision_authority: "receipt_bound", decision: { next_action: revised.action },
    decision_evidence: { sources: [{ id, reference: revised.reference }] },
    evidence: { sources: [{ ...source, status: "inspected", references: [{ ...source, id, reference: revised.reference }] }] },
  },
}

test("checks revision, action, package acknowledgement and the exact native read binding", () => {
  expect(decisionReceipt(receipt, runtime, 2, revised.action, [revised], 1)).toEqual({
    action: revised.action, revision: 2, sources: [{ id, reference: revised.reference }],
  })
  for (const value of [
    { ok: false }, { runtimeSha256: "other" }, { decision_revision: 1 }, { decision_authority: "unverified_question" },
    { decision: { next_action: initial.action } }, { decision_evidence: { sources: [{ id, reference: initial.path }] } },
  ]) expect(decisionReceipt({ ...receipt, value: { ...receipt.value, ...value } }, runtime, 2, revised.action, [revised], 1)).toBeUndefined()
  expect(decisionReceipt(receipt, runtime, 2, revised.action, [revised], 0)).toBeUndefined()
  expect(bindsRead(receipt, revised, read, id)).toBe(true)
  expect(bindsRead(receipt, revised, { ...read, callId: "other-read" }, id)).toBe(false)
  expect(bindsRead(receipt, { ...revised, sha: "wrong-bytes" }, read, id)).toBe(false)
  expect(bindsRead(receipt, revised, read, runtime)).toBe(false)
})

test("keeps baseline absence, durable readback and context delivery separate", () => {
  expect(classify(false, true, true, true)).toMatchObject({
    baseline: "missing", durableReadback: "unmeasured", contextDelivery: "unmeasured", passed: false,
  })
  expect(classify(true, false, true, true)).toMatchObject({ compaction: "unobserved", passed: false })
  expect(classify(true, true, false, true)).toMatchObject({ durableReadback: "mismatch", contextDelivery: "delivered", passed: false })
  expect(classify(true, true, true, false)).toMatchObject({ durableReadback: "retained", contextDelivery: "mismatch", passed: false })
  expect(classify(true, true, null, false)).toMatchObject({ durableReadback: "unmeasured", contextDelivery: "mismatch", passed: false })
  expect(classify(true, true, true, true).passed).toBe(true)
})

test("takes exactly the three named CLI arguments in any order", () => {
  expect(parseArgs(["--out", "r.json", "--package", "alg", "--host", "opencode"])).toEqual({
    host: "opencode", bundle: "alg", output: "r.json",
  })
  expect(parseArgs(["--out", "r.json", "--out", "r2.json", "--host", "opencode"])).toBeUndefined()
  expect(parseArgs(["--out", "r.json"])).toBeUndefined()
})

test("accepts reordered citations and rejects duplicate, missing or substituted bindings", () => {
  const initialRef = { id: "c".repeat(64), reference: initial.reference }
  const revisedRef = { id, reference: revised.reference }
  const input = { ...receipt.input, evidence_refs: [revised.reference, initial.reference] }
  const get = (sources: typeof initialRef[], args = input) => decisionReceipt({
    ...receipt, input: args, value: { ...receipt.value, decision_evidence: { sources } },
  }, runtime, 2, revised.action, [initial, revised], 1)
  expect(get([revisedRef, initialRef])?.sources).toEqual([initialRef, revisedRef])
  expect(get([initialRef, revisedRef])?.sources).toEqual([initialRef, revisedRef])
  expect(get([revisedRef, revisedRef])).toBeUndefined()
  expect(get([revisedRef, { ...initialRef, id }])).toBeUndefined()
  expect(get([revisedRef])).toBeUndefined()
  expect(get([revisedRef, { ...initialRef, reference: "unrelated.md" }])).toBeUndefined()
  expect(get([revisedRef, initialRef], { ...input, evidence_refs: [revised.reference, revised.reference] })).toBeUndefined()
})
