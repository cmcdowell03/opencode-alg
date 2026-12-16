import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { fixtureProject } from "./turn-routing-host.ts"
import { runLearnedTransferHost } from "./learned-transfer-host.ts"
import { factoryTransfer, learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { methodReminderHeader } from "../src/method-routing.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { wireToolObjects } from "./method-transfer-script.ts"
import { algTool } from "../acceptance/host.ts"
import { gradeLearnedMethod, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { projectCheckpoint } from "./learned-transfer-state.ts"
import { factoryFit } from "./decision-recovery-run.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { scriptedLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { verifiedProposal } from "./learned-transfer-run.ts"
import { nativeBody, startNativeObserver } from "./native-observer.ts"
import { lessonHeader } from "../src/post-answer.ts"

test("a lesson generation requires a real instruction, one text packet and no continuation state", () => {
  const system = {type: "message", role: "developer", content: lessonHeader + "\nReview one completed answer."}
  const user = {type: "message", role: "user", content: [{type: "input_text", text: "packet"}]}
  const read = (input: unknown[], extra = {}) => nativeBody(JSON.stringify({model: "fixture", stream: true,
    input, ...extra}), "fixture").lessonIsolated
  expect(read([system, user])).toBeTrue()
  expect(read([user], {instructions: system.content})).toBeTrue()
  expect(read([user, user])).toBeUndefined()
  expect(read([system, user, {type: "reasoning"}])).toBeFalse()
  expect(read([system, user], {conversation: "hidden"})).toBeFalse()
  expect(read([system, user], {previous_response_id: "hidden"})).toBeFalse()
  expect(read([system, {...user, content: [...user.content, {type: "input_image", image_url: "hidden"}]}])).toBeFalse()
})

test("native proposal accounting rejects tools, history, out-of-order and repeated calls", async () => {
  for (const mode of ["disabled", "early", "tools", "history", "ordinary", "once"]) {
    const observer = startNativeObserver({id: "fixture", profile: "learned-transfer-v1", stale: "", correction: "",
      skill: () => undefined, ...(mode !== "disabled" && {postAnswer: true}),
      classify: messages => ({role: "root", phase: messages[0]?.content === "proposal" ? "post-answer" : "final"})})
    try {
      observer.bindRoot("owner")
      const rpc = async (name: string, value: unknown) => {
        const response = await fetch(observer.setupOptions.endpoint + name, {method: "POST",
          headers: {authorization: "Bearer " + observer.setupOptions.key}, body: JSON.stringify(value)})
        await response.text()
        return response.status
      }
      const request = {sessionID: "owner", kind: "primary", bytes: 50, messages: [], tools: []}
      if (mode !== "early") {
        expect(await rpc("/begin", request)).toBe(200)
        expect(await rpc("/finish", {id: 1, terminal: {status: 200, bytes: 80,
          usage: {input: 10, output: 5, total: 15}}})).toBe(204)
      }
      const proposal = {...request, kind: "generate", tools: mode === "tools" ? ["inspect"] : [],
        messages: [{role: "user", content: mode === "ordinary" ? "other" : "proposal"},
          ...(mode === "history" ? [{role: "assistant", content: "private"}] : [])]}
      expect(await rpc("/begin", proposal)).toBe(mode === "once" ? 200 : 409)
      if (mode === "once") {
        expect(await rpc("/begin", request)).toBe(409)
        expect(observer.requests).toHaveLength(2)
      }
    } finally { observer.stop() }
  }
})

const binary = process.env.LEARNED_TRANSFER_TEST_HOST
test.skipIf(!binary)("installed owner learns only after a checked decision and transfers the idea without the old answer", async () => {
  const root = await mkdtemp(join(resolve("."), ".checked-lesson-"))
  try {
    const bundle = join(root, "bundle")
    expect(await Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle]).exited).toBe(0)
    const project = await fixtureProject(root)
    const candidate = { ...scriptedLearnedMethodCandidate, decisionKind: "revision-replay" }
    const answer = scriptedLearnedTransferAnswer(learningSource)
    const learned = await runLearnedTransferHost({binary: binary!, bundle, project, root: join(root, "learn"),
      arm: "alg-on", fixture: learningSource, decisionCompletion: true, decisionRecovery: true, postAnswerStudy: true,
      scripted: {checkedLesson: true, answer, respond(input) {
        if (input.phase !== "post-answer") return
        expect(input.tools).toEqual([])
        expect(input.messages.filter(m => m.role === "user")).toHaveLength(1)
        return {text: JSON.stringify({candidate, support: learningSource.sources.map((file, i) =>
          ({source: i+1, quote: file.content.split("\n")[1]}))})}
      }} })
    expect(learned.problem).toBeNull()
    const offers = learned.requests.filter(r => r.phase === "final" && r.investigationSchema?.actions?.includes("check_decision"))
    expect(offers.length).toBeGreaterThan(0)
    expect(offers.every(r => r.investigationSchema?.requiresProposal)).toBeTrue()
    expect(learned.checks).toBe(1)
    expect(learned.compaction.automaticCompleted).toBeGreaterThan(0)
    expect(learned.answer).toBe(answer)
    const memory = new MethodMemory({directory: project.directory, project: project.id, enabled: true})
    const proposal = await verifiedProposal(learned, project, memory, learningSource)
    expect(proposal?.digest).toBeTruthy()
    expect(await verifiedProposal({...learned, generations: []}, project, memory, learningSource)).toBeUndefined()
    expect(await verifiedProposal({...learned, answerId: "other"}, project, memory, learningSource)).toBeUndefined()
    expect(await verifiedProposal({...learned, reads: learned.reads.slice(1)}, project, memory, learningSource)).toBeUndefined()
    expect((await verifiedProposal({...learned, reads: [...learned.reads, ...learned.reads]}, project, memory, learningSource))?.digest)
      .toBe(proposal?.digest)
    const state = await projectCheckpoint(project.directory, join(root, "forks"))
    const frozen = await state.freezeQualified({project: project.id, qualified: [proposal!.digest]})
    expect(frozen.catalog?.status).toBe("matched")
    await state.archiveState("source")
    for (const arm of ["alg-off", "alg-on"] as const) {
      expect((await state.restore(arm))?.sha256).toBe(frozen.checkpoint?.sha256)
      const fresh = await runLearnedTransferHost({binary: binary!, bundle, project, root: join(root, arm),
        arm, fixture: factoryTransfer, decisionCompletion: true, decisionRecovery: true, postAnswerStudy: true,
        trace: {facts: learnedTransferFacts(factoryTransfer), learnedMethodDigests: [proposal!.digest]},
        scripted: {answer: scriptedLearnedTransferAnswer(factoryTransfer), respond(input) {
          expect(JSON.stringify(input.messages)).not.toContain("CW-317")
          return undefined
        }} })
      expect(fresh.problem).toBeNull()
      expect(fresh.sessionId).not.toBe(learned.sessionId)
      expect(fresh.checks).toBe(1)
      const visible = fresh.trace.availability.filter(row => row.phase === "final")
        .some(row => row.evidence?.frozenQualifiedReminderDigests.includes(proposal!.digest))
      expect(visible).toBe(arm === "alg-on")
      await state.archiveState(arm)
    }
  } finally { await rm(root, {recursive: true, force: true, maxRetries: 3}) }
}, 90_000)

test("the actual civic proposal fails the destination unit check, independent of the decision category", async () => {
  const fixture = await Bun.file(new URL("../evidence/post-answer-method.json", import.meta.url)).json()
  expect(factoryFit(fixture)).toBe("incompatible")
  const adapted = {decisionKind: "revision-replay", requiredRoles: [
    {name: "actionEvidence", unit: "signed lot release receipt"},
    {name: "applicableRule", unit: "effective particle limit"},
    {name: "eligibilityObservation", unit: "particle count"},
    {name: "governingSelector", unit: "collection time UTC"},
  ], applicability: "Use collection time and count to evaluate the limit.", counterexample: "Ingestion time cannot select the rule."}
  expect(factoryFit({...adapted, digest: sha256Json(adapted)})).toBe("applicable")
})

test.skipIf(!binary)("an installed independent proposal leaves the owner answer unchanged and persists a fresh-session idea", async () => {
  const root = await mkdtemp(join(resolve("."), ".lesson-"))
  try {
    const bundle = join(root, "bundle")
    expect(await Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle]).exited).toBe(0)
    const project = await fixtureProject(root)
    const answer = scriptedLearnedTransferAnswer(learningSource)
    let calls = 0
    const result = await runLearnedTransferHost({ binary: binary!, bundle, project, root, arm: "source",
      fixture: learningSource, postAnswerStudy: true,
      scripted: { answer, respond(input) {
        if (input.phase !== "post-answer") return
        calls++
        expect(input.tools).toEqual([])
        expect(input.messages.filter(m => m.role === "user")).toHaveLength(1)
        return { text: JSON.stringify({ candidate: scriptedLearnedMethodCandidate,
          support: learningSource.sources.map((r,i) => ({ source: i+1, quote: r.content.split("\n")[1] })) }) }
      } } })
    expect({ problem: result.problem, calls, status: result.proposal?.status }).toEqual({ problem: null, calls: 1, status: "saved" })
    expect(result.answer).toBe(answer)
    expect(result.actions).toHaveLength(0)
    expect(result.reads).toHaveLength(2)
    const memory = new MethodMemory({ directory: project.directory, project: project.id, enabled: true })
    expect((await memory.listCandidates()).map(c => c.digest)).toEqual([result.proposal!.method!])
    expect((await verifiedProposal(result, project, memory, learningSource))?.digest).toBe(result.proposal!.method!)
    expect(await verifiedProposal({...result, reads: result.reads.slice(1)}, project, memory, learningSource)).toBeUndefined()
    expect(await verifiedProposal({...result, answer: "changed"}, project, memory, learningSource)).toBeUndefined()
  } finally { await rm(root, {recursive: true, force: true, maxRetries: 3}) }
}, 60_000)

// Supplemental transport diagnostic only. Replay the exact untrusted projection
// from the Linux study in a new test project. No original session or live credit.
test.skipIf(!binary)("fresh hosts can discover and inspect the actual generated idea only on a matching decision", async () => {
  const root = await mkdtemp(join(resolve("."), ".lesson-replay-"))
  try {
    const bundle = join(root, "bundle")
    expect(await Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle]).exited).toBe(0)
    const project = await fixtureProject(root)
    const state = await projectCheckpoint(project.directory, join(root, "forks"))
    const memory = new MethodMemory({directory: project.directory, project: project.id, enabled: true})
    const fixture = await Bun.file(new URL("../evidence/post-answer-method.json", import.meta.url)).json()
    const {digest, ...idea} = fixture
    expect(gradeLearnedMethod(idea).passed).toBeTrue()
    const saved = await memory.saveCandidate(idea, {sessionId: "scripted-replay", findingId: "fixture",
      provenanceSha256: "a".repeat(64)})
    expect(saved?.digest).toBe(digest)
    const frozen = await state.freezeQualified({project: project.id, qualified: [digest]})
    expect(frozen.catalog?.status).toBe("matched")
    await state.archiveState("seed")
    const sessions = new Set<string>()
    for (const packet of [...learningTargets, factoryTransfer]) {
      const arms = packet === factoryTransfer ? ["build", "alg-off", "alg-on"] as const : ["alg-on"] as const
      for (const arm of arms) {
        const label = packet.id + "-" + arm
        const restored = await state.restore(arm)
        expect(restored?.sha256).toBe(arm === "build" ? undefined : frozen.checkpoint?.sha256)
        const details: unknown[] = []
        const requested = new Set<string>()
        const result = await runLearnedTransferHost({binary: binary!, bundle, project, root: join(root, label), arm,
          fixture: packet, postAnswerStudy: true,
          trace: {learnedMethodDigests: [digest], facts: learnedTransferFacts(packet)},
          scripted: {answer: "Diagnostic only", respond(input) {
            if (input.summary) return
            for (const row of wireToolObjects(input.messages)) {
              if (row.ok === true && row.method_digest && row.method) details.push(row.method)
            }
            if (requested.has(input.phase) || !input.actions.includes("method_status")) return
            // The requester only knows what the host exposed on this request.
            const frame = input.messages.flatMap(m => wireTextParts(m.content)).find(t => t.startsWith(methodReminderHeader))
            if (!frame) return
            const offered = JSON.parse(frame.slice(frame.indexOf("\n", methodReminderHeader.length) + 1))
            requested.add(input.phase)
            return {tool: algTool, args: {action: "method_status", method_digest: offered.digest}}
          }},
        })
        expect(result.problem).toBeNull()
        expect(result.sessionId).toBeTruthy()
        expect(sessions.has(result.sessionId!)).toBeFalse()
        sessions.add(result.sessionId!)
        const matching = arm === "alg-on" && packet === factoryTransfer
        expect(result.trace.method.frozenQualifiedReminderRequests > 0).toBe(matching)
        expect(result.actions.filter(a => a.accepted && a.action === "method_status")).toHaveLength(matching ? 2 : 0)
        expect(details.length > 0).toBe(matching)
        for (const method of details) expect(method).toEqual(fixture)
        if (matching) {
          expect(result.evidenceBearingAutoCut).toBeTrue()
          expect([...requested]).toEqual(["intake", "final"])
          const reminders = result.trace.availability.filter(r => r.evidence?.frozenQualifiedReminderDigests.includes(digest))
          expect(reminders.map(r => r.phase)).toEqual(["intake", "final"])
          expect(result.compaction.boundaries.some(cut => (cut.visibleBefore ?? 0) > 0 &&
            cut.subsequentRootRequestIds.includes(reminders[1]!.requestId))).toBeTrue()
        }
        await state.archiveState(label)
      }
    }
  } finally { await rm(root, {recursive: true, force: true, maxRetries: 3}) }
}, 120_000)
