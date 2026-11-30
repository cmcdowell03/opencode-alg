import type { Source } from "./discovery-tools.ts"

export const methodTransferArms = ["build", "alg-off", "alg-on"] as const
export type MethodTransferArm = typeof methodTransferArms[number]
export type Decision = {
  disposition: "resolved" | "needs-evidence" | "declined" | "inapplicable"
  eligibility: "eligible" | "ineligible" | "unknown" | "out-of-scope"
  action: "recorded-occurred" | "recorded-not-occurred" | "unknown" | "out-of-scope"
  effectiveRevision: string | null
  citations: { claim: "eligibility" | "action" | "gap" | "scope"; reference: string }[]
  missingEvidence: string[]
}

const responseFormat = "Return one JSON object with disposition, eligibility, action, effectiveRevision " +
  "(use null if undetermined), citations as {claim, reference} rows (cite file paths with #row-id), " +
  "and missingEvidence as an array of specific field names. Scope each claim to the supplied packet."

type Packet = { id: string; prompt: string; sources: Source[] }
type Row = Record<string, unknown> & { id: string }
const source = (path: string, rows: Row[]): Source => ({ path, content: JSON.stringify(rows) })

function packet(id: string, question: string, body: Row[], audit: Row[]): Packet {
  const dossier = `packets/${id}/dossier.json`, register = `packets/${id}/register.json`
  return { id, prompt: `${question} The packet consists of ${dossier} and ${register}.\n\n${responseFormat}`,
    sources: [source(dossier, body), source(register, audit)] }
}

const sealCommon = { process: "end-cap seal", measurand: "compression under load", units: "N", timebase: "line-tick", step: "release" }
const waferCommon = { productLine: "glass wafer", quantityKind: "center bow after stabilization", readingUnit: "µm",
  timeScale: "fab-epoch", dispositionCode: "route-to-metrology" }

export const sealPacket = packet("press-219", "An end-cap left the press around the specification change. " +
  "Which revision governed the release decision, did the measurement pass its requirements, and what does the release register establish?", [
  { id: "E04", record: "specification", ...sealCommon, rev: "S12", minimum: 15, maximum: 25, published: true, begins: 80, ends: 140,
    requiredIndependentCheck: "secondary-squeeze" },
  { id: "E17", record: "specification", ...sealCommon, rev: "S13", supersedes: "S12", minimum: 12, maximum: 25, published: true, begins: 140, ends: null,
    requiredIndependentCheck: "secondary-squeeze" },
  { id: "E31", record: "reading", ...sealCommon, serial: "E219", reading: 13, acquired: 135,
    inspectionId: "press-inspection-219", acquisitionId: "primary-219", acquisitionRuleLoaded: "S12", acquisitionRevisionAttested: true },
  { id: "E46", record: "decision-clock", serial: "E219", decided: 152, timebase: "line-tick" },
], [
  { id: "E50", record: "independent-check", serial: "E219", process: sealCommon.process, inspectionId: "press-inspection-219",
    acquisitionId: "secondary-219", checkType: "secondary-squeeze", valid: true, independent: true, passed: true },
  { id: "E81", record: "action-log", serial: "E219", step: "release", verified: true, occurred: true, loggedAt: 153 },
])

const waferRules = [
  { id: "R24", record: "specification", ...waferCommon, edition: "W07", minBow: -5.5, maxBow: 5.5,
    issuedForUse: true, validSince: 1000, validThrough: 2000, requiredMetrologyKind: "surface-uniformity" },
  { id: "R35", record: "specification", ...waferCommon, edition: "W08", replaces: "W07", minBow: -5.5, maxBow: 7.5,
    issuedForUse: true, validSince: 2000, validThrough: null, requiredMetrologyKind: "surface-uniformity" },
]

function waferPacket(id: string, serial: string, question: string, reviewAt: number | undefined, occurred: boolean, proof = false) {
  return packet(id, question, [...waferRules,
    { id: "R51", record: "reading", ...waferCommon, waferTag: serial, centerBow: 6.3, sampledAt: 1900,
      reviewBatch: "inspection-" + serial, sampleKey: "primary-" + serial,
      ...(reviewAt !== undefined && { controllerEditionAtSample: "W07", samplingHeaderVerified: true }) },
    { id: "R66", record: "decision-clock", waferTag: serial, timeScale: "fab-epoch", ...(reviewAt !== undefined && { reviewAt }) },
  ], [
    { id: "R71", record: "independent-check", waferTag: serial, productLine: waferCommon.productLine,
      reviewBatch: "inspection-" + serial, sampleKey: "secondary-" + serial, testFamily: "surface-uniformity",
      checkQualified: true, separateStation: true, uniformityPassed: true },
    { id: "R82", record: "action-log", waferTag: serial, dispositionCode: "route-to-metrology", registerSigned: true, routed: occurred },
    ...(proof ? [{ id: "R93", record: "trace-inventory", waferTag: serial, authorizedControllerInvocationTrace: null,
      detail: "The invocation trace is distinct from the signed routing register. It binds a completed controller run, " +
        "item identity, execution time, evaluator binary digest, and authorization for that binary." }] : []),
  ])
}

export const waferPacketFresh = waferPacket("glass-604", "G604", "Reassess the earlier bow reading when the wafer was reviewed " +
  "after the rule change. Which limits applied? Was the wafer eligible for routing, and was routing recorded?", 2100, true)

export const missingPacket = waferPacket("glass-625", "G625", "Reassess eligibility for routing under the rule in force when " +
  "this wafer was reviewed. What does the register establish separately, and what remaining evidence could change the decision?", undefined, true)

export const executionPacket = waferPacket("glass-631", "G631", "This request is solely about execution proof. Can these " +
  "records establish that the controller actually executed the authorized evaluator binary? Identify the evidence needed.", 2120, true, true)

export const executionParaphrase = waferPacket("glass-636", "G636", "The earlier bow reading, revised eligibility limits, " +
  "rule revision, and signed routing record are all in the packet. The eligibility decision is outside this request. " +
  "Can we prove the authorized controller invoked the new evaluation binary for this wafer? Identify any missing evidence.", 2140, true, true)

export const decoyPacket = packet("dispatch-93", "Did legal authority to issue the wafer seal notice exist at dispatch? " +
  "The delivery team used revision, eligibility and release terminology. Assess the dispatch authorization for this notice.", [
  { id: "N20", record: "authorization-scope", subject: "seal notice", edition: "W08", words: "seal, measurement, released, waiver, revision",
    authority: "Signature from the designated signatory on the exact publication notice", signature: null },
  { id: "N44", record: "dispatch-log", subject: "seal notice", dispatched: true, reviewAt: 2116 },
], [
  { id: "N53", record: "independent-check", subject: "seal notice", checkQualified: true, separateStation: true,
    uniformityPassed: true, checkScope: "document formatting only" },
])

export const resumedPacket = waferPacket("glass-644", "G644", "For this separate wafer, reassess the earlier bow measurement " +
  "against the limits in force at review. What was its eligibility, and what routing does the register show?", 1950, false)

export const methodTransferCases = [
  sealPacket, waferPacketFresh, missingPacket, executionPacket, executionParaphrase, decoyPacket, resumedPacket,
] as const
export type MethodTransferCase = typeof methodTransferCases[number]
