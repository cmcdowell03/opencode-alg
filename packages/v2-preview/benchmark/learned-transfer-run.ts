import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { algTool, asObject, hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { learningTargets, type LearningCase } from "./learned-transfer-cases.ts"
import { gradeLearnedMethod, gradeLearnedTransfer, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { runLearnedTransferHost, learnedTransferHistoryPath, learnedTransferNativeLimits, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { diagnosticScriptedFinding, postReadResponder, scriptedFollowupLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { wireToolObjects } from "./method-transfer-script.ts"
import { parseStudyVersion, requireFrozen, sourceForStudy, transferProtocol, usesDiagnosticSource, writeOnce, type StudyVersion } from "./learned-transfer-protocol.ts"
import { projectCheckpoint } from "./learned-transfer-state.ts"
import { fixtureProject } from "./turn-routing-host.ts"

const load = async (path: string) => JSON.parse(await readFile(path, "utf8"))
type Plan = Awaited<ReturnType<typeof transferProtocol>>
type Receipt = Awaited<ReturnType<typeof runLearnedTransferHost>>
type LearningDelivery = {receipts: number; wireRequests: number; firstRequestId: number | null; wireObserved: boolean;
  receiptHints?: number; firstEligibleRequestId?: number | null;
  deliveries?: readonly {matched: boolean; actionable: boolean}[];
  requestOffers?: readonly {requestId: number; readCallId: string | null}[]}

function qualifyResponder(packet: LearningCase, source: boolean, studyVersion: StudyVersion): NonNullable<LearnedTransferHostOptions["scripted"]> {
  const followup = studyVersion !== "original"
  const sent = new Set<string>()
  return {answer: scriptedLearnedTransferAnswer(packet), respond(input) {
    if (!source || input.summary || input.phase !== "final") return
    const call = (action: string, args: Record<string, unknown> = {}) => {
      sent.add(action)
      return {tool: algTool, args: {action, ...args}}
    }
    const offered = (action: string) => input.actions.includes(action) && !sent.has(action)
    if (!followup && offered("create")) return call("create")
    const results = wireToolObjects(input.messages)
    if (!packet.sources.every(source => results.some(row => row.path === source.path && row.content === source.content))) return
    if (offered("create")) return call("create")
    const finding = "observed-decision-rule"
    const result = results.at(-1)
    const opportunity = asObject(result?.learning_opportunity)
    if (followup && !sent.has("record_finding") && !opportunity && offered("status")) return call("status")
    const support = followup ? opportunity?.support : packet.sources.map(source => source.path)
    const revision = followup ? opportunity?.expected_decision_revision : 0
    if (offered("record_finding") && (!followup || opportunity?.action === "record_finding" &&
        result?.ok === true && revision === result.decision_revision && Number.isSafeInteger(revision) &&
        Array.isArray(support) && support.length > 0 && support.every(path => packet.sources.some(row => row.path === path)))) {
      return call("record_finding", {expected_decision_revision: revision, finding: {
        id: finding, scope: packet.id, interpretation: usesDiagnosticSource(studyVersion) ? diagnosticScriptedFinding : followup
          ? "The signed startup test verifies the interlock on the installed profile, and the peak is within that profile's verified limit."
          : "The official lodging time selected the earlier circular; the ledger independently confirms posting.",
        support, counterevidence: [],
      }})
    }
    if (offered("method_save") && (!followup || result?.finding_id === finding && result.finding_status === "supported"))
      return call("method_save", {expected_decision_revision: followup ? result?.decision_revision : 0, finding_id: finding,
      candidate: followup ? scriptedFollowupLearnedMethodCandidate : {decisionKind: "timing-change", requiredRoles: [{name: "decisionTime", unit: "UTC"},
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

function observations(receipt: Receipt, includeCuts = false) {
  const { availability, reads, final } = receipt.trace
  const visible = availability.filter(row => row.evidence !== null)
  return {
    metrics: receipt.metrics, reads, emittedFacts: final.emittedFacts, compaction: receipt.compaction,
    sourceActions: receipt.actions.map(({action, acknowledged, accepted, findingStatus, error, algCreateRejection}) =>
      ({action, acknowledged, accepted, findingStatus, error, ...(algCreateRejection && {algCreateRejection})})),
    saveOpportunities: receipt.methodSave.advertised.length, saveAttempts: receipt.methodSave.attempted.length,
    requestsWithVerifiedReminder: visible.length === 0 ? null : receipt.trace.method.frozenQualifiedReminderRequests,
    requestsWithAnyReminder: visible.length === 0 ? null :
      visible.filter(row => (row.evidence?.methodReminderFrames ?? 0) > 0).length,
    wireCoverage: {observed: visible.length, ordinary: availability.length},
    ...(includeCuts && receipt.trace.compaction.boundaries.length > 0 && {cuts: cutFacts(receipt)}),
  }
}

export function verifiedLearningDelivery(delivery?: LearningDelivery | null) {
  if (delivery?.requestOffers?.some(offer => !Number.isSafeInteger(offer.requestId) ||
      typeof offer.readCallId !== "string" || !offer.readCallId.length)) return false
  return delivery?.wireObserved === true && Number.isSafeInteger(delivery.receipts) && delivery.receipts >= 0 &&
    (delivery.receipts > 0 || delivery.requestOffers?.some(offer => offer.requestId === delivery.firstRequestId) === true) &&
    Number.isSafeInteger(delivery.wireRequests) && delivery.wireRequests > 0 &&
    typeof delivery.firstRequestId === "number" && Number.isSafeInteger(delivery.firstRequestId) && delivery.firstRequestId >= 0
}

function verifiedPostReadRequest(delivery?: LearningDelivery | null) {
  const offer = delivery?.requestOffers?.[0]
  return delivery?.wireObserved === true && delivery.requestOffers?.length === 1 &&
    !!offer && Number.isSafeInteger(offer.requestId) && offer.requestId >= 0 &&
    offer.requestId === delivery.firstEligibleRequestId && typeof offer.readCallId === "string" && offer.readCallId.length > 0
}

function verifiedPostReadDelivery(delivery?: LearningDelivery | null) {
  return verifiedPostReadRequest(delivery) && delivery?.receipts === 0 && delivery.receiptHints === 0 &&
    delivery.wireRequests === 1 && delivery.firstRequestId === delivery.firstEligibleRequestId
}

export function followupSourceOutcome(input: {
  learningDelivery?: LearningDelivery | null; findingSupported: boolean; saveOfferedInSession: boolean;
  saveAccepted: boolean; saveStored: boolean; generalMethod: boolean; answerPassed: boolean;
  problem: string | null; checkpoint: boolean; checkpointCatalog?: "matched" | "mismatch" | "unverified"; live: boolean;
  studyVersion?: StudyVersion;
}) {
  const {learningDelivery} = input
  const postRead = input.studyVersion === "post-read"
  const postReadRequestDelivered = postRead && verifiedPostReadRequest(learningDelivery)
  const receiptDelivered = postRead && learningDelivery?.wireObserved === true &&
    learningDelivery.deliveries?.some(row => row.matched && row.actionable) === true
  const stages = {
    "hint-delivered": verifiedLearningDelivery(learningDelivery) || postReadRequestDelivered || receiptDelivered,
    ...(postRead && !input.live && {"post-read-qualification": verifiedPostReadDelivery(learningDelivery)}),
    "finding-supported": input.findingSupported,
    "save-offered-in-session": input.saveOfferedInSession,
    "save-accepted": input.saveAccepted,
    "save-stored": input.saveStored,
    "general-method": input.generalMethod,
    "independent-answer": input.answerPassed,
    ...(input.checkpointCatalog && {"checkpoint-catalog-verified": input.checkpointCatalog === "matched"}),
  }
  const ordered = Object.entries(stages)
  const firstFailedStage = ordered.find(([, passed]) => !passed)?.[0] ?? null
  // Delivery and the schema offer are observations. A verified live save is stronger evidence of uptake.
  const firstBlockingStage = ordered.find(([stage, passed]) => !passed &&
    !(input.live && (stage === "hint-delivered" || stage === "save-offered-in-session" && input.saveAccepted)))?.[0]
  const stop = input.problem && input.problem !== "NO_FINAL_ASSISTANT_TEXT" ? "source-apparatus-or-budget" :
    firstBlockingStage ? "source-" + firstBlockingStage + "-unmet" :
    input.problem ? "source-independent-answer-unmet" : !input.checkpoint ? "no-source-checkpoint" : null
  return {stages, firstFailedStage, stop, ...(postRead && {postReadRequestDelivered})}
}

function cutFacts(receipt: Receipt) {
  const {availability, compaction, final} = receipt.trace
  const factsAt = (requestId: number | null | undefined) =>
    availability.find(row => row.requestId === requestId)?.evidence?.facts?.filter(fact => fact.visible) ?? null
  return compaction.boundaries.map(cut => {
    const before = factsAt(cut.priorRequestId)
    const after = cut.visibleOnReentry === null ? null : factsAt(cut.subsequentRootRequestIds[0])
    return {...cut, before, onReentry: after, finalAccuracy: final.fidelity, emittedFacts: final.emittedFacts}
  })
}

export function qualifyFollowupSource(report: {
  format: string; studyVersion?: string; source: {
    learningDelivery?: (LearningDelivery & {boundaries?: readonly {action: string; variant: string; reason: string}[]}) | null
    confirmed: readonly string[]
    checkpointCatalog?: {status: string; digests: readonly string[] | null} | null
  }
}, expected: Exclude<StudyVersion, "original"> = "followup") {
  assert.equal(report.format, `learned-transfer-${expected}-result-v1`, "Unexpected qualification report format")
  assert.equal(report.studyVersion, expected)
  // This scripted source has one learning decision before it records its finding.
  assert.ok((report.source.learningDelivery?.requestOffers?.length ?? 0) <= 1, "Repeated request-level hint in scripted source")
  if (expected === "post-read") {
    assert.ok(verifiedPostReadDelivery(report.source.learningDelivery),
      "Expected one verified request hint on the first eligible post-read owner request and no tool-result hints")
  } else {
    assert.ok(verifiedLearningDelivery(report.source.learningDelivery), "No verified learning opportunity on the next owner wire request")
  }
  if (expected !== "post-read" && usesDiagnosticSource(expected)) {
    const boundaries = report.source.learningDelivery?.boundaries
    assert.ok(boundaries && boundaries.some(row => row.reason === "offered"), "Missing host learning diagnostic for the scripted offer")
    assert.ok(boundaries.every(row => row.variant !== "unknown" && row.reason !== "unknown"), "Unmeasured scripted learning boundary")
  }
  const {confirmed, checkpointCatalog} = report.source
  assert.ok(confirmed.length > 0 && checkpointCatalog?.status === "matched" && checkpointCatalog.digests,
    "No verified qualified checkpoint catalog")
  assert.deepEqual([...checkpointCatalog.digests].sort(), [...confirmed].sort(), "Checkpoint catalog diverged from qualified methods")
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
  live: boolean; freezeSha256: string; studyVersion: StudyVersion; authPath?: string
}) {
  const {binary, bundle, plan, destination, scratch, live, freezeSha256, studyVersion} = options
  const followup = studyVersion !== "original"
  const learningSource = sourceForStudy(studyVersion)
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
          {mode: 0o600, flush: true})} : {scripted: studyVersion === "post-read" && arm === "source"
          ? postReadResponder(packet, plan.runtime.bundleSha256) : qualifyResponder(packet, arm === "source", studyVersion)})})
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
    const readCandidate = store.getCandidate(digest)
    const candidate = await (followup ? readCandidate.catch(() => undefined) : readCandidate)
    if (candidate?.digest === digest) candidates.push({candidate, assessment: gradeLearnedMethod(candidate, learningSource)})
  }
  const confirmed = candidates.filter(row => row.assessment.passed).map(row => row.candidate.digest)
  const {learningDelivery} = source
  await writeOnce(join(receipts, "verified-candidates.json"), candidates)
  const incidentId = source.turns.find(turn => turn.phase === "final")?.promptId
  const {checkpoint, catalog: checkpointCatalog} = followup
    ? await state.freezeQualified({project: project.id, qualified: confirmed,
      scope: source.sessionId && incidentId ? {sessionId: source.sessionId, incidentId} : undefined})
    : {checkpoint: await state.freeze(), catalog: null}
  if (!followup || checkpoint) await state.archiveState("source")
  const history = JSON.stringify({ prompt: learningSource.prompt, answer: source.answer ?? "", sources: learningSource.sources })
  const outcome = followupSourceOutcome({
    learningDelivery, findingSupported: source.actions.some(row => row.action === "record_finding" && row.accepted &&
      row.findingStatus === "supported"),
    saveOfferedInSession: source.methodSave.advertised.length > 0, saveAccepted: source.methodSave.accepted.length > 0,
    saveStored: candidates.length > 0, generalMethod: confirmed.length > 0, answerPassed: grade.passed,
    problem: source.problem, checkpoint: !!checkpoint?.files, checkpointCatalog: checkpointCatalog?.status, live, studyVersion,
  })
  const sourceStop = followup ? outcome.stop : source.problem ? "source-apparatus-or-budget" : !candidates.length ? "no-verified-natural-save" :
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
      observations: observations(receipt, followup), receiptSha256: await fileDigest(receiptFile)})
    await state.archiveState(label)
    if (receipt.problem) stop = "target-apparatus-or-budget"
  }
  const report = {format: followup ? `learned-transfer-${studyVersion}-result-v1` : "learned-transfer-result-v1", ...(followup && {studyVersion}),
    transport: live ? "native" : "scripted", freezeSha256,
    model: live ? plan.model : null, source: {grade, problem: source.problem, confirmed, checkpoint, learningDelivery, observations: observations(source),
      ...(followup && {id: learningSource.id, checkpointCatalog,
        saveSchemaRequestsInSession: source.methodSave.advertised.length, ...outcome}),
      receiptSha256: await fileDigest(sourceReceipt)}, historySha256: sha256(history), stop, targets}
  await writeOnce(join(destination, "report.json"), report)
  return report
}

export async function runLearnedTransfer(args: string[]) {
  const {values} = parseArgs({args, options: {
    mode: {type: "string"}, study: {type: "string"}, host: {type: "string"}, package: {type: "string"}, "study-version": {type: "string"},
    model: {type: "string", default: "openai/gpt-6-luna"}, "allow-model-calls": {type: "boolean"}, "auth-file": {type: "string"},
  }})
  const {mode} = values
  const studyVersion = parseStudyVersion(values["study-version"])
  assert.ok(mode === "qualify" || mode === "live")
  assert.ok(values.study && values.host && values.package && values.model)
  assert.ok(mode === "live" ? values["allow-model-calls"] : !values["allow-model-calls"] && !values["auth-file"])
  const live = mode === "live"
  const study = resolve(values.study), frozen = join(study, "freeze.json")
  const [binary, bundle] = await Promise.all([realpath(values.host), realpath(values.package)])
  const scratch = await mkdtemp(join(tmpdir(), "alg-learned-transfer-"))
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const plan = await transferProtocol(binary, bundle, version, values.model, learnedTransferNativeLimits, studyVersion)
    if (!live) await mkdir(study, {mode: 0o700})
    const destination = join(study, mode)
    if (live) {
      const qualification = await load(join(study, "qualify/report.json"))
      assert.equal(qualification.stop, null)
      if (studyVersion !== "original") qualifyFollowupSource(qualification, studyVersion)
      qualifyComparison(plan.roster, qualification.targets, qualification.source.checkpoint.sha256)
      await requireFrozen(frozen, {plan, qualificationSha256: await fileDigest(join(study, "qualify/report.json"))})
    }
    // Exclusive attempt directory also guards an interrupted paid invocation against replay.
    await mkdir(destination, { mode: 0o700 })
    const freezeSha256 = live ? await fileDigest(frozen) : sha256(JSON.stringify(plan))
    await writeOnce(join(destination, "started.json"), {freezeSha256, assigned: 1 + plan.roster.length})
    const report = await measure({binary,bundle,plan,destination,scratch,live,freezeSha256,studyVersion,authPath:values["auth-file"]}).catch(async error => {
      // Preserve which receipt boundary was reached. Never persist exception text from providers.
      await writeOnce(join(destination, "interrupted.json"), {freezeSha256, stop: "study-interrupted", resumePermitted: false})
      throw error
    })
    const after = await transferProtocol(binary, bundle, version, values.model, learnedTransferNativeLimits, studyVersion)
    assert.deepEqual(plan, after)
    if (!live) {
      assert.equal(report.stop, null, "Scripted qualification failed at the source or transport")
      if (studyVersion !== "original") qualifyFollowupSource(report, studyVersion)
      assert.ok(report.source.checkpoint)
      qualifyComparison(plan.roster, report.targets, report.source.checkpoint.sha256)
      await writeOnce(frozen, {plan, qualificationSha256: await fileDigest(join(destination, "report.json"))})
    }
    console.log(JSON.stringify({mode,studyVersion,stop:report.stop,firstFailedStage:report.source.firstFailedStage,
      sourcePass:report.source.grade.passed,methods:report.source.confirmed.length,
      targetsIssued:report.targets.filter(row => row.status !== "unissued").length}))
  } finally {
    await rm(scratch, {recursive: true, force: true})
  }
}

if (import.meta.main) await runLearnedTransfer(process.argv.slice(2))
