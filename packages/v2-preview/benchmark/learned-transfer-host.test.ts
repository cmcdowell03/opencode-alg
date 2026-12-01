import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { hostVersion, type transcript } from "../acceptance/host.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { learnedTransferFacts } from "./learned-transfer-grade.ts"
import { learnedTransferActions, learnedTransferHistoryPath, learnedTransferNativeLimits, learnedTransferRequestMetrics,
  runLearnedTransferHost } from "./learned-transfer-host.ts"
import { scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { methodCandidate } from "./method-transfer-script.ts"
import type { RequestRow } from "./natural-long-metrics.ts"
import { limitsFor } from "./native-provider.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { fixtureProject } from "./turn-routing-host.ts"

const bundleSha256 = "b".repeat(64)
const methodDigest = "c".repeat(64)

test("ordered action receipts preserve provenance and sanitize rejected attempts", () => {
  const make = (id: string, input: object, result: object) => ({ type: "assistant", content: [{
    type: "tool", name: "alg_investigation", id, state: { status: "completed", input,
      content: [{ type: "text", text: JSON.stringify(result) }] },
  }] })
  const ok = { ok: true, runtimeSha256: bundleSha256 }
  const rows = [
    make("create", { action: "create" }, ok),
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
  expect(actions[1]).toMatchObject({ findingId: "fixture-finding", findingStatus: "supported" })
  expect(actions[2]).toMatchObject({ saveDigest: null, error: "UNVERIFIED_INVESTIGATION_RECEIPT" })
  expect(actions[3]).toMatchObject({ error: "METHOD_REQUIRES_SUPPORTED_FINDING" })
  expect(actions[4]).toMatchObject({ saveDigest: methodDigest, decisionKind: "fixture-method", findingId: "fixture-finding" })
  expect(JSON.stringify(actions)).not.toContain("fixture-private-body")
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
      ["graph_plain", "offered"], ["graph_plain", "already_claimed"],
    ])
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
