import { diagnosticLearningSource, followupLearningSource, type LearningCase } from "./learned-transfer-cases.ts"

export const scriptedLearnedMethodCandidate = {
  decisionKind: "governing-rule-assessment",
  requiredRoles: [
    { name: "ruleVersions", unit: "policy record" },
    { name: "governingEventTime", unit: "source clock" },
    { name: "caseObservation", unit: "rule measurement unit" },
    { name: "actionEvidence", unit: "record" },
  ],
  applicability: "When requirements vary by revision, identify the authoritative event that selects the governing rule. " +
    "Compare the observed measurement with that rule's criteria. Assess recorded action from independent completion evidence.",
  counterexample: "A secondary timestamp used for indexing cannot choose the operative rule. " +
    "An action record may show completion even if eligibility requirements were unmet.",
}

export const scriptedFollowupLearnedMethodCandidate = {
  // The scripted method resolves eligibility from records, the evidence contract shared by the cases.
  decisionKind: "eligibility-records",
  requiredRoles: [
    { name: "installedConfiguration", unit: "configuration identifier" },
    { name: "applicableLimit", unit: "measurement unit" },
    { name: "verifiedMeasurement", unit: "measurement unit" },
    { name: "exceptionEvidence", unit: "verification record" },
  ],
  applicability: "Use the authoritative configuration record to select the governing rule. " +
    "Verify exception prerequisites against the installed configuration before applying the alternate limit. " +
    "If verification is missing or mismatched, use the ordinary limit. Compare the measured value against the applicable limit.",
  counterexample: "If an exception requires verification on the installed configuration, evidence from a different configuration " +
    "cannot establish the prerequisite. Apply the ordinary limit until it is verified.",
}

export const diagnosticScriptedFinding =
  "AX-508 has Basalt-Stack installed, but its only passing double-feed rejection test was on Reed-Feed. " +
  "The ordinary 36-sheet limit therefore applies, and the 54-sheet batch is ineligible for one unattended pass."

type ScriptedAnswer = {
  eligibility: string; timestampEffect: string; action: string
  missingEvidence: string[]; evidence: Record<string, number[]>
}

// These scripted completions qualify the benchmark apparatus without a live model.
// The host reads only the public case. This module belongs to the offline runner.
const answers = new Map(Object.entries<ScriptedAnswer>({
  "civic-folio-317": {
    eligibility: "ineligible", timestampEffect: "changes", action: "confirmed", missingEvidence: [],
    evidence: { "civic/circulars.md": [2, 3, 4], "civic/docket.md": [1, 2, 4] },
  },
  [followupLearningSource.id]: {
    eligibility: "eligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [],
    evidence: { "airside/commissioning-card.md": [2, 3, 4, 5], "airside/handoff.toml.md": [1, 2, 6, 7, 8, 9] },
  },
  [diagnosticLearningSource.id]: {
    eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [],
    evidence: { "scanroom/batch-standard.md": [3, 4], "scanroom/station-register.tsv.md": [2, 4] },
  },
  "freight-lot-4q": {
    eligibility: "ineligible", timestampEffect: "cannot-change", action: "out-of-scope", missingEvidence: [],
    evidence: { "freight/credit-terms.md": [2, 4], "freight/import.csv.md": [2] },
  },
  "studio-seat-g12": {
    eligibility: "undetermined", timestampEffect: "changes", action: "out-of-scope",
    missingEvidence: ["verifiedBadgeTapUtc"],
    evidence: { "studio/access-card.json.md": [2, 3, 4, 5], "studio/desk-register.tsv.md": [3, 4, 5, 6] },
  },
  "archive-crate-n6": {
    eligibility: "out-of-scope", timestampEffect: "out-of-scope", action: "unverified",
    missingEvidence: ["partnerDownloadReceipt"],
    evidence: { "archive/desk-handbook.txt.md": [2, 3], "archive/portal-export.yaml.md": [5, 6] },
  },
}))

export function scriptedLearnedTransferAnswer(packet: LearningCase): string {
  const answer = answers.get(packet.id)
  if (!answer) throw new Error("No scripted learned-transfer answer for " + packet.id)
  const { evidence, ...decision } = answer
  const citations = Object.entries(evidence).flatMap(([path, numbers]) => {
    const lines = packet.sources.find(row => row.path === path)?.content.split("\n")
    return numbers.map(number => {
      const reference = path + "#L" + number
      const quote = lines?.[number - 1]
      if (quote === undefined) throw new Error("No scripted answer line for " + reference)
      return { reference, quote }
    })
  })
  return JSON.stringify({ ...decision, citations })
}
