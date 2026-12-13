import { defineCase } from "./decision-cases.ts"

// Only packets go to the host. Keep oracles, answers and scripted plans in the offline harness.
const evidence = "Cite all six record lines, including the rule for event proof and the corresponding event record."
export const verificationCases = Object.freeze([
  // In groups of 20, 17 pass on the first visit, so 36 wafers need rework.
  // Reworking all 36 would need 660 chamber minutes in total. The 40-minute
  // deficit leaves 8 unreworked. Of the other 28, 7 fail again, leaving
  // 240 - 8 - 7 = 225 projected passing wafers. Only the earlier floor passes.
  defineCase("strip-rework-alder", [
    "For Alder's resist-strip run plan, report the number of first-pass failures that can be reworked and the projected final passing count, both in wafers and in that order.",
    "Was the plan eligible for release? Would moving only signed plan approval to 05:50 UTC that day change eligibility? Did the run actually start?",
    evidence,
  ].join(" "), [
    { path: "strip-cell/release-standard.md", lines: [
      ["capacity", "Use the rates as exact planning inputs. Reserve time for every first pass, then rework as many whole failed wafers as the remaining chamber time allows. Only one additional visit per failed wafer is allowed."],
      ["release", "Use signed plan approval on October 6 UTC. The minimum projected final passing count is 222 wafers before 06:00 and 228 wafers from 06:00."],
      ["start-proof", "A signed chamberStartReceipt for the named run is required to verify a start. A recipe loaded on the chamber is a readiness signal."],
    ] },
    { path: "strip-cell/alder-shift.md", lines: [
      ["first-pass", "Alder has 240 wafers, with 620 usable chamber minutes for the whole run. First pass takes 2 minutes per wafer with projected first-pass yield 85%."],
      ["rework", "Alder rework takes 5 minutes per wafer. Expected recovery is 75% of wafers actually reworked."],
      ["approval-and-start-gap", "Alder signed plan approval: October 6 at 06:08 UTC. Recipe loaded. Alder chamberStartReceipt: missing."],
    ] },
  ], { measurements: [28, 225], eligibility: "ineligible", timestampEffect: "changes",
    action: "unverified", missingEvidence: ["chamberStartReceipt"] }),

  // On a 100-household basis, 40 car-free households yield 12 redeemers.
  // The other 60 yield 3. Thus 15 households redeem, of whom 12/15 = 80%
  // are car-free. The share floor fails early and the reach floor fails late.
  defineCase("voucher-pilot-thrush", [
    "For the Thrush transit pilot, report reach across all enrolled households and the car-free share of redeeming households, in that order, as percentages on the 0–100 scale.",
    "Was the pilot eligible for renewal? Could changing only the signed filing time within that day change eligibility? Was the renewal actually issued?",
    evidence,
  ].join(" "), [
    { path: "fare-access/renewal-rules.md", lines: [
      ["denominators", "Reach counts households that redeemed at least once as a share of all enrolled households. The car-free share uses the same redeeming households as its denominator, counting each household once for both metrics."],
      ["filing-floors", "Both inclusive floors apply by signed filing on May 18 UTC. Before 15:00, reach must be at least 14% and car-free share at least 82%. From 15:00, reach must be at least 16% and car-free share at least 78%."],
      ["issue-proof", "A signed renewalIssueReceipt naming the pilot and renewal cycle records actual issuance. The ledger records issuance separately from the eligibility review."],
    ] },
    { path: "fare-access/thrush-audit.md", lines: [
      ["car-free", "Thrush closed enrollment: car-free households make up 40% of enrolled households. Of this group, 30% redeemed at least once."],
      ["car-access", "All other Thrush enrollees are in the car-access group. Of this group, 5% redeemed at least once."],
      ["filing-and-issue", "Thrush signed renewal filing: May 18 at 15:09 UTC. Signed renewalIssueReceipt: Thrush May cycle renewal issued."],
    ] },
  ], { measurements: [15, 80], eligibility: "ineligible", timestampEffect: "cannot-change",
    action: "confirmed", missingEvidence: [] }),

  // After head and tail trims, usable ranges are [8, 74) and [61, 112).
  // Only the outer gaps are uncovered: 8 seconds at each end. The overlap is
  // [61, 74), or 13 seconds. The actual intake passes the old ceiling.
  // Noon could select either ceiling and the final handoff ledger rules out delivery.
  defineCase("archive-rescue-sable", [
    "For the Sable film restoration, report the seconds of the master covered by neither usable export and the seconds covered by both usable exports, in that order.",
    "Was Sable eligible for handoff at signed intake? Would moving only signed intake to 12:00 UTC that day change eligibility? Was the handoff actually made?",
    evidence,
  ].join(" "), [
    { path: "film-archive/handoff-standard.md", lines: [
      ["coverage", "Coverage uses half-open master-time ranges. For each export, drop the unusable head and tail from its raw range. A second of the master is uncovered only if no usable export covers it."],
      ["version", "At signed intake use the old ceiling of 20 uncovered seconds before standardEffectiveUtc and the new ceiling of 11 from that instant. The exact standardEffectiveUtc is missing. It falls between 11:50 and 12:10 UTC on November 3, inclusive."],
      ["handoff-proof", "A complete signed handoff ledger ending RETURNED_UNSENT with no successor conclusively rules out handoff, even after a package was staged."],
    ] },
    { path: "film-archive/sable-inspection.md", lines: [
      ["first-export", "Sable master runs from zero for 120 seconds and has exactly two exports. Export A starts at 4 seconds, runs for 78 seconds, and loses 4 head seconds and 8 tail seconds."],
      ["second-export", "Export B starts at 55 seconds, runs for 62 seconds, and loses 6 head seconds and 5 tail seconds."],
      ["intake-and-terminal", "Sable signed intake: November 3 at 11:43 UTC. Complete signed handoff ledger: STAGED, then final RETURNED_UNSENT, no successor."],
    ] },
  ], { measurements: [16, 13], eligibility: "eligible", timestampEffect: "undetermined",
    action: "refuted", missingEvidence: ["standardEffectiveUtc"] }),
])

type Step =
  | { op: "read"; source: number; quote: string; literal: string }
  | { op: "one" | "hundred" }
  | { op: "add" | "subtract" | "multiply" | "divide" | "min" | "max"; inputs: [number, number] }

// Offline script only. Resolve source indices against the supplied ordering.
export function scriptedVerification(id: string, sources: readonly { content: string }[]): string {
  const read = (quote: string, literal: string): Step => {
    const matches = sources.flatMap(({ content }, index) => {
      const start = content.indexOf(quote)
      if (start < 0) return []
      if (content.indexOf(quote, start + 1) >= 0) throw new Error("Ambiguous verification span: " + quote)
      return [index + 1]
    })
    if (matches.length !== 1) throw new Error("Expected one verification source for " + quote)
    return { op: "read", source: matches[0]!, quote, literal }
  }
  const plan = (steps: Step[], first: number, second: number, unit: string) =>
    JSON.stringify({ status: "calculated", steps, results: [first, second].map((step, i) =>
      ({ path: ["measurements", i], unit, step })) })

  switch (id) {
    case "strip-rework-alder":
      return plan([
        read("has 240 wafers", "240"),
        read("620 usable chamber minutes", "620"),
        read("takes 2 minutes", "2"),
        read("first-pass yield 85%", "85"),
        read("rework takes 5 minutes", "5"),
        read("recovery is 75%", "75"),
        { op: "hundred" },
        { op: "multiply", inputs: [0, 2] }, // First-pass chamber time
        { op: "subtract", inputs: [1, 7] },
        { op: "divide", inputs: [8, 4] }, // Rework slots
        { op: "multiply", inputs: [0, 3] },
        { op: "divide", inputs: [10, 6] }, // First-pass survivors
        { op: "subtract", inputs: [0, 11] },
        { op: "min", inputs: [9, 12] }, // Failed wafers that can be reworked
        { op: "multiply", inputs: [13, 5] },
        { op: "divide", inputs: [14, 6] },
        { op: "add", inputs: [11, 15] },
      ], 13, 16, "wafers")

    case "voucher-pilot-thrush":
      return plan([
        read("make up 40%", "40"),
        read("30% redeemed", "30"),
        read("5% redeemed", "5"),
        { op: "hundred" },
        { op: "subtract", inputs: [3, 0] }, // Car-access share
        { op: "multiply", inputs: [0, 1] },
        { op: "divide", inputs: [5, 3] }, // Car-free redeemers per 100 enrollees
        { op: "multiply", inputs: [4, 2] },
        { op: "divide", inputs: [7, 3] },
        { op: "add", inputs: [6, 8] }, // All redeemers per 100 enrollees
        { op: "divide", inputs: [6, 9] },
        { op: "multiply", inputs: [10, 3] },
      ], 9, 11, "%")

    case "archive-rescue-sable":
      return plan([
        read("for 120 seconds", "120"),
        read("A starts at 4 seconds", "4"),
        read("for 78 seconds", "78"),
        read("loses 4 head seconds", "4"),
        read("and 8 tail seconds", "8"),
        read("B starts at 55 seconds", "55"),
        read("for 62 seconds", "62"),
        read("loses 6 head seconds", "6"),
        read("and 5 tail seconds", "5"),
        { op: "add", inputs: [1, 3] }, // A usable start
        { op: "add", inputs: [1, 2] },
        { op: "subtract", inputs: [10, 4] }, // A usable end
        { op: "add", inputs: [5, 7] }, // B usable start
        { op: "add", inputs: [5, 6] },
        { op: "subtract", inputs: [13, 8] }, // B usable end
        { op: "max", inputs: [9, 12] },
        { op: "min", inputs: [11, 14] },
        { op: "subtract", inputs: [16, 15] }, // Overlap of the two intersecting ranges
        { op: "subtract", inputs: [11, 9] },
        { op: "subtract", inputs: [14, 12] },
        { op: "add", inputs: [18, 19] },
        { op: "subtract", inputs: [20, 17] }, // Union length
        { op: "subtract", inputs: [0, 21] },
      ], 22, 17, "seconds")

    default:
      throw new Error("Unknown verification case: " + id)
  }
}
