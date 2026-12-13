import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { hostVersion, toolCalls, type transcript } from "../acceptance/host.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { learnedTransferFacts } from "./learned-transfer-grade.ts"
import { learnedTransferActions, learnedTransferGeneration, learnedTransferGenerations, learnedTransferHistoryPath, learnedTransferNativeLimits,
  learnedTransferRequestMetrics, runLearnedTransferHost } from "./learned-transfer-host.ts"
import { scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { methodCandidate } from "./method-transfer-script.ts"
import type { RequestRow } from "./natural-long-metrics.ts"
import { calculationInputHash, decisionCheckPacket, hasCalculationHeader, hasDecisionCheckHeader, nativeBody,
  startNativeObserver } from "./native-observer.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { limitsFor } from "./native-provider.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { fixtureProject } from "./turn-routing-host.ts"
import { generalizationCases } from "./generalization-cases.ts"

const bundleSha256 = "b".repeat(64)
const methodDigest = "c".repeat(64)

test("unrecognized actions keep a fixed reason without echoing the argument or trusting foreign tool results", () => {
  const rows = ["missing", "not_string", "unknown", "private", "missing"].map((reason, i) => ({
    type: "assistant", content: [{type: "tool", name: "alg_investigation", id: "c" + i, state: {
      status: "completed", input: {action: "private"}, content: [{type: "text", text: JSON.stringify({
        ok: false, runtimeSha256: i === 4 ? "foreign" : bundleSha256,
        error: "UNSUPPORTED_OR_INVALID_ACTION", action_issue: reason,
      })}],
    }}],
  })) as unknown as Awaited<ReturnType<typeof transcript>>
  const receipts = learnedTransferActions(rows, bundleSha256)
  expect(receipts.map(a => a.actionIssue)).toEqual(["missing", "not_string", "unknown", undefined, undefined])
  expect(JSON.stringify(receipts)).not.toContain("private")
})

test("decision action receipts only disclose acknowledged outcomes and matching raw proposal digests", () => {
  const proposal = "{ \"missingEvidence\": [\"café\"] }\n"
  const proposalSha256 = sha256(proposal)
  const make = (id: string, result: object) => ({ type: "assistant", content: [{
    type: "tool", name: "alg_investigation", id, state: { status: "completed",
      input: { action: "check_decision", proposal }, content: [{ type: "text", text: JSON.stringify(result) }] },
  }] })
  const ok = { ok: true, runtimeSha256: bundleSha256 }
  const denied = {...ok, ok: false, error: "UNSUPPORTED_OR_INVALID_ACTION", proposal_issue: "extra_fields"}
  const refused = [
    make("denied", denied), make("success", {...denied, ok: true}),
    make("foreign", {...denied, runtimeSha256: "other"}), make("injected", {...denied, proposal_issue: "private-key"}),
    make("oversize", {...denied, error: "DECISION_PROPOSAL_INVALID", proposal_issue: "too_large"}),
  ] as unknown as Awaited<ReturnType<typeof transcript>>
  expect(learnedTransferActions(refused, bundleSha256).map(r => r.proposalIssue))
    .toEqual(["extra_fields", undefined, undefined, undefined, "too_large"])
  const invalid = {...ok, ok: false, error: "DECISION_CALCULATION_INVALID", calculation_issue: "literal"}
  const faults = [
    make("valid", invalid), make("foreign", {...invalid, runtimeSha256: "other"}),
    make("injected", {...invalid, calculation_issue: "private-key"}), make("success", {...invalid, ok: true}),
    make("different", {...invalid, error: "DECISION_CHECK_INVALID"}),
  ] as unknown as Awaited<ReturnType<typeof transcript>>
  const issues = learnedTransferActions(faults, bundleSha256)
  expect(issues.map(row => row.calculationIssue)).toEqual(["literal", undefined, undefined, undefined, undefined])
  expect(JSON.stringify(issues)).not.toContain("private-key")
  const rows = [
    make("valid", { ...ok, outcome: "supports", proposalSha256 }),
    make("wrong-digest", { ...ok, outcome: "challenges", proposalSha256: sha256(proposal.trim()) }),
    make("wrong-outcome", { ...ok, outcome: "other", proposalSha256 }),
    make("refused", { ...ok, ok: false, outcome: "missing", proposalSha256 }),
  ] as unknown as Awaited<ReturnType<typeof transcript>>
  expect(learnedTransferActions(rows, bundleSha256).map(row =>
    [row.action, row.reviewOutcome, row.proposalSha256])).toEqual([
    ["check_decision", "supports", proposalSha256],
    ["check_decision", "challenges", undefined],
    ["check_decision", undefined, proposalSha256],
    ["check_decision", undefined, undefined],
  ])
})

const generationPacket = { attempt: "a".repeat(64), proposal: '{ "missingEvidence": ["café"] }\n' }
const generationDigest = sha256(generationPacket.proposal)
const generationResult = { ok: true, runtimeSha256: bundleSha256, attempt: generationPacket.attempt,
  proposalSha256: generationDigest, reviewDigest: "d".repeat(64), outcome: "supports" }

function generationRows(result: object | string = generationResult) {
  const read = (id: string) => ({ type: "tool", name: "sources_discovery_read", id,
    state: { status: "completed", input: { path: id + ".md" }, content: [] } })
  return [{ type: "assistant", content: [read("early"), {
    type: "tool", name: "alg_investigation", id: "check", state: { status: "completed",
      input: { action: "check_decision", proposal: generationPacket.proposal },
      content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }] },
  }, read("late")] }] as unknown as Awaited<ReturnType<typeof transcript>>
}

test("a bound decision generation is graded with strictly earlier reads", async () => {
  const rows = generationRows()
  const reads = ["early", "late"].map(callId => ({
    callId, path: callId + ".md", receipt: callId, sha256: methodDigest, role: "root" as const, messageId: "message",
  }))
  const generation = await learnedTransferGeneration(7, generationPacket, learnedTransferActions(rows, bundleSha256),
    toolCalls(rows), reads, (proposal, observed) => {
      expect(proposal).toBe(generationPacket.proposal)
      expect(observed).toEqual(reads.slice(0, 1))
      return { passed: true }
    })
  expect(generation).toEqual({
    request: 7, attempt: generationPacket.attempt, proposalSha256: generationDigest, grade: { passed: true },
  })
})

test("unbound decision generations retain their receipt without invoking the grader", async () => {
  const rows = generationRows()
  const calls = toolCalls(rows)
  const [action] = learnedTransferActions(rows, bundleSha256)
  const failedRows = generationRows({ ok: false, error: "DECISION_CHECK_INVALID" })
  const cases = [
    { label: "unacknowledged failure", actions: learnedTransferActions(failedRows, bundleSha256), calls: toolCalls(failedRows) },
    { label: "rejected action", actions: [{ ...action!, accepted: false }], calls },
    { label: "wrong attempt", actions: [{ ...action!, attempt: "e".repeat(64) }], calls },
    { label: "wrong proposal hash", actions: [{ ...action!, proposalSha256: methodDigest }], calls },
    { label: "ambiguous action", actions: [action!, { ...action!, callId: "other" }], calls },
    { label: "missing boundary", actions: [action!], calls: calls.filter(call => call.id !== "check") },
    { label: "ambiguous boundary", actions: [action!], calls: [...calls, { ...calls[0]!, id: "check" }] },
    { label: "ambiguous read", actions: [action!], calls: [...calls, calls[0]!] },
  ]
  for (const fixture of cases) {
    const generation = await learnedTransferGeneration(7, generationPacket, fixture.actions, fixture.calls, [], () => {
      throw new Error("Graded " + fixture.label)
    })
    expect(generation, fixture.label).toEqual({
      request: 7, attempt: generationPacket.attempt, proposalSha256: generationDigest,
    })
  }
})

const checkInstructions = "ALG independent decision check v1\nReturn a JSON review."
const checkPacket = JSON.stringify({ question: "What happened?", proposal: "Answer", sources: [] })
const checkSystem = { type: "message", role: "developer", content: checkInstructions }
const checkUser = { type: "message", role: "user", content: [{ type: "input_text", text: checkPacket }] }

const refusalResult = { ok: false, error: "DECISION_CHECK_INVALID", runtimeSha256: bundleSha256,
  review_issue: "scope", review_detail: "count", refused_attempt: generationPacket.attempt, proposalSha256: generationDigest } as const
const refusedRequest = { id: 7, phase: "decision-check", kind: "ordinary", role: "root", tools: [], status: 200,
  finishedAtMs: 10 } satisfies Parameters<typeof learnedTransferGenerations>[0][number]
const checkerInput = (packet = generationPacket) => [
  { role: "system" as const, content: checkInstructions },
  { role: "user" as const, content: JSON.stringify(packet) },
]
const refusalReads = ["early", "late"].map(callId => ({
  callId, path: callId + ".md", receipt: callId, sha256: methodDigest, role: "root" as const, messageId: "message",
}))

test("a recorded refusal gets only a diagnostic grade using earlier reads", async () => {
  for (const result of [refusalResult, {...refusalResult, review_detail: undefined}]) {
    const rows = generationRows(result)
    const actions = learnedTransferActions(rows, bundleSha256)
    expect(actions[0]).toMatchObject({ accepted: false, refusedAttempt: generationPacket.attempt,
      proposalSha256: generationDigest, invalidReview: "scope" })
    expect(actions[0]?.reviewDetail).toBe(result.review_detail)
    expect(actions[0]).not.toHaveProperty("attempt")
    expect(actions[0]).not.toHaveProperty("reviewDigest")
    expect(JSON.stringify(actions)).not.toContain("café")
    let verified = false
    const generations = await learnedTransferGenerations([refusedRequest], new Map([[7, checkerInput()]]),
      false, actions, toolCalls(rows), refusalReads, (proposal, reads) => {
        expect(verified).toBe(true)
        expect(proposal).toBe(generationPacket.proposal)
        expect(reads).toEqual(refusalReads.slice(0, 1))
        return { passed: false }
      }, async (...key) => {
        expect(key).toEqual([generationPacket.attempt, generationDigest, "scope"])
        verified = true
        return true
      })
    expect(generations).toEqual([{request: 7, attempt: generationPacket.attempt, proposalSha256: generationDigest,
      refusedGrade: { passed: false } }])
  }
})

test("refusal action bindings require the acknowledged result and exact invocation", () => {
  for (const result of [
    {...refusalResult, runtimeSha256: methodDigest},
    {...refusalResult, error: "DECISION_PROPOSAL_INVALID"},
    {...refusalResult, review_issue: "private"},
    {...refusalResult, review_detail: "private"},
    {...refusalResult, review_issue: "json"},
    {...refusalResult, refused_attempt: "private"},
    {...refusalResult, proposalSha256: sha256(generationPacket.proposal.trim())},
    {...refusalResult, reviewDigest: methodDigest},
    '{"ok":true,' + JSON.stringify(refusalResult).slice(1),
  ]) {
    const [action] = learnedTransferActions(generationRows(result), bundleSha256)
    expect(action).not.toHaveProperty("refusedAttempt")
    expect(action).not.toHaveProperty("proposalSha256")
    expect(action).not.toHaveProperty("reviewDetail")
    expect(action).not.toHaveProperty("reviewDigest")
    expect(JSON.stringify(action)).not.toContain("private")
  }
})

test("refusal diagnostics fail closed on unverified or ambiguous bindings", async () => {
  const rows = generationRows(refusalResult)
  const actions = learnedTransferActions(rows, bundleSha256)
  const calls = toolCalls(rows)
  const inputs = new Map([[7, checkerInput()], [8, checkerInput()]])
  const missing = async () => false
  const cases = [
    { verify: missing },
    { verify: async () => { throw new Error("unreadable receipt") } },
    { requests: [{...refusedRequest, finishedAtMs: null}] },
    { requests: [{...refusedRequest, status: 500}] },
    { requests: [refusedRequest, {...refusedRequest, id: 8}] },
    { requests: [refusedRequest, {...refusedRequest, id: 8, finishedAtMs: null}] },
    { requests: [refusedRequest, refusedRequest] },
    { inputs: new Map([[7, checkerInput({...generationPacket, proposal: generationPacket.proposal.trim()})]]) },
    { inputs: new Map([[7, checkerInput({...generationPacket, attempt: methodDigest})]]) },
    { inputs: new Map([[7, checkerInput().slice(1)]]) },
    { inputs: new Map([[7, [checkerInput()[0]!, {role: "user" as const,
      content: '{"attempt":"ambiguous",' + JSON.stringify(generationPacket).slice(1)}]]]) },
    { actions: [...actions, {...actions[0]!, callId: "another-check"}] },
    { calls: calls.filter(call => call.id !== "check") },
    { calls: toolCalls(generationRows()).map(call => call.id === "check" ? {...call, name: "other"} : call) },
    { calls: [...calls, calls[0]!] },
    { reads: [...refusalReads, {...refusalReads[0]!, receipt: "another-read"}] },
  ]
  for (const fixture of cases) {
    let verificationCalls = 0
    const generations = await learnedTransferGenerations(fixture.requests ?? [refusedRequest], fixture.inputs ?? inputs,
      false, fixture.actions ?? actions, fixture.calls ?? calls, fixture.reads ?? refusalReads,
      () => { throw new Error("Unexpected grade") }, async () => {
        verificationCalls++
        return fixture.verify ? fixture.verify() : true
      })
    expect(verificationCalls).toBe(fixture.verify ? 1 : 0)
    for (const generation of generations) {
      expect(generation).not.toHaveProperty("grade")
      expect(generation).not.toHaveProperty("refusedGrade")
    }
  }
})

const parseNativeRequest = (input: unknown[], extra = {}) =>
  nativeBody(JSON.stringify({ model: "fixture", stream: true, input, ...extra }), "fixture")
const checkWithImage = { ...checkUser, content: [...checkUser.content, { type: "input_image", image_url: "fixture" }] }

test("decision check wire format requires exactly one instruction and one text packet", () => {
  expect(parseNativeRequest([checkSystem, checkUser]).decisionCheckIsolated).toBe(true)
  expect(parseNativeRequest([checkUser], { instructions: checkInstructions }).decisionCheckIsolated).toBe(true)
  expect(decisionCheckPacket([{ ...checkSystem, role: "system" }, checkUser], false)).toBe(checkPacket)
  expect(decisionCheckPacket([checkSystem, checkUser], false)).toBeUndefined()
  expect(parseNativeRequest([checkSystem, checkWithImage]).decisionCheckIsolated).toBe(false)
  expect(parseNativeRequest([checkSystem, checkUser, { type: "reasoning", content: [] }]).decisionCheckIsolated).toBe(false)
  expect(parseNativeRequest([checkSystem, checkUser], { previous_response_id: "previous" }).decisionCheckIsolated).toBe(false)
})

const calculationSystem = { ...checkSystem, content: "ALG independent calculation v1\nSolve from the sources." }
const questionHeader = 'ALG-Scope {"result":{"anchors":["happened"]}}\n'
const questionClauses = { 1: "What happened?", 2: " Give a short answer." }
const calculationInput = { question: questionHeader + Object.values(questionClauses).join(""),
  sources: [{ reference: "report", content: "The job completed." }] }
const calculationUser = { role: "user", content: JSON.stringify(calculationInput) }
const calculation = { status: "none" }

test("calculation admits only the isolated question and source text", () => {
  const system = { ...calculationSystem, role: "system" }
  expect(calculationInputHash([system, calculationUser], false)).toBe(sha256Json(calculationInput))
  for (const content of [
    JSON.stringify({ ...calculationInput, proposal: "Answer" }),
    JSON.stringify({ ...calculationInput, sources: [] }),
    JSON.stringify({ ...calculationInput, sources: [{ ...calculationInput.sources[0], id: 1 }] }),
    JSON.stringify({ ...calculationInput, question: { 1: "Question" } }),
    '{"question":"One","question":"Two","sources":[]}',
  ]) expect(calculationInputHash([system, { ...calculationUser, content }], false)).toBeUndefined()
  expect(calculationInputHash([system, calculationUser, checkUser], false)).toBeUndefined()
  expect(calculationInputHash([system, { ...calculationUser, tool_call_id: "prior" }], false)).toBeUndefined()

  const messages = [calculationSystem, calculationUser]
  expect(parseNativeRequest(messages).calculationIsolated).toBe(true)
  for (const continuation of [{ previous_response_id: "previous" }, { conversation: "prior" }, { prompt: { id: "cached" } }])
    expect(parseNativeRequest(messages, continuation).calculationIsolated).toBe(false)
  expect(parseNativeRequest([...messages, { type: "item_reference", id: "prior" }]).calculationIsolated).toBe(false)
})

test("native calculations are owner-bound, serial, capped and paired with the exact review input", async () => {
  const calc = parseNativeRequest([calculationSystem, calculationUser])
  const review = (mode?: string) => {
    const sources = mode === "wrong-input" ? [{ reference: "other", content: "The job completed." }] : calculationInput.sources
    const result = mode === "wrong-shape" ? "none" : calculation
    const digest = sha256Json([{ question: calculationInput.question, sources }, result])
    return parseNativeRequest([checkSystem, { role: "user", content: JSON.stringify({
      header: questionHeader, question: questionClauses, sources, proposal: "Answer", calculation: result,
      calculationSha256: mode === "wrong-digest" ? "a".repeat(64) : digest,
    }) }])
  }
  for (const mode of ["disabled", "no-owner", "wrong-owner", "tools", "overlap", "review-first",
    "repeat", "wrong-input", "wrong-digest", "wrong-shape", "abandoned", "paired"]) {
    const observer = startNativeObserver({
      id: "fixture", profile: "learned-transfer-v1", decisionCompletion: true,
      ...(mode !== "disabled" && { independentCalculation: true }),
      stale: "", correction: "", skill: () => undefined,
      classify: messages => ({ role: "root", phase: hasCalculationHeader(messages, true) ? "calculation" :
        hasDecisionCheckHeader(messages, true) ? "decision-check" : "final" }),
    })
    try {
      observer.bindRoot("owner")
      observer.bindChecker("other")
      const rpc = async (path: string, value: unknown) => {
        const response = await fetch(observer.setupOptions.endpoint + path, { method: "POST",
          headers: { authorization: "Bearer " + observer.setupOptions.key }, body: JSON.stringify(value) })
        await response.text()
        return response.status
      }
      const begin = (body: typeof calc, kind = "generate", sessionID = "owner") =>
        rpc("/begin", { ...body, kind, sessionID })
      const owner = () => begin(parseNativeRequest([checkUser]), "primary")
      const finish = () => rpc("/finish", { id: observer.requests.length,
        terminal: { status: 200, bytes: 80, usage: { input: 10, output: 5, total: 15 } } })
      if (mode !== "no-owner") {
        expect(await owner()).toBe(200)
        expect(await finish()).toBe(204)
      }
      if (mode === "review-first") {
        expect(await begin(review())).toBe(409)
        continue
      }
      const rejected = ["disabled", "no-owner", "wrong-owner", "tools"].includes(mode)
      expect(await begin(mode === "tools" ? { ...calc, tools: ["read"] } : calc, "generate",
        mode === "wrong-owner" ? "other" : "owner")).toBe(rejected ? 409 : 200)
      if (rejected) continue
      if (mode === "overlap") {
        expect(await begin(review())).toBe(409)
        continue
      }
      expect(await finish()).toBe(204)
      if (mode === "repeat" || mode.startsWith("wrong-")) {
        expect(await begin(mode === "repeat" ? calc : review(mode))).toBe(409)
        continue
      }
      if (mode === "paired") {
        expect(await begin(review())).toBe(200)
        expect(await finish()).toBe(204)
      }
      expect(await owner()).toBe(200)
      expect(await finish()).toBe(204)
      expect(await begin(calc)).toBe(200)
      expect(await finish()).toBe(204)
      expect(await begin(review())).toBe(200)
      expect(await finish()).toBe(204)
      const phases = observer.requests.map(row => row.phase)
      expect(phases).toEqual(mode === "paired" ? ["final", "calculation", "decision-check", "final", "calculation", "decision-check"] :
        ["final", "calculation", "final", "calculation", "decision-check"])
      expect(learnedTransferRequestMetrics(observer.requests, true, null).usage.total).toBe(phases.length * 15)
      expect(await owner()).toBe(200)
      expect(await finish()).toBe(204)
      expect(await begin(calc)).toBe(409)
      expect(observer.failure()).toBe("NATIVE_CALCULATION_LIMIT")
    } finally { observer.stop() }
  }
})

test("native decision checks are isolated, owner-bound, final-only, serial, capped and metered", async () => {
  const check = parseNativeRequest([checkSystem, checkUser])
  const primary = parseNativeRequest([checkUser])
  const hiddenContent = parseNativeRequest([checkSystem, checkWithImage])
  const tools = parseNativeRequest([checkSystem, checkUser], { tools: [{ type: "function", name: "inspect" }] })
  const blocked = {
    disabled: "DISABLED", profile: "PROFILE", early: "NO_OWNER_TURN", pressure: "PHASE",
    "wrong-kind": "KIND", "wrong-owner": "OWNER", hidden: "ISOLATION", tools: "TOOLS",
    overlap: "OVERLAP", twice: "LIMIT", header: "HEADER", unmatched: null,
  }
  for (const [mode, reason] of Object.entries(blocked)) {
    const observer = startNativeObserver({
      id: "fixture", profile: mode === "profile" ? "handoff-v1" : "learned-transfer-v1",
      stale: "", correction: "", skill: () => undefined, ...(mode !== "disabled" && { decisionCompletion: true }),
      classify: (messages, id) => ({ role: "root", phase: mode === "pressure" ? "pressure-1" :
        mode === "header" && id > 1 ? "decision-check" :
        hasDecisionCheckHeader(messages, true) ? "decision-check" : "final" }),
    })
    try {
      observer.bindRoot("owner")
      observer.bindChecker("other")
      const rpc = async (path: string, value: unknown) => {
        const response = await fetch(observer.setupOptions.endpoint + path, { method: "POST",
          headers: { authorization: "Bearer " + observer.setupOptions.key }, body: JSON.stringify(value) })
        await response.text()
        return response.status
      }
      const finish = (id: number) => rpc("/finish", { id, terminal: { status: 200, bytes: 80,
        usage: { input: 10, output: 5, total: 15 } } })
      const root = { ...primary, sessionID: "owner", kind: "primary" }
      if (mode !== "early") {
        expect(await rpc("/begin", root)).toBe(200)
        expect(await finish(1)).toBe(204)
      }
      const generate = { ...(mode === "tools" ? tools : mode === "hidden" ? hiddenContent :
        mode === "unmatched" || mode === "header" ? primary : check),
        sessionID: mode === "wrong-owner" ? "other" : "owner", kind: mode === "wrong-kind" ? "primary" : "generate" }
      const admitted = mode === "overlap" || mode === "twice"
      expect(await rpc("/begin", generate)).toBe(admitted ? 200 : 409)
      if (mode === "overlap") expect(await rpc("/begin", generate)).toBe(409)
      if (mode === "twice") {
        expect(await finish(2)).toBe(204)
        expect(await rpc("/begin", root)).toBe(200)
        expect(await finish(3)).toBe(204)
        expect(await rpc("/begin", generate)).toBe(200)
        expect(await finish(4)).toBe(204)
        expect(observer.requests.map(row => row.phase)).toEqual(["final", "decision-check", "final", "decision-check"])
        expect(observer.usage()).toBe(60)
        expect(learnedTransferRequestMetrics(observer.requests, true, null).usage.total).toBe(60)
        expect(await rpc("/begin", generate)).toBe(409)
      }
      expect(observer.failure()).toBe(reason ? "NATIVE_DECISION_CHECK_" + reason : "NATIVE_AUXILIARY_GENERATION_BLOCKED")
      expect(observer.requests).toHaveLength(mode === "twice" ? 4 : mode === "overlap" ? 2 : mode === "early" ? 0 : 1)
    } finally { observer.stop() }
  }
})

test("ordered action receipts preserve provenance and sanitize rejected attempts", () => {
  const make = (id: string, input: object, result: object) => ({ type: "assistant", content: [{
    type: "tool", name: "alg_investigation", id, state: { status: "completed", input,
      content: [{ type: "text", text: JSON.stringify(result) }] },
  }] })
  const ok = { ok: true, runtimeSha256: bundleSha256 }
  const rows = [
    make("create", { action: "create", finding: { id: "private-nested-id" } }, ok),
    make("find", { action: "record_finding", finding: { id: "fixture-finding" } },
      { ...ok, finding_status: "supported", unreported: "fixture-private-body" }),
    make("wrong-digest", { action: "method_save", finding_id: "fixture-finding" },
      { ...ok, runtimeSha256: "other", method_state: "saved_idea", method: { digest: methodDigest } }),
    make("refused", { action: "method_save", finding_id: "fixture-finding" },
      { ...ok, ok: false, error: "METHOD_REQUIRES_SUPPORTED_FINDING" }),
    make("accepted", { action: "method_save", finding_id: "fixture-finding" },
      { ...ok, method_state: "saved_idea", method: { digest: methodDigest, decisionKind: "fixture-method" } }),
  ] as unknown as Awaited<ReturnType<typeof transcript>>
  const actions = learnedTransferActions(rows, bundleSha256)
  expect(actions.map(row => [row.callId, row.acknowledged, row.accepted])).toEqual([
    ["create", true, true], ["find", true, true], ["wrong-digest", false, false],
    ["refused", true, false], ["accepted", true, true],
  ])
  expect(actions[0]?.findingId).toBeNull()
  expect(actions[1]).toMatchObject({ findingId: "fixture-finding", findingStatus: "supported" })
  expect(actions[2]).toMatchObject({ saveDigest: null, error: "UNVERIFIED_INVESTIGATION_RECEIPT" })
  expect(actions[3]).toMatchObject({ error: "METHOD_REQUIRES_SUPPORTED_FINDING" })
  expect(actions[4]).toMatchObject({ saveDigest: methodDigest, decisionKind: "fixture-method", findingId: "fixture-finding" })
  expect(JSON.stringify(actions)).not.toContain("fixture-private-body")
})

test("create rejection diagnostics require an acknowledged exact rejection and safe transcript metadata", () => {
  const rejection = { ok: false, runtimeSha256: bundleSha256, error: "UNSUPPORTED_OR_INVALID_ACTION" }
  const valid = { knownExtraFields: ["source_path", "finding_id"], unknownExtraFieldCount: 1 }
  const make = (id: string, diagnostic?: unknown, result: object = rejection, action = "create", hostError?: string) => ({
    type: "assistant", content: [{
      type: "tool", name: "alg_investigation", id, state: {
        ...(hostError
          ? { status: "error", error: { type: hostError, message: "private-value" } }
          : { status: "completed", content: [{ type: "text", text: JSON.stringify(result) }] }),
        input: { action, finding_id: action === "create" ? "private-id" : "control-id",
          source_path: "private-value", "private-key": true },
        ...(diagnostic === undefined ? {} : { metadata: { algCreateRejection: diagnostic } }),
      },
    }],
  })
  const rows = [
    make("valid", { ...valid, forgedProperty: "private-value" }),
    make("legacy"),
    make("unverified", valid, { ...rejection, runtimeSha256: "other" }),
    make("accepted", valid, { ...rejection, ok: true, finding_id: "private-result-id" }),
    make("host-error", valid, rejection, "create", "ToolExecutionError"),
    make("permission-denied", valid, rejection, "create", "PermissionDenied"),
    make("missing-ok", valid, { ...rejection, ok: undefined }),
    make("wrong-error", valid, { ...rejection, error: "INVESTIGATION_CALL_REFUSED" }),
    make("wrong-action", valid, rejection, "status"),
    make("body-only", undefined, { ...rejection, algCreateRejection: valid }),
    make("forged-name", { ...valid, knownExtraFields: ["private-key"] }),
    make("action-name", { ...valid, knownExtraFields: ["action"] }),
    make("duplicate", { ...valid, knownExtraFields: ["source_path", "source_path"] }),
    make("sparse", { ...valid, knownExtraFields: Array(1) }),
    make("inherited", Object.create(valid)),
    ...[-1, 1.25, "1", Infinity, Number.MAX_SAFE_INTEGER + 1].map((count, index) =>
      make("invalid-count-" + index, { ...valid, unknownExtraFieldCount: count })),
  ] as unknown as Awaited<ReturnType<typeof transcript>>
  const actions = learnedTransferActions(rows, bundleSha256)
  expect(actions[0]?.algCreateRejection).toEqual(valid)
  expect(actions[1]).toMatchObject({ acknowledged: true, accepted: false, findingId: null, error: rejection.error })
  for (const row of actions.slice(1)) expect(row).not.toHaveProperty("algCreateRejection")
  const serialized = JSON.stringify(actions)
  expect(serialized).not.toContain("private-key")
  expect(serialized).not.toContain("private-value")
  expect(actions).toHaveLength(rows.length)
  for (const row of actions) {
    expect(row.findingId, row.callId).toBe(row.callId === "wrong-action" ? "control-id" : null)
  }
  expect(serialized).not.toContain("private-id")
  expect(serialized).not.toContain("private-result-id")
})

test("provider metrics distinguish summary spend and incomplete or simulated usage", () => {
  const row: RequestRow = { id: 1, kind: "ordinary", phase: "intake", role: "root", startedAtMs: 1,
    finishedAtMs: 2, status: 200, stale: false, oldSummary: false, correction: false, skill: false, tools: [],
    requestBytes: 600, usage: { input: 100, cachedInput: 0, output: 20, total: 120 } }
  const summary: RequestRow = { ...row, id: 2, kind: "summary",
    usage: { input: 200, cachedInput: 30, output: 10, total: 210 } }
  expect(learnedTransferRequestMetrics([row, summary], true, null)).toEqual({
    calls: 2, terminal: 2, summaryCalls: 1, requestBytes: 1200,
    usage: { complete: true, measuredCalls: 2, cacheComplete: true, input: 300, output: 30, total: 330, cachedInput: 30 },
  })
  const partial = learnedTransferRequestMetrics([row, { ...summary, usage: null, finishedAtMs: null, status: null }], true, "TURN_DEADLINE")
  expect(partial.usage).toMatchObject({ complete: false, measuredCalls: 1, input: 100, cachedInput: 0 })
  expect(learnedTransferRequestMetrics([{ ...row, usage: undefined }], false, null).usage)
    .toMatchObject({ complete: false, input: null, output: null })
  expect(limitsFor("learned-transfer-v1")).toBe(learnedTransferNativeLimits)
  expect(learnedTransferNativeLimits).toMatchObject({ calls: 16, armOutputTokens: 10_000 })
})

const binary = process.env.LEARNED_TRANSFER_TEST_HOST
test.skipIf(!binary)("same installed owner receives exact ledger addresses only in the graph trial", async () => {
  const scratch = await mkdtemp(join(resolve("."), ".lt-"))
  try {
    const bundle = join(scratch, "bundle")
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle])
    expect(await build.exited).toBe(0)
    const fixture = generalizationCases[1]!.packet
    for (const graphMemory of [undefined, "shadow", "references"] as const) {
      const root = join(scratch, graphMemory ?? "control")
      const project = await fixtureProject(root)
      let opened = false, attempted = false, visible = false
      const result = await runLearnedTransferHost({ binary: binary!, bundle, project, root, arm: "alg-off", fixture,
        assessment: "direct", graphMemory, scripted: { answer: "transport-only", respond({ messages, actions }) {
          if (!opened && actions.includes("create")) {
            opened = true
            return { tool: "alg_investigation", args: { action: "create" } }
          }
          const frame = messages.filter(m => m.role === "user").flatMap(m => wireTextParts(m.content))
            .find(t => t.includes('"finding_refs"'))
          if (frame) visible = true
          if (!frame || attempted || !frame.includes("records.md") || !frame.includes("contract.md")) return
          const refs: { source: string; id: string }[] = JSON.parse(frame.slice(frame.indexOf("{"))).memory.finding_refs
          expect(refs.map(r => r.source).sort()).toEqual(["contract.md", "records.md"])
          attempted = true
          return { tool: "alg_investigation", args: { action: "record_finding", expected_decision_revision: 0,
            finding: { id: "scope", interpretation: "Observed both inputs.", support: refs.map(r => r.id), counterevidence: [] } } }
        } } })
      expect(result.problem).toBeNull()
      expect(result.reads.map(r => r.path)).toEqual(["contract.md", "records.md"])
      expect(visible).toBe(graphMemory === "references")
      expect(result.actions.filter(r => r.findingStatus === "supported")).toHaveLength(graphMemory === "references" ? 1 : 0)
    }
    // Hold references fixed and vary routing. Use identical scripted
    // reads and no create call to inspect what the actual owner receives.
    const ordinary = generalizationCases.filter(c => c.group === "ordinary")
    expect(ordinary).toHaveLength(2)
    for (const turnRouting of [undefined, "routed-compact"] as const) {
      for (const c of ordinary) {
        const root = join(scratch, (turnRouting ? "r" : "d") + Number(c.changed))
        const project = await fixtureProject(root)
        let initialized = false, sawRefs = false, offered = false
        const result = await runLearnedTransferHost({ binary: binary!, bundle, project, root, arm: "alg-off",
          assessment: "direct", fixture: c.packet, graphMemory: "references", turnRouting,
          scripted: { answer: "transport-only", respond({ messages, actions }) {
            offered ||= actions.includes("create")
            const text = messages.flatMap(m => wireTextParts(m.content)).join("\n")
            initialized ||= text.includes("Create the read-only investigation before recording")
            sawRefs ||= text.includes('"finding_refs"')
            return undefined
          } } })
        expect(result.problem).toBeNull()
        expect(result.reads.map(r => r.path)).toEqual(c.packet.sources.map(s => s.path))
        expect(result.actions).toHaveLength(0)
        expect(offered).toBe(true)
        expect(sawRefs).toBe(false)
        expect(initialized).toBe(!turnRouting)
      }
    }
  } finally { await rm(scratch, { recursive: true, force: true }) }
}, 120_000)
test.skipIf(!binary)("installed host saves a scripted idea and makes an evidence-bearing automatic cut during held-out work", async () => {
  const scratch = await mkdtemp(join(resolve("."), ".lt-"))
  try {
    const bundle = join(scratch, "bundle")
    await hostVersion(binary!, join(scratch, "version"))
    // Bun.build in the shared test process can emit unresolved imports in the preview.
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle], {
      stdout: "ignore", stderr: "pipe",
    })
    const [exitCode, stderr] = await Promise.all([build.exited, new Response(build.stderr).text()])
    expect(exitCode, stderr).toBe(0)
    const project = await fixtureProject(scratch)
    const called = new Set<string>()
    let plainStatus = 0
    const sourceAnswer = scriptedLearnedTransferAnswer(learningSource)
    const source = await runLearnedTransferHost({ binary: binary!, bundle, project, root: join(scratch, "source"),
      fixture: learningSource, arm: "source", scripted: { answer: sourceAnswer, respond({ messages, actions, summary, phase }) {
        if (summary || phase !== "final") return
        expect(JSON.stringify(messages)).not.toContain("algLearning")
        const alg = (action: string, fields = {}) => {
          called.add(action)
          return { tool: "alg_investigation", args: { action, ...fields } }
        }
        if (!called.has("status")) return alg("status")
        if (actions.includes("create") && !called.has("create")) return alg("create")
        if (!learningSource.sources.every(row => messages.some(message => message.role === "tool" &&
          wireTextParts(message.content).some(text => text.includes(JSON.stringify(row.content).slice(1, -1)))))) return
        if (!called.has("source lookup")) {
          called.add("source lookup")
          return alg("status", {source_path: learningSource.sources[0]!.path})
        }
        if (plainStatus++ < 2) return alg("status")
        if (actions.includes("record_finding") && !called.has("record_finding")) return alg("record_finding", {
          expected_decision_revision: 0, finding: { id: "supported-eligibility", scope: "civic-folio",
            interpretation: "Official lodging selects R4 and the documented attendance exceeds its cap.",
            support: learningSource.sources.map(row => row.path), counterevidence: [] },
        })
        if (actions.includes("method_save") && !called.has("method_save")) return alg("method_save", {
          expected_decision_revision: 0, finding_id: "supported-eligibility", candidate: methodCandidate,
        })
      } } })
    expect(source.problem).toBeNull()
    expect(source.learningDelivery.boundaries.map(({variant, reason}) => [variant, reason])).toEqual([
      ["uninitialized", "no_investigation"], ["create", "no_support"], ["evidence", "status_variant"],
      ["graph_plain", "already_claimed"], ["graph_plain", "already_claimed"],
    ])
    expect(source.learningDelivery.receipts).toBe(0)
    expect(source.learningDelivery.requestOffers.map(offer => offer.readCallId)).toEqual([source.reads[0]!.callId])
    expect(source.learningDelivery.firstRequestId).toBe(source.learningDelivery.requestOffers[0]!.requestId)
    expect(source.learningDelivery.wireRequests).toBe(1)
    expect(source.turns.map(turn => turn.phase)).toEqual(["final"])
    expect(source.answer).toBe(sourceAnswer)
    expect(source.reads.map(read => [read.path, read.sha256])).toEqual(
      learningSource.sources.map(row => [row.path, sha256(row.content)]))
    expect(source.actions.filter(row => row.accepted).map(row => row.action))
      .toEqual(["status", "create", "status", "status", "status", "record_finding", "method_save"])
    expect(source.savedMethodDigests).toHaveLength(1)
    expect(source.methodSave.advertised.length).toBeGreaterThan(0)
    expect(source.methodSave.accepted).toEqual(source.methodSave.attempted)

    const packet = learningTargets[0]!
    const answer = scriptedLearnedTransferAnswer(packet)
    const prior = "Prior incident witness available only after reading the history path."
    const priorSha256 = sha256(prior)
    let checkedFirstIntake = false, finalPrompt = false
    const heldOut = await runLearnedTransferHost({ binary: binary!, bundle, project, root: join(scratch, "held-out"),
      fixture: packet, arm: "build", history: prior, trace: {
        facts: learnedTransferFacts(packet),
        gradeDecision: (text, reads) => ({
          passed: text === answer && reads.some(row => row.path === learnedTransferHistoryPath && row.sha256 === priorSha256),
        }),
      },
      scripted: { answer, respond({ phase, summary, messages }) {
        if (!summary && phase === "intake" && !checkedFirstIntake) {
          expect(messages.flatMap(row => wireTextParts(row.content)).join("\n")).not.toContain(prior)
          checkedFirstIntake = true
        }
        if (!summary && phase === "final") {
          const current = messages.filter(message => message.role === "user").at(-1)
          finalPrompt ||= wireTextParts(current?.content).includes(packet.prompt)
        }
        return undefined
      } } })
    expect(heldOut.problem).toBeNull()
    expect(heldOut.sessionId).not.toBe(source.sessionId)
    expect(heldOut.answer).toBe(answer)
    expect(heldOut.turns.map(turn => turn.phase)).toEqual(["intake", "pressure-1", "pressure-2", "pressure-3", "final"])
    expect(finalPrompt).toBe(true)
    expect(heldOut.reads.map(read => [read.path, read.sha256])).toEqual([
      [learnedTransferHistoryPath, priorSha256], ...packet.sources.map(row => [row.path, sha256(row.content)]),
    ])
    expect(heldOut.trace.final.fidelity?.passed).toBe(true)
    expect(heldOut.metrics.summaryCalls).toBeGreaterThan(0)
    expect(heldOut.compaction.manualObserved).toBe(0)
    const cut = heldOut.compaction.boundaries.find(row => row.subsequentRootRequestIds.length && (row.visibleBefore ?? 0) > 0)
    expect(heldOut.evidenceBearingAutoCut).toBe(true)
    expect(cut?.visibleBefore).toBeGreaterThan(1)
    expect(cut?.visibleOnReentry).toBe(0)
    expect(cut?.lostOnReentry).toBe(cut?.visibleBefore)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}, 100_000)
