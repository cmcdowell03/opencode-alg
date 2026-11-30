import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { algTool, hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { learningSource, learningTargets, type LearningCase } from "./learned-transfer-cases.ts"
import { gradeLearnedMethod, gradeLearnedTransfer, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { runLearnedTransferHost, learnedTransferHistoryPath, learnedTransferNativeLimits, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { wireToolObjects } from "./method-transfer-script.ts"
import { requireFrozen, transferProtocol, writeOnce } from "./learned-transfer-protocol.ts"
import { projectCheckpoint } from "./learned-transfer-state.ts"
import { fixtureProject } from "./turn-routing-host.ts"

const load = async (path: string) => JSON.parse(await readFile(path, "utf8"))
type Plan = Awaited<ReturnType<typeof transferProtocol>>
type Receipt = Awaited<ReturnType<typeof runLearnedTransferHost>>

function qualifyResponder(packet: LearningCase, source: boolean): NonNullable<LearnedTransferHostOptions["scripted"]> {
  const sent = new Set<string>()
  return {answer: scriptedLearnedTransferAnswer(packet), respond(input) {
    if (!source || input.summary || input.phase !== "final") return
    const call = (action: string, args: Record<string, unknown> = {}) => {
      sent.add(action)
      return {tool: algTool, args: {action, ...args}}
    }
    const offered = (action: string) => input.actions.includes(action) && !sent.has(action)
    if (offered("create")) return call("create")
    const results = wireToolObjects(input.messages)
    if (!packet.sources.every(source => results.some(row => row.path === source.path && row.content === source.content))) return
    const finding = "observed-decision-rule"
    if (offered("record_finding")) return call("record_finding", {expected_decision_revision: 0, finding: {
      id: finding, scope: packet.id, interpretation: "The official lodging time selected the earlier circular; the ledger independently confirms posting.",
      support: packet.sources.map(source => source.path), counterevidence: [],
    }})
    if (offered("method_save")) return call("method_save", {expected_decision_revision: 0, finding_id: finding,
      candidate: {decisionKind: "timing-change", requiredRoles: [{name: "decisionTime", unit: "UTC"},
        {name: "ruleThreshold", unit: "source units"}, {name: "observation", unit: "source units"}],
        applicability: "Bind the authoritative decision time to the effective rule. Compare the same observation under both rules to see whether timing can change eligibility.",
        counterexample: "Eligibility alone cannot establish actual execution. Look for a separate signed action record."}})
  }}
}

function historyRead(history?: string) {
  return history === undefined ? undefined : {path: learnedTransferHistoryPath, sha256: sha256(history)}
}

function blindDecision(packet: LearningCase, receipt: Receipt, history?: string) {
  return gradeLearnedTransfer(packet, receipt.answer ?? "", receipt.reads, historyRead(history))
}

function observations(receipt: Receipt) {
  const { availability, reads, final } = receipt.trace
  const visible = availability.filter(row => row.evidence !== null)
  return {
    metrics: receipt.metrics, reads, emittedFacts: final.emittedFacts, compaction: receipt.compaction,
    sourceActions: receipt.actions.map(({action, acknowledged, accepted, findingStatus, error}) =>
      ({action, acknowledged, accepted, findingStatus, error})),
    saveOpportunities: receipt.methodSave.advertised.length, saveAttempts: receipt.methodSave.attempted.length,
    requestsWithVerifiedReminder: visible.length === 0 ? null : receipt.trace.method.frozenQualifiedReminderRequests,
    requestsWithAnyReminder: visible.length === 0 ? null :
      visible.filter(row => (row.evidence?.methodReminderFrames ?? 0) > 0).length,
    wireCoverage: {observed: visible.length, ordinary: availability.length},
  }
}

type TrialEvidence = {
  id: string; arm: string; status: string; historyRead?: boolean; grade?: {passed: boolean}; observations?: {
    wireCoverage: {observed: number; ordinary: number}; requestsWithAnyReminder: number | null
    requestsWithVerifiedReminder: number | null
    compaction: {manualObserved: number; boundaries: {visibleBefore: number | null; lostOnReentry: number | null}[]}
  }
  restored?: {sha256: string} | null
}

export function qualifyComparison(roster: Plan["roster"], targets: readonly TrialEvidence[], checkpoint: string) {
  assert.deepEqual(targets.map(({id, arm}) => ({id, arm})), roster)
  const matchedCuts = new Map<string, number>()
  let witnessedOn = false
  for (const row of targets) {
    const obs = row.observations
    assert.ok(row.status === "completed" && row.grade?.passed && obs, "One of the scripted decisions failed")
    assert.ok(row.historyRead, "Shared history was not verified in scripted qualification")
    assert.ok(obs.wireCoverage.observed > 0 && obs.wireCoverage.observed === obs.wireCoverage.ordinary, "Incomplete ordinary request capture")
    assert.equal(row.restored?.sha256 ?? null, row.arm === "build" ? null : checkpoint)
    assert.equal(obs.compaction.manualObserved, 0)
    if (row.arm === "alg-on") witnessedOn ||= (obs.requestsWithVerifiedReminder ?? 0) > 0
    else assert.equal(obs.requestsWithAnyReminder, 0, "Unexpected method delivery to a control")
    if (obs.compaction.boundaries.some(cut => (cut.visibleBefore ?? 0) > 0 && cut.lostOnReentry !== null)) {
      matchedCuts.set(row.id, (matchedCuts.get(row.id) ?? 0) + 1)
    }
  }
  assert.ok(witnessedOn, "Scripted qualification never delivered the source method to an enabled owner")
  assert.ok([...matchedCuts.values()].some(count => count === 3), "No matched incident had an evidence-bearing automatic cut in all three arms")
}

async function measure(options: {
  binary: string; bundle: string; plan: Plan; destination: string; scratch: string
  live: boolean; freezeSha256: string; authPath?: string
}) {
  const {binary, bundle, plan, destination, scratch, live, freezeSha256} = options
  const project = await fixtureProject(scratch)
  const state = await projectCheckpoint(project.directory, join(scratch, "forks"), join(destination, "checkpoints"))
  const receipts = join(destination, "receipts")
  await mkdir(receipts, {mode: 0o700})
  function run(packet: LearningCase, arm: "source" | "build" | "alg-off" | "alg-on",
    history?: string, learnedMethodDigests?: readonly string[]) {
    return runLearnedTransferHost({binary, bundle, project, root: join(scratch, arm + "-" + packet.id),
      fixture: packet, arm, history, trace: {facts: learnedTransferFacts(packet), learnedMethodDigests,
        gradeDecision: (text, reads) => gradeLearnedTransfer(packet, text, reads, historyRead(history))},
      ...(live ? {model: plan.model, credential: options.authPath, onNativeReceipt: row =>
        appendFile(join(receipts, "provider-usage.jsonl"), JSON.stringify({arm, incident: packet.id, ...row}) + "\n",
          {mode: 0o600, flush: true})} : {scripted: qualifyResponder(packet, arm === "source")})})
  }
  const source = await run(learningSource, "source")
  const sourceReceipt = join(receipts, "source.json")
  await writeOnce(sourceReceipt, source)
  const grade = blindDecision(learningSource, source)
  const store = new MethodMemory({directory: project.directory, project: project.id, enabled: true})
  const candidates = []
  for (const digest of new Set(source.savedMethodDigests)) {
    const save = source.actions.findIndex(row => row.saveDigest === digest && row.accepted)
    if (save < 0 || !source.actions.slice(0, save).some(row => row.accepted && row.action === "record_finding" &&
      row.findingStatus === "supported" && row.findingId === source.actions[save]!.findingId)) continue
    const candidate = await store.getCandidate(digest)
    if (candidate?.digest === digest) candidates.push({candidate, assessment: gradeLearnedMethod(candidate)})
  }
  const confirmed = candidates.filter(row => row.assessment.passed).map(row => row.candidate.digest)
  await writeOnce(join(receipts, "verified-candidates.json"), candidates)
  const checkpoint = await state.freeze()
  await state.archiveState("source")
  const history = JSON.stringify({ prompt: learningSource.prompt, answer: source.answer ?? "", sources: learningSource.sources })
  const sourceStop = source.problem ? "source-apparatus-or-budget" : !candidates.length ? "no-verified-natural-save" :
    !confirmed.length ? "source-method-rubric-unmet" :
    !grade.passed ? "source-answer-failed" : !checkpoint?.files ? "no-source-checkpoint" : null
  let stop = sourceStop
  const targets = []
  for (const trial of plan.roster) {
    if (stop) { targets.push({...trial, status: "unissued", reason: stop}); continue }
    const packet = learningTargets.find(row => row.id === trial.id)!
    const restored = await state.restore(trial.arm)
    await writeOnce(join(receipts, trial.id + "-" + trial.arm + ".issued.json"), {trial, restored, freezeSha256})
    const receipt = await run(packet, trial.arm, history, confirmed)
    const label = trial.id + "-" + trial.arm
    const receiptFile = join(receipts, label + ".json")
    await writeOnce(receiptFile, receipt)
    const decision = blindDecision(packet, receipt, history)
    targets.push({...trial, status: receipt.problem ? "interrupted" : "completed",
      problem: receipt.problem, grade: decision, restored, historyRead: receipt.reads.some(row =>
        row.path === learnedTransferHistoryPath && row.sha256 === sha256(history)),
      observations: observations(receipt), receiptSha256: await fileDigest(receiptFile)})
    await state.archiveState(label)
    if (receipt.problem) stop = "target-apparatus-or-budget"
  }
  const report = {format: "learned-transfer-result-v1", transport: live ? "native" : "scripted", freezeSha256,
    model: live ? plan.model : null, source: {grade, problem: source.problem, confirmed, checkpoint, observations: observations(source),
      receiptSha256: await fileDigest(sourceReceipt)}, historySha256: sha256(history), stop, targets}
  await writeOnce(join(destination, "report.json"), report)
  return report
}

export async function runLearnedTransfer(args: string[]) {
  const {values} = parseArgs({args, options: {
    mode: {type: "string"}, study: {type: "string"}, host: {type: "string"}, package: {type: "string"},
    model: {type: "string", default: "openai/gpt-6-luna"}, "allow-model-calls": {type: "boolean"}, "auth-file": {type: "string"},
  }})
  const {mode} = values
  assert.ok(mode === "qualify" || mode === "live")
  assert.ok(values.study && values.host && values.package && values.model)
  assert.ok(mode === "live" ? values["allow-model-calls"] : !values["allow-model-calls"] && !values["auth-file"])
  const live = mode === "live"
  const study = resolve(values.study), frozen = join(study, "freeze.json")
  const [binary, bundle] = await Promise.all([realpath(values.host), realpath(values.package)])
  const scratch = await mkdtemp(join(tmpdir(), "alg-learned-transfer-"))
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const plan = await transferProtocol(binary, bundle, version, values.model, learnedTransferNativeLimits)
    if (!live) await mkdir(study, {mode: 0o700})
    const destination = join(study, mode)
    if (live) {
      const qualification = await load(join(study, "qualify/report.json"))
      assert.equal(qualification.stop, null)
      qualifyComparison(plan.roster, qualification.targets, qualification.source.checkpoint.sha256)
      await requireFrozen(frozen, {plan, qualificationSha256: await fileDigest(join(study, "qualify/report.json"))})
    }
    // Exclusive attempt directory also guards an interrupted paid invocation against replay.
    await mkdir(destination, { mode: 0o700 })
    const freezeSha256 = live ? await fileDigest(frozen) : sha256(JSON.stringify(plan))
    await writeOnce(join(destination, "started.json"), {freezeSha256, assigned: 1 + plan.roster.length})
    const report = await measure({binary,bundle,plan,destination,scratch,live,freezeSha256,authPath:values["auth-file"]}).catch(async error => {
      // Preserve which receipt boundary was reached. Never persist exception text from providers.
      await writeOnce(join(destination, "interrupted.json"), {freezeSha256, stop: "study-interrupted", resumePermitted: false})
      throw error
    })
    const after = await transferProtocol(binary, bundle, version, values.model, learnedTransferNativeLimits)
    assert.deepEqual(plan, after)
    if (!live) {
      assert.equal(report.stop, null, "Scripted qualification failed at the source or transport")
      assert.ok(report.source.checkpoint)
      qualifyComparison(plan.roster, report.targets, report.source.checkpoint.sha256)
      await writeOnce(frozen, {plan, qualificationSha256: await fileDigest(join(destination, "report.json"))})
    }
    console.log(JSON.stringify({mode,stop:report.stop,sourcePass:report.source.grade.passed,methods:report.source.confirmed.length,
      targetsIssued:report.targets.filter(row => row.status !== "unissued").length}))
  } finally {
    await rm(scratch, {recursive: true, force: true})
  }
}

if (import.meta.main) await runLearnedTransfer(process.argv.slice(2))
