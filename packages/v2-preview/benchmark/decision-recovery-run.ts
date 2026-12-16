import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { MethodMemory, type MethodProjection } from "../src/method-memory.ts"
import { applicability, methodTrialSchema } from "../src/method-trial.ts"
import { factoryTransfer as packet, type LearningCase } from "./learned-transfer-cases.ts"
import { decisionCases, decisionFacts, decisionGrade, qualificationAnswer, scopedCases } from "./decision-cases.ts"
import { WorkerJournal } from "../src/journal.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { runContainedPath } from "../../../src/store.ts"
import { gradeLearnedTransfer, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { learnedTransferNativeLimits as limits, runLearnedTransferHost } from "./learned-transfer-host.ts"
import { requireFrozen, transferProtocol, writeOnce } from "./learned-transfer-protocol.ts"
import { scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { projectCheckpoint } from "./learned-transfer-state.ts"
import { parseNativeAuthImport } from "./native-provider.ts"
import { fixtureProject } from "./turn-routing-host.ts"

const original = [
  {id: "references", arm: "alg-on", recover: false},
  {id: "recovery", arm: "alg-on", recover: true},
  {id: "build", arm: "build", recover: false},
  {id: "recovery-only", arm: "alg-off", recover: true},
] as const

const variants = {
  checked: {arm: "alg-on", recover: true, check: true},
  recovery: {arm: "alg-on", recover: true, check: false},
  build: {arm: "build", recover: false, check: false},
  cold: {arm: "alg-off", recover: true, check: true},
} as const
const orders = [
  ["checked", "recovery", "build", "cold"],
  ["recovery", "build", "checked"],
  ["build", "checked", "recovery"],
] as const
const comparison = decisionCases.flatMap((fixture, index) => orders[index]!.map(variant =>
  ({id: fixture.id + "-" + variant, fixture, ...variants[variant]})))
const scopedComparison = scopedCases.flatMap((fixture, index) =>
  ([["checked", "build", "cold"], ["build", "checked"], ["checked", "build"]] as const)[index]!
    .map(variant => ({id: fixture.id + "-" + variant, fixture, ...variants[variant]})))

// Offline applicability check with independent target metadata. Never install
// the method as a trusted trial or expose these mappings to either agent.
export function factoryFit(method: MethodProjection) {
  const units = {governingSelector: "collection time UTC", eligibilityObservation: "particle count",
    applicableRule: "effective particle limit", actionEvidence: "signed lot release receipt"}
  const roles = Object.keys(units).map(name => ({reference: "catalog.json#" + name, name, identity: "lot",
    basis: "rinse", join: "per-lot", clock: "collection", dependency: sha256("target-schema")}))
  const trial = methodTrialSchema.parse({version: 1, project: "offline", decisionKind: "revision-replay",
    methodDigest: method.digest, approvalSha256: sha256("offline-fixture"), tool: "catalog", policy: "sample-time", roles})
  return applicability(trial, method, roles.map(({reference, ...role}) => ({
    reference, kind: "json-row", tool: "catalog", data: {...role, id: role.name,
      decisionKind: trial.decisionKind, policy: trial.policy, counterexample: false, unit: units[role.name as keyof typeof units]},
  })))
}

type Receipt = Awaited<ReturnType<typeof runLearnedTransferHost>>
export function recoveryScore(receipt: Receipt, fixture?: LearningCase) {
  const rows = receipt.trace.availability
  const first = rows.find(r => r.phase === "final")
  const visible = first?.evidence?.facts
  return {
    problem: receipt.problem, grade: fixture ? decisionGrade(fixture, receipt.answer ?? "", receipt.reads)
      : gradeLearnedTransfer(packet, receipt.answer ?? "", receipt.reads),
    calls: receipt.metrics.calls, usage: receipt.metrics.usage, ordinary: rows.length,
    captured: rows.filter(r => r.evidence).length, cuts: receipt.compaction.automaticCompleted,
    afterCut: first?.summaryRequestId != null, expected: (fixture ? decisionFacts(fixture) : learnedTransferFacts(packet)).length,
    visible: visible?.filter(f => f.visible).length ?? null, restored: visible?.filter(f => f.recovery).length ?? null,
    pressureFrames: rows.filter(r => r.phase?.startsWith("pressure-") && r.evidence?.recoveryFrames).length,
    offered: rows.filter(r => r.evidence?.frozenQualifiedReminderDigests.length).map(r => r.phase),
    inspections: receipt.actions.filter(a => a.action === "method_status" && a.accepted).length,
    statusCalls: receipt.actions.filter(a => a.action === "status").length, repeatedReads: receipt.trace.reads?.repeated,
  }
}

const load = async (file: string) => JSON.parse(await readFile(file, "utf8"))

// Delivery credit requires three witnesses: tool receipt, isolated generation
// and owner idle receipt. The external oracle independently grades the answer.
export async function delivered(project: {id: string; directory: string}, receipt: Receipt, deliveryDigest?: string) {
  const check = receipt.actions.filter(row => row.action === "check_decision" && row.accepted).at(-1)
  if (!receipt.checks || !receipt.answer || !receipt.sessionId || !receipt.answerId ||
      check?.reviewOutcome !== "supports" || !check.attempt || !check.reviewDigest ||
      check.proposalSha256 !== sha256(receipt.answer) ||
      receipt.generations?.filter(g => g.attempt === check.attempt && g.proposalSha256 === check.proposalSha256).length !== 1) return false
  const {runId} = new WorkerJournal(project.directory, project.id, receipt.sessionId)
  const directory = runContainedPath(project.directory, runId, "decision-check")
  const files = await readdir(directory)
  for (const file of files.filter(name => /^[a-f0-9]{64}-delivery\.json$/.test(name))) {
    const output = await load(join(directory, file))
    if ((deliveryDigest && sha256Json(output) !== deliveryDigest) ||
        output.matched !== true || output.message !== sha256Json(receipt.answerId) ||
        output.answerSha256 !== check.proposalSha256 || output.proposalSha256 !== output.answerSha256) continue
    for (const slot of [1, 2]) {
      const name = file.slice(0, 64) + "-" + slot + "-review.json"
      if (!files.includes(name)) continue
      const verdict = await load(join(directory, name))
      if (check.attempt === verdict.attempt && check.reviewDigest === output.review && verdict.turn === output.turn &&
          sha256Json(verdict) === output.review && verdict.evidence === output.evidence &&
          verdict.outcome === "supports" && verdict.proposalSha256 === output.answerSha256) return true
    }
  }
  return false
}

async function main(args: string[]) {
  const {values: v} = parseArgs({args, options: {scoped: {type: "boolean"}, completion: {type: "boolean"}, mode: {type: "string"}, host: {type: "string"}, study: {type: "string"},
    package: {type: "string"}, model: {type: "string"}, "allow-model-calls": {type: "boolean"}, "auth-stdin": {type: "boolean"}}})
  assert.ok(v.study && v.host && v.package && v.model && (v.mode === "qualify" || v.mode === "live"))
  const live = v.mode === "live"
  assert.ok(!v.scoped || v.completion)
  const roster = v.completion ? (v.scoped ? scopedComparison : comparison) : original.map(row => ({...row, fixture: packet, check: false}))
  assert.ok(live ? v["allow-model-calls"] && v["auth-stdin"] : !v["allow-model-calls"] && !v["auth-stdin"])
  const authImport = live ? parseNativeAuthImport(await Bun.stdin.text()) : undefined
  const study = resolve(v.study), destination = join(study, v.mode), freeze = join(study, "freeze.json")
  const binary = await realpath(v.host), bundle = await realpath(v.package)
  const scratch = await mkdtemp(join(tmpdir(), "alg-recovery-"))
  try {
    const {digest, ...idea} = await load(join(import.meta.dir, "../evidence/post-answer-method.json"))
    assert.equal(digest, "142f02e42448183855a78af6c77ef8bb0856628ccbcbd9ea7bf20e34815c0c94")
    const version = await hostVersion(binary, join(scratch, "version"))
    async function identity(model: string) {
      const base = await transferProtocol(binary, bundle, version, model, limits, "post-answer")
      return {format: v.scoped ? "turn-scope-v1" : v.completion ? "decision-v1" : "recovery-v1", roster: v.completion ?
          roster.map(({fixture, ...row}) => ({...row, packet: sha256(JSON.stringify(fixture))})) : original,
        model, limits, digest, ...(!v.completion && { packet: sha256(JSON.stringify(packet)) }),
        runtime: base.runtime, harness: base.harnessSha256, lock: base.packageLock, bun: Bun.version,
        protocol: await fileDigest(join(import.meta.dir, v.completion ? "decision-completion.md" : "decision-recovery.md"))}
    }
    const plan = await identity(v.model)
    const qualification = join(study, "qualify/report.json")
    if (live) await requireFrozen(freeze, {plan, qualification: await fileDigest(qualification)})
    else await mkdir(study, {mode: 0o700})
    await mkdir(destination, {mode: 0o700})
    await writeOnce(join(destination, "plan.json"), plan)
    const project = await fixtureProject(scratch)
    const state = await projectCheckpoint(project.directory, join(scratch, "forks"), v.completion ? join(destination, "state") : undefined)
    const memory = new MethodMemory({directory: project.directory, project: project.id, enabled: true})
    const method = await memory.saveCandidate(idea, {sessionId: "replay", findingId: "fixture", provenanceSha256: sha256("fixture")})
    assert.ok(method?.digest === digest)
    const {checkpoint, catalog} = await state.freezeQualified({project: project.id, qualified: [digest]})
    assert.ok(checkpoint && catalog?.status === "matched")
    await state.archiveState("seed")
    const results = []
    const seen = new Set<string>()
    for (const {id, arm, recover, fixture, check} of roster) {
      const restored = await state.restore(arm)
      assert.equal(restored?.sha256 ?? null, arm === "build" ? null : checkpoint.sha256)
      await writeOnce(join(destination, id + ".issued.json"), {id, restored})
      const receipt = await runLearnedTransferHost({
        binary, bundle, project, root: join(scratch, id), fixture, arm, postAnswerStudy: true, decisionRecovery: recover,
        ...(check && {decisionCompletion: true}), ...(v.completion && {decisionFormat: true}),
        trace: {facts: v.completion ? decisionFacts(fixture) : learnedTransferFacts(packet), learnedMethodDigests: [digest]},
        ...(live ? {model: v.model, authImport, onNativeReceipt: row => appendFile(join(destination, "usage.jsonl"),
          JSON.stringify({id, ...row}) + "\n", {mode: 0o600, flush: true})} : {scripted: {answer: v.completion ? qualificationAnswer(fixture) : scriptedLearnedTransferAnswer(packet)}}),
      })
      const file = join(destination, id + ".json")
      await writeOnce(file, receipt)
      const score = recoveryScore(receipt, v.completion ? fixture : undefined)
      const verified = check && await delivered(project, receipt)
      const row = {id, ...score, receipt: await fileDigest(file), ...(v.completion && {
        verified, checks: receipt.checks ?? 0, reviews: receipt.actions.filter(a => a.action === "check_decision").map(a => a.reviewOutcome ?? a.error),
        completed: !!receipt.answer && score.grade.checks.outputShape && !receipt.problem,
      })}
      results.push(row)
      if (v.completion) console.log(JSON.stringify([id, score.problem, score.grade.passed, row.checks, verified, score.calls]))
      await state.archiveState(id)
      if (!receipt.sessionId || seen.has(receipt.sessionId)) throw new Error("RECOVERY_SESSION_UNVERIFIED")
      seen.add(receipt.sessionId)
      if (!live) {
        assert.ok(!score.problem && score.grade.passed && score.afterCut && score.captured === score.ordinary, JSON.stringify(score))
        assert.equal(score.restored, recover ? score.expected : 0)
        if (!v.completion) assert.equal(score.offered.includes("final"), arm === "alg-on")
        else {
          assert.equal(verified, check, "Expected exact reviewed answer for " + id)
          assert.equal(receipt.checks ?? 0, check ? 1 : 0)
          if (arm !== "alg-on") assert.equal(score.offered.length, 0)
          if (v.scoped && arm === "alg-on" && fixture === scopedCases[0]) assert.ok(score.offered.includes("final"))
        }
      }
      assert.equal(score.pressureFrames, 0)
      if (receipt.problem && receipt.problem !== "NATIVE_PROVIDER_CALL_BUDGET") break
    }
    assert.deepEqual(await identity(v.model), plan)
    const report = {live, ...(!v.completion && {trial: factoryFit(method)}), results}
    await writeOnce(join(destination, "report.json"), report)
    if (!live) await writeOnce(freeze, {plan, qualification: await fileDigest(qualification)})
    console.log(JSON.stringify({live, trial: report.trial, rows: results.map(r => [r.id, r.problem, r.grade.passed, r.visible, r.restored])}))
  } finally { await rm(scratch, {recursive: true, force: true}) }
}

if (import.meta.main) await main(process.argv.slice(2))
