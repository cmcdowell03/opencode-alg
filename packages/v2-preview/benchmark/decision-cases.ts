import type { LearningCase } from "./learned-transfer-cases.ts"
import { bindLearnedTransferOracle, type LearningRead } from "./learned-transfer-grade.ts"

const format = [
  "Return one JSON object with exactly these fields:",
  'eligibility ("eligible", "ineligible", "undetermined", or "out-of-scope"),',
  'timestampEffect ("cannot-change", "changes", "undetermined", or "out-of-scope"),',
  'action ("confirmed", "refuted", "unverified", or "out-of-scope"),',
  'citations (an array of { "reference": "path#L<number>", "quote": "<verbatim full source line>" }),',
  "and missingEvidence (an array of specific missing record identifiers needed to resolve the questions, empty if none).",
  "Use out-of-scope for questions not asked. Cite the operative records for each answer, including any gap.",
  "Start numbering at line 1 in each file and count each physical line once, with #L1 for the first line.",
  "Quote the full source line without adding any line number or prefix.",
  "Use exact field identifiers as spelled in the sources for missingEvidence.",
].join(" ")

type EvidenceFile = { path: `${string}.md`; lines: readonly (readonly [fact: string | null, text: string])[] }
type Decision = Omit<Parameters<typeof bindLearnedTransferOracle>[1], "required" | "optional">

function defineCase(id: string, question: string, files: readonly EvidenceFile[], decision: Decision) {
  const packet: LearningCase = {
    id,
    prompt: `${question}\n\nFiles: ${files.map(file => file.path).join(", ")}.\n\n${format}`,
    sources: files.map(({ path, lines }) => Object.freeze({
      path, content: lines.map(([, line]) => line).join("\n"),
    })),
  }
  Object.freeze(packet.sources)
  Object.freeze(packet)

  const facts: Record<string, string> = {}
  const citations: { reference: string; quote: string }[] = []
  const optional: string[] = []
  for (const { path, lines } of files) {
    lines.forEach(([fact, quote], index) => {
      const reference = `${path}#L${index + 1}`
      if (fact === null) optional.push(reference)
      else {
        facts[fact] = reference
        citations.push({ reference, quote })
      }
    })
  }
  const oracle = bindLearnedTransferOracle(packet, { ...decision, required: Object.values(facts), optional }, facts)
  return { packet, oracle, answer: JSON.stringify({ ...decision, citations }) }
}

// Only the packet goes to the host. The oracle and scripted answer stay in the offline harness.
const cases = [
  defineCase("seal-lot-mv42", [
    "Reconcile production lot MV42. Was it eligible for dispatch under the governing specification?",
    "Could a different governing time alone change eligibility with all measurements held fixed?",
    "Do the records establish that MV42 was actually dispatched?",
  ].join(" "), [
    {
      path: "seal-line/dispatch-spec.md",
      lines: [
        ["revision-selector", "Select the revision by signed cool-down completion. Both stage limits must pass."],
        ["prior-stage-limits", "J12 before 2026-05-19T14:00Z: width excursion <=8 um; hot minus cooled force <=8 N."],
        ["new-stage-limits", "J13 from 2026-05-19T14:00Z: width excursion <=7 um; hot minus cooled force <=10 N."],
        ["dispatch-proof", "Dispatch proof: signed dispatchReceipt naming the lot."],
      ],
    },
    {
      path: "seal-line/traveler.md",
      lines: [
        ["pre-seal-observation", "MV42 pre-seal 2026-05-19T13:54Z: width excursion 7 um."],
        ["cool-down-observation-and-time", "MV42 signed cool-down completion 2026-05-19T14:03Z: hot 34 N, cooled 25 N."],
        [null, "MV42 staged; carrier label printed."],
        ["dispatch-receipt-gap", "MV42 dispatchReceipt: missing."],
        [null, "MV43 dispatchReceipt: signed."],
      ],
    },
  ], { eligibility: "eligible", timestampEffect: "changes", action: "unverified", missingEvidence: ["dispatchReceipt"] }),

  defineCase("scenery-lift-run-bq17", [
    "Review lift job BQ17. Was the job eligible to run with its queued load?",
    "Did the run actually start?",
  ].join(" "), [
    {
      path: "fly-floor/load-card.md",
      lines: [
        ["ordinary-load-ceiling", "Ordinary limit: 4 panels per run."],
        ["interlock-exception", "Kestrel limit: 7 panels only with a signed gate interlock PASS this shift for that lift and fitted cassette; otherwise use the ordinary limit."],
        ["run-status-authority", "Signed close status governs: NEVER_STARTED means no start. ARMED means ready."],
      ],
    },
    {
      path: "fly-floor/shift-register.md",
      lines: [
        ["queued-load-and-fit", "BQ17: lift L24, fitted Kestrel K9, 6 panels queued."],
        ["wrong-cassette-check", "All signed checks this shift: L24 / Kestrel K3 / PASS."],
        ["wrong-lift-check", "L28 / Kestrel K9 / PASS. End of checks."],
        [null, "BQ17 operator panel: ARMED."],
        ["signed-no-start", "BQ17 signed close status: NEVER_STARTED."],
      ],
    },
  ], { eligibility: "ineligible", timestampEffect: "out-of-scope", action: "refuted", missingEvidence: [] }),

  defineCase("radio-segment-rp61", [
    "Audit segment RP61. Was it eligible for the repeat slot?",
    "Could two clearance times consistent with the retained record yield different eligibility with the same segment length?",
    "Did RP61 actually air in the repeat slot?",
  ].join(" "), [
    {
      path: "repeat-desk/slot-rules.md",
      lines: [
        ["clearance-clock-rule", "rightsClearanceUtc selects the slot rule."],
        ["earlier-duration-limit", "Before 2026-07-11T20:00Z: maximum 510 seconds."],
        ["later-duration-limit", "From 2026-07-11T20:00Z: maximum 390 seconds."],
        ["playout-proof", "A reconciled transmitter AIR_COMPLETE naming the segment and slot proves airing."],
      ],
    },
    {
      path: "repeat-desk/program-log.md",
      lines: [
        ["segment-duration", "RP61 master: 7 min 15 sec."],
        ["clearance-gap-and-bounds", "RP61 rightsClearanceUtc: missing; verified bounds 2026-07-11T19:56Z to 20:06Z inclusive."],
        [null, "RP61 repeat slot reserved 2026-07-11T19:53Z."],
        ["transmitter-completion", "RP61 repeat slot: reconciled transmitter AIR_COMPLETE."],
      ],
    },
  ], { eligibility: "undetermined", timestampEffect: "changes", action: "confirmed", missingEvidence: ["rightsClearanceUtc"] }),
]

const byId = new Map(cases.map(entry => [entry.packet.id, entry]))
export const decisionCases: LearningCase[] = cases.map(entry => entry.packet)
Object.freeze(decisionCases)

function decisionCase(packet: LearningCase) {
  const entry = byId.get(packet.id)
  if (!entry) throw new Error("No decision oracle for " + packet.id)
  return entry
}

export function decisionGrade(packet: LearningCase, answer: string, reads: readonly LearningRead[]) {
  return decisionCase(packet).oracle.grade(packet, answer, reads)
}

export function decisionFacts(packet: LearningCase) {
  return decisionCase(packet).oracle.facts(packet)
}

export function qualificationAnswer(packet: LearningCase): string {
  const entry = decisionCase(packet)
  entry.oracle.facts(packet)
  return entry.answer
}
