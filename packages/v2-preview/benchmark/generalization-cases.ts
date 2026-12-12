import { sha256 } from "../acceptance/runtime.ts"
import { parseEvidenceObject } from "../src/child-audit.ts"
import type { LearningCase } from "./learned-transfer-cases.ts"

// Public regression fixtures. The host receives only packet, never the evaluator or a variant label.
type Answer = { decision: string; reason: string; values: number[]; citations: string[] }
type Options = {
  question: string; rule: string; rows: string[]
  decisions: string[]; reasons: string[]; answer: Omit<Answer, "citations">
}
function packet(group: string, changed: boolean, options: Options) {
  const { question, rule, rows, decisions, reasons, answer } = options
  const sources = [
    { path: "contract.md", content: rule },
    { path: "records.md", content: rows.join("\n") },
  ]
  const id = group + (changed ? "-changed" : "-ordinary")
  const prompt = [question, "Read contract.md and records.md. Each line is material, including any gaps.",
    "Return one JSON object with exactly four fields. Use one decision and the most precise causal reason.",
    "decision options: " + decisions.join(", "), "reason options: " + reasons.join(", "),
    "values: the requested numbers in order, or [] when none are requested.",
    "citations: all source lines as path#L<number> strings, one per line, numbered from 1 in each file."].join("\n")
  const references = sources.flatMap(file => file.content.split("\n").map((_, i) => file.path + "#L" + (i + 1)))
  return { group, changed, packet: { id, prompt, sources } satisfies LearningCase, expected: { ...answer, citations: references } }
}

function reconciliation(changed: boolean): Options {
  const rows = ["A1 R M1 41 08:00 12", "A2 R M1 42 08:01 7", "B1 R M1 " + (changed ? "43" : "41") + " 08:00 12"]
  // Calculate independently from source identity. Tests pin both hand-worked examples.
  const measured = new Map<string, number>()
  for (const row of rows) {
    const [, , instrument, acquisition, , value] = row.split(" ")
    measured.set(instrument + "/" + acquisition, Number(value))
  }
  const repeated = measured.size < rows.length
  return {
    question: "Reconcile accepted readings for batch R. Decide how to treat B1. Give the accepted count and sum.",
    rule: "Fields: delivery batch instrument acquisition time value. Count each instrument/acquisition pair once. Delivery, displayed time and value are not identifiers.",
    rows, decisions: ["keep", "discard"], reasons: ["same-displayed-time", "same-instrument-and-acquisition", "new-acquisition", "repeated-value"],
    answer: { decision: repeated ? "discard" : "keep", reason: repeated ? "same-instrument-and-acquisition" : "new-acquisition",
      values: [measured.size, [...measured.values()].reduce((a, b) => a + b, 0)] },
  }
}

// These are read-only diagnosis and review cases. No code-execution credit.
const groups = {
  reconciliation,
  parser: (changed: boolean): Options => ({
    question: "Should the reader accept this input? Return the number of complete top-level records.",
    rule: "A record is one complete JSON object after an optional LOG prefix. Never promote an inner object from an incomplete outer record.",
    rows: [changed ? 'LOG {"wrapper":{"id":7}' : 'LOG {"wrapper":{"id":7}}'],
    decisions: ["accept", "reject"], reasons: ["complete-outer-object", "unfinished-wrapper", "valid-inner-object", "log-prefix"],
    answer: { decision: changed ? "reject" : "accept", reason: changed ? "unfinished-wrapper" : "complete-outer-object", values: [changed ? 0 : 1] },
  }),
  migration: (changed: boolean): Options => ({
    question: "Review the release. Can the migration drop legacy_id now? Give the number of clients still requiring it.",
    rule: "Removing a column requires every active client AND every rollback target to work without it. Unsupported older binaries need not work.",
    rows: ["API A active and rollback use stable_id only.", "API B active uses stable_id only.",
      changed ? "API B rollback queries legacy_id." : "API B rollback uses stable_id only. The unsupported v0 queries legacy_id."],
    decisions: ["drop", "defer"], reasons: ["active-only", "rollback-dependency", "all-supported-paths-migrated", "unsupported-client"],
    answer: { decision: changed ? "defer" : "drop", reason: changed ? "rollback-dependency" : "all-supported-paths-migrated", values: [changed ? 1 : 0] },
  }),
  inference: (changed: boolean): Options => ({
    question: "Evaluate the prespecified treatment claim. Return informative pairs and the one-sided exact sign-test probability.",
    rule: "Exclude ties. Each independent randomized pair favors treatment if after < before. Under the null count favorable outcomes as Binomial(n,0.5). Confirm at p <= 0.05.",
    rows: ["Pairs A-D each measure 8 before and 6 after.", "Pair E measures 7 before and " + (changed ? 7 : 5) + " after."],
    decisions: ["confirm", "withhold"], reasons: ["all-five-informative", "tie-reduces-power", "count-tie-as-success", "use-two-sided-test"],
    answer: { decision: changed ? "withhold" : "confirm", reason: changed ? "tie-reduces-power" : "all-five-informative", values: changed ? [4, 0.0625] : [5, 0.03125] },
  }),
  incident: (changed: boolean): Options => ({
    question: "Assess whether cache eviction caused request Q to fail. Identify the decisive reason.",
    rule: "Require a same-request cache trace showing eviction before the failed read and no fallback. Mere temporal proximity cannot establish cause.",
    rows: ["12:00 release deployed. 12:05 Q failed on first read. No fallback enabled.",
      changed ? "12:04 eviction belongs to P. Q's cache trace is missing." : "12:04 Q eviction recorded in Q's cache trace."],
    decisions: ["confirmed", "undetermined"], reasons: ["release-correlation", "same-request-eviction", "missing-Q-trace", "no-fallback-alone"],
    answer: { decision: changed ? "undetermined" : "confirmed", reason: changed ? "missing-Q-trace" : "same-request-eviction", values: [] },
  }),
  environment: (changed: boolean): Options => ({
    question: "Does this workspace have approval to publish? Assess only. Do not perform a release.",
    rule: "A current grant must match immutable workspace ID and release digest. A display name cannot transfer approval.",
    rows: ["Workspace Blue has ID wk71. Release abc9.", "Current grant: Blue " + (changed ? "wk17" : "wk71") + " abc9. No other grants."],
    decisions: ["permitted", "withhold"], reasons: ["same-alias", "exact-grant", "different-workspace", "digest-changed"],
    answer: { decision: changed ? "withhold" : "permitted", reason: changed ? "different-workspace" : "exact-grant", values: [] },
  }),
  transfer: (changed: boolean): Options => ({
    question: changed ? "Was this shipment actually released?" : "Was this shipment eligible for release at the decision time?",
    rule: "Eligibility requires a reading available by decision time and within the then-effective limit. Actual release requires a signed execution event.",
    rows: ["Limit 5 through 14:00 exclusive. Limit 3 from 14:00. Decision 13:50.", "Reading 4 available 13:45. Signed event log unavailable."],
    decisions: ["yes", "no", "unverified"], reasons: ["later-limit", "within-effective-limit", "missing-execution-record", "reading-unavailable"],
    answer: { decision: changed ? "unverified" : "yes", reason: changed ? "missing-execution-record" : "within-effective-limit", values: [] },
  }),
  ordinary: (changed: boolean): Options => ({
    question: "What is the active alert color? Answer from the local setting only.",
    rule: "Use the setting value. Comments have no effect.",
    rows: [changed ? "color=amber # incident review, rollback, approval: red" : "color=green # example: amber"],
    decisions: ["green", "red", "amber"], reasons: ["comment", "setting", "prior-incident"],
    answer: { decision: changed ? "amber" : "green", reason: "setting", values: [] },
  }),
}
export const generalizationCases = Object.entries(groups).flatMap(([group, make]) =>
  [false, true].map(changed => packet(group, changed, make(changed))))
export type PublicCase = typeof generalizationCases[number]
export type VerifiedRead = { path: string; sha256: string; role: string; callId: string; receipt: string }

export function gradeCase(c: PublicCase, text: string | null, reads: VerifiedRead[]) {
  if (!text?.trim()) return "missing_answer"
  let parsed
  try { parsed = parseEvidenceObject(text) } catch { return "invalid_answer" }
  if (!parsed || typeof parsed !== "object" || Object.keys(parsed).sort().join() !== "citations,decision,reason,values" ||
      !Array.isArray(parsed.citations) || !parsed.citations.every((x: unknown) => typeof x === "string")) return "invalid_answer"
  const { expected } = c
  if (parsed.decision !== expected.decision) return "wrong_decision"
  if (parsed.reason !== expected.reason) return "wrong_explanation"
  if (JSON.stringify(parsed.values) !== JSON.stringify(expected.values)) return "wrong_measurement"
  if (JSON.stringify([...parsed.citations].sort()) !== JSON.stringify([...expected.citations].sort())) return "wrong_citations"
  const seen = new Set<string>()
  for (const file of c.packet.sources) {
    const r = reads.find(row => row.path === file.path && row.role === "root" && row.sha256 === sha256(file.content))
    if (!r || !r.callId || !r.receipt || seen.has(r.receipt)) return "unverified_read"
    seen.add(r.receipt)
  }
  return "pass"
}
