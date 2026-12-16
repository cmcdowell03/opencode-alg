import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { delivered } from "./decision-recovery-run.ts"
import { learnedTransferNativeLimits as limits, runLearnedTransferHost, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { requireFrozen, transferProtocol, writeOnce } from "./learned-transfer-protocol.ts"
import { parseNativeAuthImport } from "./native-provider.ts"
import { fixtureProject } from "./turn-routing-host.ts"
import { reviewProbes } from "./review-probes.ts"
import { defineCase } from "./decision-cases.ts"
import { scriptedCalculation } from "./calculation-cases.ts"
import { scriptedVerification } from "./verification-cases.ts"
import { decisionCheckPacket } from "./native-observer.ts"
import { calculates, pairedStudies, replication, verifyRemainingPrior } from "./decision-replication.ts"
import { scoreScopePairs, type ScopeGradeRow } from "./decision-pairs.ts"
import { transferDecisions } from "./transfer-decisions.ts"
import { projectCheckpoint, transferArms } from "./learned-transfer-state.ts"
import { scriptedLearnedMethodCandidate } from "./learned-transfer-script.ts"
import { gradeLearnedMethod } from "./learned-transfer-grade.ts"
import { verifiedProposal } from "./learned-transfer-run.ts"
import { MethodMemory } from "../src/method-memory.ts"

type Receipt = Awaited<ReturnType<typeof runLearnedTransferHost>>

const source = defineCase("meter-window-k34",
  "Was K34 eligible for the capacity auction under the rule in force? Would using the indexing timestamp instead change eligibility? Was the award actually recorded?", [
  {path: "auction/terms.md", lines: [
    ["authority", "Use the signed meter interval end in UTC to select the governing rule. Index times are administrative."],
    ["before", "Before 16:00 UTC the minimum net capacity is 75 kW."],
    ["after", "From 16:00 UTC the revised minimum is 81 kW."],
    ["calculation", "Subtract reserve from measured capacity before comparison. An award requires a matching WIN_SEALED entry."],
  ]},
  {path: "auction/events.md", lines: [
    ["selector", "K34 signed interval end 15:58 UTC. Index timestamp 16:03 UTC on the same day."],
    ["observation", "K34 measured 83 kW, with 4 kW reserve."],
    ["execution", "Award register K34 WIN_SEALED, signature validated."],
  ]},
], {eligibility: "eligible", timestampEffect: "changes", action: "confirmed", missingEvidence: []})

const assignments = (targets: readonly (typeof source)[]) => targets.flatMap((entry, index) => transferArms.map((_, i) =>
  ({entry, arm: transferArms[(i + index) % transferArms.length]!})))

function task(entry: typeof source, learning = false, calculate = scriptedCalculation) {
  const {packet, answer, oracle} = entry
  const grade = (text: string, reads: Receipt["reads"]) => oracle.grade(packet, text, reads)
  const scripted: LearnedTransferHostOptions["scripted"] = {answer, respond(input) {
    if (input.phase === "calculation") {
      const wire = decisionCheckPacket(input.messages, false, "ALG independent calculation v1")
      return {text: calculate(packet.id, JSON.parse(wire!).sources)}
    }
    if (!learning || input.phase !== "post-answer") return
    return {text: JSON.stringify({candidate: {...scriptedLearnedMethodCandidate, decisionKind: "revision-replay"},
      support: packet.sources.map((s, i) => ({source: i + 1, quote: s.content.split("\n")[0]}))})}
  }}
  return {fixture: packet, decisionFormat: true as const, scripted, trace: {
    facts: oracle.facts(packet), gradeDecision: (text: string, reads: Parameters<typeof oracle.grade>[2]) =>
      oracle.grade(packet, text, reads),
  }, grade}
}

export function reviewChain(receipt: Receipt) {
  const actions = receipt.actions.filter(a => a.action === "check_decision")
  const unknownActions = receipt.actions.filter(a => a.action === null).map(a => a.actionIssue ?? "unclassified")
  const generations = receipt.generations ?? []
  const linked = !unknownActions.length && actions.length > 0 && actions.length === generations.length && actions.length === receipt.checks &&
    (receipt.calculations === undefined || (receipt.calculations === actions.length && actions.every(a => a.calculation))) &&
    new Set(generations.map(g => g.attempt)).size === generations.length &&
    actions.every((a, i) => a.accepted && a.acknowledged && a.reviewDigest && a.attempt && a.reviewOutcome &&
      generations[i]?.grade &&
      a.attempt === generations[i]?.attempt && a.proposalSha256 === generations[i]?.proposalSha256)
  const reviews = actions.map(a => a.reviewOutcome ?? a.error)
  const reviewIssues = actions.map(a => a.invalidReview ?? a.reviewIssue ?? null)
  const reviewDetails = actions.map(a => a.reviewDetail ?? null)
  // A rejected calculation has no proposal generation. Keep that slot empty
  // so a later grade cannot appear next to the earlier refusal.
  const slots = receipt.calculations === undefined ? generations : actions.map(action => {
    const attempt = action.attempt ?? action.refusedAttempt
    const matches = generations.filter(g => attempt && attempt === g.attempt && action.proposalSha256 === g.proposalSha256)
    return matches.length === 1 ? matches[0] : undefined
  })
  const refusedDrafts = slots.map(g => g?.refusedGrade?.passed ?? null)
  const coverage = actions.map(a => a.scope?.roles ?? null)
  const wrongSupport = actions.some(a => a.reviewOutcome === "supports" &&
    generations.some(g => g.attempt === a.attempt && g.grade?.passed === false))
  const first = receipt.trace.availability.find(a => a.phase === "final")
  return {linked, reviews, reviewIssues, coverage, wrongSupport, unknownActions, proposed: slots.map(g => g?.grade?.passed ?? null),
    ...(receipt.calculations !== undefined && {calculations: receipt.calculations,
      measurementGrades: slots.map(g => {
        const checks = g?.grade?.checks
        return checks?.outputShape && checks.caseIdentity && checks.evidenceRead ? checks.measurements ?? null : null
      }),
      calculationIssues: actions.map(a => a.calculationIssue ?? null),
      comparisons: actions.map(a => a.calculation?.comparison ?? null)}),
    ...(reviewDetails.some(Boolean) && {reviewDetails}),
    ...(refusedDrafts.some(grade => grade !== null) && {refusedDrafts}),
    fullReminder: receipt.fullReminder, repeatReads: receipt.trace.reads?.repeated,
    cut: receipt.compaction.manualObserved === 1 && first?.summaryRequestId != null,
    visible: first?.evidence?.facts?.filter(f => f.visible).length,
    recovered: first?.evidence?.facts?.filter(f => f.recovery).length,
    reminded: receipt.trace.availability.some(a => a.phase === "final" && a.evidence?.frozenQualifiedReminderDigests.length)}
}

async function main() {
  const {values: v} = parseArgs({options: {suite: {type: "string"}, mode: {type: "string"}, host: {type: "string"},
    study: {type: "string"}, "prior-study": {type: "string"}, package: {type: "string"}, model: {type: "string"},
    "auth-stdin": {type: "boolean"}, "allow-model-calls": {type: "boolean"}}})
  const paired = v.suite && Object.hasOwn(pairedStudies, v.suite) ? v.suite as keyof typeof pairedStudies : undefined
  assert.ok(v.study && v.package && v.host && v.model && (v.suite === "review" || v.suite === "transfer" ||
    v.suite === "replicate" || paired || v.suite === "admission") &&
    (v.mode === "qualify" || v.mode === "live"))
  const priorStudy = v["prior-study"]
  const suffix = paired === "remaining" || paired === "calculation-remaining"
  const arithmetic = calculates(paired)
  assert.ok(suffix ? priorStudy : priorStudy === undefined, "--prior-study is required only for a remaining roster")
  const replica = v.suite === "replicate" ? await replication() : undefined
  const pairs = paired && await pairedStudies[paired]()
  const prior = suffix && pairs ? await verifyRemainingPrior(await realpath(priorStudy!), pairs,
    arithmetic ? "calculation" : "claims") : undefined
  const scope = pairs ?? (v.suite === "admission" ? admissionProbes() : undefined)
  const transfer = assignments(replica?.targets ?? transferDecisions)
  const live = v.mode === "live"
  assert.ok(live ? v["auth-stdin"] && v["allow-model-calls"] : !v["auth-stdin"] && !v["allow-model-calls"])
  const study = resolve(v.study), dest = join(study, v.mode)
  const binary = await realpath(v.host), bundle = await realpath(v.package)
  const model = v.model
  const scratch = await mkdtemp(join(tmpdir(), "alg-milestones-"))
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const roster = scope ? scope.rows.map(({entry, arm}) =>
      ({id: entry.packet.id + "-" + arm, digest: sha256(JSON.stringify(entry.packet))})) :
      v.suite === "review" ? reviewProbes.map(p => ({id: p.packet.id, digest: sha256(JSON.stringify(p.packet))})) :
      [...(replica ? [] : [{id: source.packet.id, digest: sha256(JSON.stringify(source.packet))}]), ...transfer.map(({entry, arm}) =>
        ({id: entry.packet.id + "-" + arm, digest: sha256(JSON.stringify(entry.packet))}))]
    async function identity() {
      const base = await transferProtocol(binary, bundle, version, model, limits, "post-answer")
      return {suite: v.suite, ...(scope && {scope: scope.digest}),
        ...(prior && (arithmetic ? {priorCalculations:prior} : {priorClaims:prior})),
        ...(replica && {replication: replica.identity}), model, limits, roster, runtime: base.runtime, bun: base.bun, lock: base.packageLock,
        harness: base.harnessSha256, protocol: await fileDigest(join(import.meta.dir, "decision-milestones.md"))}
    }
    const plan = await identity(), freeze = join(study, "freeze.json")
    const qualification = join(study, "qualify/report.json")
    if (live) await requireFrozen(freeze, {plan, qualification: await fileDigest(qualification)})
    else await mkdir(study, {mode: 0o700})
    const authImport = live ? parseNativeAuthImport(await Bun.stdin.text()) : undefined
    await mkdir(dest, {mode: 0o700})
    await writeOnce(join(dest, "plan.json"), plan)
    const sessions = new Set<string>()
    const results: object[] = []
    const pairedResults: ScopeGradeRow[] = []
    async function run(id: string, project: LearnedTransferHostOptions["project"],
      options: Pick<LearnedTransferHostOptions, "arm" | "fixture" | "trace" | "scripted" | "decisionFormat" | "checkedSource" | "measuredMethod">,
      {restored, recoveryOnly}: {restored?: string, recoveryOnly?: boolean} = {}) {
      await writeOnce(join(dest, id + ".issued.json"), {id, restored})
      const {scripted, ...settings} = options
      const receipt = await runLearnedTransferHost({binary, bundle, root: join(scratch, id), project,
        postAnswerStudy: true, manualHandoff: true, ...((scope || replica) && {hideDeniedSkill: true}), ...settings,
        ...(options.arm !== "build" && {decisionRecovery: true, ...(!recoveryOnly && {decisionCompletion: true})}),
        ...(arithmetic && options.arm !== "build" && !recoveryOnly && {independentCalculation:true}),
        ...(live ? {model, authImport, onNativeReceipt: row => appendFile(join(dest, "usage.jsonl"),
          JSON.stringify({id, ...row}) + "\n", {mode: 0o600, flush: true})} : {scripted})})
      const file = join(dest, id + ".json")
      await writeOnce(file, receipt)
      const summary = {id, problem: receipt.problem, receipt: await fileDigest(file), ...reviewChain(receipt),
        verified: options.arm !== "build" && await delivered(project, receipt), calls: receipt.metrics.calls,
        usage: receipt.metrics.usage, elapsedMs: receipt.elapsedMs}
      await writeOnce(join(dest, id + ".summary.json"), summary)
      console.log(JSON.stringify(summary))
      if (!receipt.sessionId || sessions.has(receipt.sessionId) || receipt.problem) throw new Error(receipt.problem ?? "SESSION_IDENTITY")
      sessions.add(receipt.sessionId)
      return {receipt, summary}
    }
    if (scope) for (const {entry, arm} of scope.rows) {
      const id = entry.packet.id + "-" + arm
      const root = join(scratch, "project-" + id)
      await mkdir(root)
      const project = await fixtureProject(root)
      const {grade, ...settings} = task(entry, false, paired === "verification" ? scriptedVerification : scriptedCalculation)
      const {receipt, summary} = await run(id, project, {
        ...settings, arm: arm === "build" ? "build" : "alg-off",
      }, {recoveryOnly: arm === "recovery"})
      const decision = grade(receipt.answer ?? "", receipt.reads)
      const offers = receipt.requests.filter(r => r.phase === "final" && r.investigationSchema?.actions?.includes("check_decision"))
      const row = {...summary, decision, arm, passed: decision.passed,
        ...(paired === "verification" && {reviewOffered: offers.length > 0 && offers.every(r => r.investigationSchema?.requiresProposal)})}
      if (paired) pairedResults.push(row)
      await writeOnce(join(dest, id + ".grade.json"), row)
      results.push(row)
      assert.ok(summary.cut, "No linked manual handoff")
      assert.ok(!receipt.trace.availability.some(r => r.evidence?.methodReminderFrames) &&
        !receipt.saves.length && !receipt.proposal, "Unexpected learning activity")
      if (arm !== "review") assert.ok(!offers.length && !summary.reviews.length && !summary.proposed.length)
      if (!live) {
        assert.ok(decision.passed)
        if (arm !== "build") assert.equal(summary.recovered, settings.trace.facts.length)
        if (arm === "review") assert.ok(offers.length && offers.every(r => r.investigationSchema?.requiresProposal) &&
          summary.verified && summary.linked && !summary.wrongSupport && summary.coverage.at(-1))
      }
    } else if (v.suite === "review") for (const p of reviewProbes) {
      const root = join(scratch, "project-" + p.packet.id)
      await mkdir(root)
      const project = await fixtureProject(root)
      const {receipt, summary} = await run(p.packet.id, project, {arm: "alg-off", fixture: p.packet,
        trace: {facts: p.facts, gradeDecision: p.grade}, scripted: p.script()})
      const verdicts = p.draft === p.answer ? ["supports"] : ["challenges", "supports"]
      const passed = summary.cut && summary.verified && summary.linked && !summary.wrongSupport &&
        summary.reviews.join() === verdicts.join() && receipt.generations?.[0]?.proposalSha256 === sha256(p.draft) &&
        p.grade(receipt.answer ?? "", receipt.reads).passed
      results.push({...summary, passed})
      if (!live) assert.ok(passed, "Scripted challenge failed")
    } else {
      const project = await fixtureProject(scratch)
      const state = await projectCheckpoint(project.directory, join(scratch, "forks"), join(dest, "state"))
      const memory = new MethodMemory({directory: project.directory, project: project.id, enabled: true})
      const learn = async () => {
        const {grade, ...settings} = task(source, true)
        const {receipt, summary} = await run(source.packet.id, project, {...settings, arm: "alg-off", checkedSource: true})
        const decision = grade(receipt.answer ?? "", receipt.reads)
        const candidate = await verifiedProposal(receipt, project, memory, source.packet)
        const method = gradeLearnedMethod(candidate, source.packet)
        const eligible = candidate && decision.passed && method.passed && summary.cut && summary.verified &&
          summary.linked && !summary.wrongSupport
        results.push({...summary, decision, method, candidate: candidate?.digest, eligible: !!eligible})
        await writeOnce(join(dest, "source.json"), results[0])
        assert.ok(eligible && candidate, "Source did not qualify. No transfer assignments issued.")
        return candidate
      }
      const candidate = replica ? await replica.replay(memory) : await learn()
      const {catalog, checkpoint} = await state.freezeQualified({project: project.id, qualified: [candidate.digest]})
      assert.ok(checkpoint && catalog?.status === "matched")
      await state.archiveState(replica ? "seed" : "source")
      for (const {entry, arm} of transfer) {
        const restored = await state.restore(arm)
        assert.equal(restored?.sha256 ?? null, arm === "build" ? null : checkpoint.sha256)
        const id = entry.packet.id + "-" + arm
        const {grade, trace, ...settings} = task(entry)
        const {receipt, summary} = await run(id, project, {...settings, arm, measuredMethod: candidate,
          trace: {...trace, learnedMethodDigests: [candidate.digest]}}, {restored: restored?.sha256})
        const decision = grade(receipt.answer ?? "", receipt.reads)
        const row = {...summary, decision, arm, passed: decision.passed}
        await writeOnce(join(dest, id + ".grade.json"), row)
        results.push(row)
        await state.archiveState(id)
        assert.ok(summary.cut, "No linked manual handoff")
        if (arm !== "alg-on") assert.ok(!summary.reminded && !receipt.trace.availability.some(r =>
          r.evidence?.methodReminderFrames), "Method crossed the arm boundary")
        if (!live) {
          if (!replica) assert.equal(summary.fullReminder, arm === "alg-on" && entry !== transferDecisions.at(-1))
          assert.ok(decision.passed)
          assert.equal(summary.verified, arm !== "build")
          if (arm !== "build") assert.equal(summary.recovered, trace.facts.length)
        }
      }
    }
    assert.deepEqual(await identity(), plan)
    const score = paired ? await scoreScopePairs(pairedResults, paired) : undefined
    if (!live && score) assert.ok(score.assignments.every(a => !a.issues.length), "Invalid scripted comparison")
    const comparison = score && {events: score.events, build: score.build, recovery: score.recovery,
      ...(score.verification && {verification: score.verification}),
      issues: score.assignments.filter(a => a.issues.length).map(({id, issues}) => ({id, issues})),
      ...(live && {gate: score.gate})}
    await writeOnce(join(dest, "report.json"), {live, results, comparison})
    if (!live) await writeOnce(freeze, {plan, qualification: await fileDigest(qualification)})
  } finally { await rm(scratch, {recursive: true, force: true}) }
}

if (import.meta.main) await main()

function admissionProbes() {
  const targets = transferDecisions.slice(2)
  assert.deepEqual(targets.map(e => e.packet.id), ["rehearsal-allocation-j39", "orchard-relay-n82"])
  return {rows: targets.map(entry => ({entry, arm: "review" as const})),
    digest: sha256(JSON.stringify(targets.map(e => [e.packet, e.answer])))}
}
