import { expect, test } from "bun:test"
import { observeLearningDelivery } from "./learned-transfer-delivery.ts"
import { nativeBody } from "./native-observer.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { learningRequestHint } from "../src/learning-diagnostic.ts"
import { investigationSchema } from "./input-usage.ts"
import { verifiedLearningDelivery } from "./learned-transfer-run.ts"
import type { RequestRow } from "./natural-long-metrics.ts"
import type { Message } from "./transport.ts"

const receipt = {ok: true, runtimeSha256: "bundle", decision_revision: 1, learning_opportunity: {
  action: "record_finding", expected_decision_revision: 1, support: ["a"], guidance: "Optionally record_finding, then method_save.",
}}
const content = JSON.stringify(receipt)
const wire = {role: "tool", tool_call_id: "call-1", content}
const read = {callId: "read-1", messageId: "m1", path: "a"}
const completed = {status: "completed", input: {action: "create"}, content: [{type: "text", text: content}]}
const ownerMessage = {type: "assistant", agent: "build", id: "m1", content: [
  {type: "tool", id: "read-1", name: "sources_discovery_read", time: {completed: 98}, state: completed},
  {type: "tool", id: "call-1", name: "alg_investigation", time: {completed: 100}, state: completed},
]}
type Rows = Parameters<typeof observeLearningDelivery>[0]
const rows = [ownerMessage] as unknown as Rows
function request(id: number, start: number, extra: Partial<RequestRow> = {}): RequestRow {
  return {id, startedAtMs: start, finishedAtMs: start + 1, status: 200, kind: "ordinary", role: "root", phase: "final",
    stale: false, oldSummary: false, correction: false, skill: false, tools: [],
    investigationSchema: {bytes: 10, offersResult: false, offersDispatch: false, actions: ["record_finding"]}, ...extra}
}
const requests = [request(1, 0), request(2, 3, {kind: "summary"}), request(3, 4, {role: "checker"}), request(4, 5), request(5, 6)]
const check = (next: Message[], reqs = requests, digest = "bundle", reads = [read]) =>
  observeLearningDelivery(rows, reqs, new Map(reqs.map(r => [r.id, r.id === 4 ? next : [wire]])), reads, digest, 98)

test("counts an actionable receipt once on the next owner request with verified source support", () => {
  expect(check([wire])).toMatchObject({receipts: 1, wireRequests: 1, firstRequestId: 4, wireObserved: true,
    boundaries: [{action: "create", callId: "call-1", afterVerifiedRead: true, variant: "unknown", reason: "unknown"}],
    deliveries: [{action: "create", callId: "call-1", nextRequestId: 4, matched: true, actionable: true}]})
  for (const invalid of [[], [{...wire, role: "user"}], [{...wire, tool_call_id: "call-2"}],
    [{...wire, content: JSON.stringify({...receipt, decision_revision: 2})}]]) {
    expect(check(invalid)).toMatchObject({receipts: 1, wireRequests: 0, firstRequestId: null})
  }
  expect(check([wire], requests, "other").receipts).toBe(0)
  expect(check([wire], requests, "bundle", []).receipts).toBe(0)
  expect(check([wire], [...requests].reverse()).firstRequestId).toBe(4)
  expect(check([wire], requests.slice(0, 3)).deliveries[0]?.nextRequestId).toBeNull()
  expect(check([wire], requests.map(r => r.id === 4 ? {...r, status: 429} : r))).toMatchObject({wireRequests: 0, wireObserved: false})
  expect(check([wire], requests.map(r => r.id === 4 ? {...r, investigationSchema: null} : r)).deliveries[0])
    .toMatchObject({matched: true, actionable: false})
})

const result = {ok: true, runtimeSha256: "bundle", decision_revision: 1}

test("the request hint belongs to the ALG description in either provider format", () => {
  const tool = { name: "alg_investigation", description: "Native. " + learningRequestHint,
    parameters: { properties: { action: { enum: ["record_finding"] } } } }
  expect(investigationSchema([tool])?.postReadFindingHint).toBe(true)
  expect(investigationSchema([{ function: tool }])?.postReadFindingHint).toBe(true)
  expect(investigationSchema([{ ...tool, name: "read" }])).toBeNull()
  for (const description of [tool.description + " " + learningRequestHint, tool.description + " and more"]) {
    expect(investigationSchema([{...tool, description}])).toMatchObject({postReadFindingHint: true, malformedFindingHint: true})
  }
  expect(investigationSchema([{ ...tool, description: "Native.", parameters: {
    properties: { action: { enum: ["record_finding"], description: learningRequestHint } },
  } }])?.postReadFindingHint).toBe(false)
})

test("request-level delivery must follow a verified owner read with matching bytes and an actionable tool", () => {
  const support = { ...read, receipt: "source-receipt", sha256: sha256("real") }
  const output = { role: "tool", tool_call_id: read.callId, content: JSON.stringify({path: read.path, receipt: support.receipt, content: "real"}) }
  const row = request(2, 2)
  const next = { ...row, investigationSchema: { ...row.investigationSchema!, postReadFindingHint: true } }
  const sourceOnly = [{...ownerMessage, content: [ownerMessage.content[0]]}] as unknown as Rows
  function observe(message: Message, requestRow = next, transcript = sourceOnly, reads = [support]) {
    return observeLearningDelivery(transcript, [requestRow], new Map([[requestRow.id, [message]]]), reads, "bundle", 98)
  }
  const measured = observe(output)
  // A stale process time origin can place an actual post-read request before its source.
  expect(observeLearningDelivery(sourceOnly, [{ ...next, startedAtEpochMs: 100 }],
    new Map([[next.id, [output]]]), [support], "bundle", 20)).toEqual(measured)
  expect(observe(output, { ...next, startedAtEpochMs: 97 }).wireRequests).toBe(0)
  expect(measured).toMatchObject({receipts: 0, wireRequests: 1, firstRequestId: 2, requestOffers: [{requestId: 2, readCallId: read.callId}]})
  expect(verifiedLearningDelivery(measured)).toBe(true)
  expect(verifiedLearningDelivery({...measured, requestOffers: [{requestId: 1, readCallId: null}, ...measured.requestOffers]})).toBe(false)
  for (const failed of [
    observe({...output, role: "user"}), observe({...output, tool_call_id: "other"}), observe({...output, content: "{}"}),
    observe(output, next, rows, [{...support, sha256: sha256("stale")}]),
    observe(output, {...next, investigationSchema: {...next.investigationSchema, actions: ["status"]}}),
    observe(output, {...next, investigationSchema: {...next.investigationSchema, malformedFindingHint: true}}),
    observe(output, next, [ownerMessage, {type:"user", time:{created:99}}] as unknown as Rows),
  ]) {
    expect(failed.requestOffers).toEqual([{requestId: 2, readCallId: null}])
    expect(verifiedLearningDelivery(failed)).toBe(false)
  }
})

test("measures eligibility independently of offers and counts even invalid ALG result hints", () => {
  const laterRead = {...read, callId: "read-2", messageId: "m2", path: "b"}
  const reads = [read, laterRead].map(row => ({...row, receipt: row.callId, sha256: sha256("real")}))
  const outputs = reads.map(row => ({role: "tool", tool_call_id: row.callId,
    content: JSON.stringify({path: row.path, receipt: row.receipt, content: "real"})}))
  const [readPart, algPart] = ownerMessage.content
  const transcript = [
    {...ownerMessage, content: [
      readPart,
      {...algPart, state: {...completed, input: {action: "status"},
        content: [{type: "text", text: JSON.stringify({...result, learning_opportunity: null})}]}},
    ]},
    {...ownerMessage, id: laterRead.messageId, content: [{...readPart, id: laterRead.callId, time: {completed: 101}}]},
  ] as unknown as Rows
  const later = request(4, 5)
  const delayedHint = {...later, investigationSchema: {...later.investigationSchema!, postReadFindingHint: true}}
  const first = request(3, 2)
  const captured = new Map([[3, outputs.slice(0, 1)], [4, outputs]])
  expect(observeLearningDelivery(transcript, [first, delayedHint], captured, reads, "bundle", 98)).toMatchObject({
    firstEligibleRequestId: 3, firstRequestId: 4, wireRequests: 1, receipts: 0, receiptHints: 1,
    requestOffers: [{requestId: 4, readCallId: laterRead.callId}],
  })
  expect(observeLearningDelivery(transcript, [first, later], captured, reads, "bundle", 98)).toMatchObject({
    firstEligibleRequestId: 3, firstRequestId: null, requestOffers: [],
  })
})
const unknown = {variant: "unknown", reason: "unknown"} as const
function observeBoundary(action: string, reply: object, metadata?: unknown, reads = [read],
  message: Partial<typeof ownerMessage> = {}) {
  const readPart = ownerMessage.content[0]!
  const call = ownerMessage.content[1]!
  const state = {...completed, input: {action}, metadata, content: [{type: "text", text: JSON.stringify(reply)}]}
  const transcript = [{...ownerMessage, content: [readPart, {...call, state}], ...message}] as unknown as Rows
  return observeLearningDelivery(transcript, [], new Map(), reads, "bundle", 98)
}

test("records successful pinned boundaries with metadata or an explicit unknown", () => {
  for (const [action, variant, reason] of [
    ["create", "create", "methods_disabled"],
    ["status", "uninitialized", "no_investigation"],
    ["status", "routed_plain", "base_too_large"],
    ["status", "routed_snapshot", "status_variant"],
    ["status", "routed_finding", "status_variant"],
    ["status", "routed_synthesis", "status_variant"],
    ["status", "graph_plain", "no_support"],
    ["status", "graph_snapshot", "status_variant"],
    ["status", "detailed", "status_variant"],
    ["status", "evidence", "status_variant"],
    ["status", "legacy", "status_variant"],
  ] as const) {
    const algLearning = {variant, reason, extra: "discard"}
    expect(observeBoundary(action, result, {algLearning}).boundaries)
      .toEqual([{callId: "call-1", action, afterVerifiedRead: true, variant, reason}])
  }
  const algLearning = {variant: "create", reason: "methods_disabled"}
  expect(observeBoundary("create", {...result, algLearning, metadata: {algLearning}}).boundaries)
    .toEqual([{callId: "call-1", action: "create", afterVerifiedRead: true, ...unknown}])
  const metadata = {algLearning}
  expect(observeBoundary("create", {...result, ok: false}, metadata).boundaries).toEqual([])
  expect(observeBoundary("create", {...result, runtimeSha256: "other"}, metadata).boundaries).toEqual([])
  expect(observeBoundary("create", result, metadata, [read], {agent: "checker"}).boundaries).toEqual([])
  expect(observeBoundary("procedure", result, metadata).boundaries).toEqual([])
})

test("discards unknown and contradictory metadata while preserving attested hint metrics", () => {
  for (const [action, variant, reason, reply] of [
    ["status", "future", "status_variant", result],
    ["status", "graph_plain", "future", result],
    ["status", "create", "methods_disabled", result],
    ["create", "routed_plain", "methods_disabled", result],
    ["create", "create", "offered", result],
    ["create", "create", "offered", {...result, learning_opportunity: {}}],
    ["create", "create", "methods_disabled", receipt],
  ] as const) {
    expect(observeBoundary(action, reply, {algLearning: {variant, reason}}).boundaries[0]).toMatchObject(unknown)
  }
  const offered = {variant: "create", reason: "offered"}
  const metadata = {algLearning: offered}
  expect(observeBoundary("create", receipt, metadata)).toMatchObject({receipts: 1, supportedBoundaries: 1,
    boundaries: [{callId: "call-1", action: "create", afterVerifiedRead: true, ...offered}]})
  expect(observeBoundary("create", receipt, metadata, [{...read, messageId: "other"}]))
    .toMatchObject({receipts: 0, supportedBoundaries: 0,
      boundaries: [{callId: "call-1", action: "create", afterVerifiedRead: false, ...offered}]})
  expect(observeBoundary("create", receipt, {algLearning: {...offered, reason: "methods_disabled"}}).receipts).toBe(1)
})

test("the native adapter preserves a result's call ID solely on tool outputs", () => {
  const parsed = nativeBody(JSON.stringify({model: "fixture", stream: true, input: [
    {type: "function_call_output", call_id: "call-1", output: content},
    {type: "message", role: "user", call_id: "forged", content},
  ]}), "fixture")
  expect(parsed.messages).toEqual([wire, {role: "user", content}])
})
