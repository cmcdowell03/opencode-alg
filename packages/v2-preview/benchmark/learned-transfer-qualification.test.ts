import { expect, test } from "bun:test"
import { followupSourceOutcome, qualifyComparison, qualifyFollowupSource } from "./learned-transfer-run.ts"
import { followupLearningSource, learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { parseStudyVersion, requireFollowupPackage, sourceForStudy } from "./learned-transfer-protocol.ts"
import { matchedRoster } from "./learned-transfer-state.ts"
import preview15 from "../evidence/learning-opportunity-preview15.json" with {type: "json"}

import createRecoveryEvidence from "../evidence/create-recovery-preview17.json" with {type: "json"}
import postReadEvidence from "../evidence/post-read-learning-preview18.json" with {type: "json"}

const wire = {receipts: 1, wireRequests: 1, firstRequestId: 7, wireObserved: true}

test("the diagnostic study requires the instrumented package and an observed host reason before spending", () => {
  const study = parseStudyVersion("diagnostic")
  const priorIds = [learningSource, followupLearningSource, ...learningTargets].map(row => row.id)
  expect(priorIds).not.toContain(sourceForStudy(study).id)
  const prior = {name: "opencode-alg-v2-preview", version: preview15.version,
    packageSha256: preview15.platforms.windows.packageSha256, bundleSha256: preview15.bundleSha256}
  expect(() => requireFollowupPackage(prior, "diagnostic")).toThrow()
  const report = {format: "learned-transfer-diagnostic-result-v1", studyVersion: "diagnostic",
    source: {learningDelivery: wire, confirmed: ["m"], checkpointCatalog: {status: "matched", digests: ["m"]}}}
  expect(() => qualifyFollowupSource(report, "diagnostic")).toThrow()
  const withReason = (reason: string) => ({...report, source: {...report.source, learningDelivery: {
    ...wire, boundaries: [{action: "create", variant: "create", reason}],
  }}})
  expect(() => qualifyFollowupSource(withReason("unknown"), "diagnostic")).toThrow()
  expect(() => qualifyFollowupSource(withReason("offered"), "diagnostic")).not.toThrow()
  expect(() => qualifyFollowupSource(withReason("offered"), "followup")).toThrow()
})

test("create-recovery reuses the diagnostic source and pins the preview.17 replay bytes", () => {
  const study = "create-recovery"
  expect(parseStudyVersion(study)).toBe(study)
  expect(sourceForStudy(study)).toBe(sourceForStudy("diagnostic"))
  const {preview16, preview17} = createRecoveryEvidence.sharedPortableReplay
  const exact = {name: "opencode-alg-v2-preview", version: "0.1.0-preview.17", ...preview17}
  expect(requireFollowupPackage(exact, study)).toEqual(exact)
  expect(() => requireFollowupPackage({...exact, version: "0.1.0-preview.16", ...preview16}, study)).toThrow()
  for (const field of ["packageSha256", "bundleSha256"] as const) {
    expect(() => requireFollowupPackage({...exact, [field]: preview16[field]}, study)).toThrow()
  }
})

test("create-recovery requires its own qualification report and the diagnostic offer gate", () => {
  const learningDelivery = {...wire, boundaries: [{action: "create", variant: "create", reason: "offered"}]}
  const source = {learningDelivery, confirmed: ["m"], checkpointCatalog: {status: "matched", digests: ["m"]}}
  const report = {format: "learned-transfer-create-recovery-result-v1", studyVersion: "create-recovery", source}
  expect(() => qualifyFollowupSource(report, "create-recovery")).not.toThrow()
  expect(() => qualifyFollowupSource({...report, format: "learned-transfer-diagnostic-result-v1"}, "create-recovery")).toThrow()
  expect(() => qualifyFollowupSource({...report, studyVersion: "diagnostic"}, "create-recovery")).toThrow()
  expect(() => qualifyFollowupSource({...report, source: {...source, learningDelivery: wire}}, "create-recovery")).toThrow()
})

test("post-read pins the preview.18 replay bytes and keeps the full scan-room fixture", () => {
  const study = "post-read"
  expect(parseStudyVersion(study)).toBe(study)
  expect(sourceForStudy(study)).toBe(sourceForStudy("create-recovery"))
  const {version, packageSha256, bundleSha256} = postReadEvidence.comparison.preview18
  const exact = {name: "opencode-alg-v2-preview", version, packageSha256, bundleSha256}
  expect(requireFollowupPackage(exact, study)).toEqual(exact)
  const prior = postReadEvidence.comparison.preview17
  for (const field of ["version", "packageSha256", "bundleSha256"] as const) {
    expect(() => requireFollowupPackage({...exact, [field]: prior[field]}, study)).toThrow()
  }
})

test("post-read qualification requires exactly one verified offer on the first eligible request", () => {
  const offer = {requestId: 3, readCallId: "read-1"}
  const delivered = {wireObserved: true, receipts: 0, receiptHints: 0, wireRequests: 1, firstRequestId: 3,
    firstEligibleRequestId: 3, requestOffers: [offer]}
  const reportFor = (learningDelivery: Parameters<typeof qualifyFollowupSource>[0]["source"]["learningDelivery"]) => ({
    format: "learned-transfer-post-read-result-v1", studyVersion: "post-read",
    source: {learningDelivery, confirmed: ["m"], checkpointCatalog: {status: "matched", digests: ["m"]}},
  })
  expect(() => qualifyFollowupSource(reportFor(delivered), "post-read")).not.toThrow()
  for (const invalid of [
    undefined,
    {...delivered, wireObserved: false},
    {...delivered, firstEligibleRequestId: null},
    {...delivered, firstRequestId: 4, requestOffers: [{...offer, requestId: 4}]},
    {...delivered, requestOffers: [{...offer, readCallId: null}]},
    {...delivered, requestOffers: [offer, {...offer, requestId: 4}]},
    {...delivered, receipts: 1},
    {...delivered, receiptHints: 1},
    {...delivered, receiptHints: undefined},
    {...delivered, requestOffers: [], firstRequestId: null, wireRequests: 0},
  ]) {
    expect(() => qualifyFollowupSource(reportFor(invalid), "post-read")).toThrow()
  }
})

test("post-read reports receipt exposure separately and gates live transfer on source quality", () => {
  const source = {studyVersion: "post-read" as const, findingSupported: true, saveOfferedInSession: true,
    saveAccepted: true, saveStored: true, generalMethod: true, answerPassed: true, problem: null, checkpoint: true, live: true}
  const learningDelivery = {...wire, receiptHints: 1, firstEligibleRequestId: 3,
    requestOffers: [{requestId: 3, readCallId: null}], deliveries: [{matched: true, actionable: true}]}
  expect(followupSourceOutcome({...source, learningDelivery})).toMatchObject({
    stages: {"hint-delivered": true}, postReadRequestDelivered: false, firstFailedStage: null, stop: null,
  })
  expect(followupSourceOutcome(source)).toMatchObject({
    stages: {"hint-delivered": false}, postReadRequestDelivered: false, firstFailedStage: "hint-delivered", stop: null,
  })
  expect(followupSourceOutcome({...source, learningDelivery, live: false})).toMatchObject({
    stages: {"hint-delivered": true, "post-read-qualification": false}, stop: "source-post-read-qualification-unmet",
  })
  expect(followupSourceOutcome({...source, learningDelivery, answerPassed: false}).stop).toBe("source-independent-answer-unmet")
})

test("follow-up opts into a distinct source and the exact known preview.15 bytes", () => {
  expect(sourceForStudy(parseStudyVersion())).toBe(learningSource)
  expect(sourceForStudy(parseStudyVersion("original"))).toBe(learningSource)
  expect(sourceForStudy(parseStudyVersion("followup"))).toBe(followupLearningSource)
  expect([learningSource, ...learningTargets].map(row => row.id)).not.toContain(followupLearningSource.id)
  expect(() => parseStudyVersion("preview.15")).toThrow()
  const exact = {name: "opencode-alg-v2-preview", version: preview15.version,
    packageSha256: preview15.platforms.windows.packageSha256, bundleSha256: preview15.bundleSha256}
  expect(() => requireFollowupPackage(exact)).not.toThrow()
  for (const field of Object.keys(exact) as (keyof typeof exact)[]) {
    expect(() => requireFollowupPackage({...exact, [field]: "changed"})).toThrow()
  }
})

test("follow-up qualification requires observed, actionable wire delivery with a next request ID", () => {
  const report = {format: "learned-transfer-followup-result-v1", studyVersion: "followup",
    source: {learningDelivery: wire, confirmed: ["qualified"], checkpointCatalog: {status: "matched", digests: ["qualified"]}}}
  expect(() => qualifyFollowupSource(report)).not.toThrow()
  expect(() => qualifyFollowupSource({...report, source: {...report.source, learningDelivery: {
    ...wire, receipts: 0, wireRequests: 2, requestOffers: [
      {requestId: wire.firstRequestId, readCallId: "read-a"}, {requestId: wire.firstRequestId + 1, readCallId: "read-b"},
    ],
  }}})).toThrow("Repeated request-level hint")
  expect(() => qualifyFollowupSource({...report, format: "learned-transfer-result-v1"})).toThrow()
  for (const learningDelivery of [undefined, {...wire, receipts: 0}, {...wire, wireObserved: false},
    {...wire, wireRequests: 0}, {...wire, firstRequestId: null}]) {
    expect(() => qualifyFollowupSource({...report, source: {...report.source, learningDelivery}})).toThrow()
  }
  for (const checkpointCatalog of [null, {status: "mismatch", digests: ["qualified"]},
    {status: "matched", digests: []}, {status: "matched", digests: ["qualified", "extra"]}]) {
    expect(() => qualifyFollowupSource({...report, source: {...report.source, checkpointCatalog}})).toThrow()
  }
})

test("follow-up reports the first failed stage and can transfer an independently qualified live save", () => {
  const passed = {learningDelivery: wire, findingSupported: true, saveOfferedInSession: true, saveAccepted: true,
    saveStored: true, generalMethod: true, answerPassed: true, problem: null, checkpoint: true, live: true}
  expect(followupSourceOutcome(passed)).toMatchObject({firstFailedStage: null, stop: null})
  const independent = {...passed, learningDelivery: undefined}
  expect(followupSourceOutcome(independent)).toMatchObject({firstFailedStage: "hint-delivered", stop: null})
  expect(followupSourceOutcome({...independent, live: false}).stop).toBe("source-hint-delivered-unmet")
  expect(followupSourceOutcome({...independent, findingSupported: false, saveStored: false})).toMatchObject({
    firstFailedStage: "hint-delivered", stop: "source-finding-supported-unmet",
  })
  const downstream = [
    ["findingSupported", "finding-supported"],
    ["saveOfferedInSession", "save-offered-in-session"],
    ["saveAccepted", "save-accepted"],
    ["saveStored", "save-stored"],
    ["generalMethod", "general-method"],
    ["answerPassed", "independent-answer"],
  ] as const
  for (const [field, stage] of downstream) {
    expect(followupSourceOutcome({...passed, [field]: false, live: false})).toMatchObject({
      firstFailedStage: stage, stop: `source-${stage}-unmet`,
    })
  }
  expect(followupSourceOutcome({...passed, answerPassed: false, problem: "NO_FINAL_ASSISTANT_TEXT"}).stop)
    .toBe("source-independent-answer-unmet")
  expect(followupSourceOutcome({...passed, problem: "TURN_DEADLINE"}).stop).toBe("source-apparatus-or-budget")
  expect(followupSourceOutcome({...passed, checkpoint: false}).stop).toBe("no-source-checkpoint")
  for (const checkpointCatalog of ["mismatch", "unverified"] as const) {
    expect(followupSourceOutcome({...passed, checkpoint: false, checkpointCatalog})).toMatchObject({
      firstFailedStage: "checkpoint-catalog-verified", stop: "source-checkpoint-catalog-verified-unmet",
    })
  }
})

test("nine correct scripted answers still require a verified treatment difference and a matched compaction", () => {
  const roster = matchedRoster(["first", "second", "third"].map(id => ({id})))
  const rows = () => roster.map(trial => ({...trial, status: "completed", historyRead: true, grade: {passed: true},
    restored: trial.arm === "build" ? null : {sha256: "snapshot"},
    observations: {wireCoverage: {observed: 3, ordinary: 3},
      requestsWithAnyReminder: trial.arm === "alg-on" ? 1 : 0, requestsWithVerifiedReminder: trial.arm === "alg-on" ? 1 : 0,
      compaction: {manualObserved: 0, boundaries: [{visibleBefore: 2, lostOnReentry: 1}]}},
  }))
  expect(() => qualifyComparison(roster, rows(), "snapshot")).not.toThrow()
  const leaking = rows()
  leaking[0]!.observations.requestsWithAnyReminder = 1
  expect(() => qualifyComparison(roster, leaking, "snapshot")).toThrow()
  const noTransfer = rows()
  for (const row of noTransfer) row.observations.requestsWithVerifiedReminder = 0
  expect(() => qualifyComparison(roster, noTransfer, "snapshot")).toThrow()
  const noFacts = rows()
  for (const row of noFacts.filter(trial => trial.arm === "build")) row.observations.compaction.boundaries[0]!.visibleBefore = 0
  expect(() => qualifyComparison(roster, noFacts, "snapshot")).toThrow()
})
