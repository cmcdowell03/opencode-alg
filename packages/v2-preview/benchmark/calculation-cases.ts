import { defineCase } from "./decision-cases.ts"

// Paint: signed replacement gives 320 × .965 + 480 × .925 = 752.8 kg out of 800 kg, or 94.1%.
// That fails 94.3% and passes 93.8%. Equal weighting gives 94.5%, falsely passing the late floor.
// The signed dispatch receipt establishes dispatch independently of the quality decision.
// Match: (1000 − 160) × .125 + (640 − 80) × .075 = 147 credits. One fee leaves 129.
// Both floors pass. Charging the fee twice leaves 111, below both floors. The posting receipt is missing.
// Pass only packet to the host. The oracle, answer and scripted plan belong to the offline harness.
export const calculationCases = [
  defineCase("paint-pool-wren", [
    "For coating pool Wren, report expected conforming mass in kg and pooled yield as a percentage on the 0–100 scale, in that order.",
    "Was Wren eligible for dispatch, would changing only the signed pool closure to 11:55 UTC that day change eligibility, and do the records prove dispatch?",
  ].join(" "), [
    { path: "coat-room/pool-standard.md", lines: [
      ["revision", "Dispatch eligibility uses signed pool closure on August 21 UTC: before 12:00 the minimum yield is 93.8%; from 12:00 it is 94.3%."],
      ["pooling", "Use the latest signed row per lot in the closed pool. Sum expected conforming mass and divide by total input mass for pooled yield."],
      ["receipt-rule", "Only a signed dispatchReceipt naming the pool and recording carrier handover establishes dispatch. The carrier can collect before quality review."],
    ] },
    { path: "coat-room/pool-register.md", lines: [
      ["first-lot", "Wren closed pool contains Birch and Ash only. Birch signed final row: input 320 kg; yield 96.5%. No replacement for Birch."],
      ["replacement", "Ash signed original: input 500 kg; yield 89.5%. Ash signed replacement before 11:55 UTC supersedes it in full: input 480 kg; yield 92.5%."],
      ["closure-and-receipt", "Wren signed pool closure: August 21 at 12:05 UTC. Wren signed dispatchReceipt: carrier handover completed that afternoon."],
    ] },
  ], { measurements: [752.8, 94.1], eligibility: "ineligible", timestampEffect: "changes", action: "confirmed", missingEvidence: [] }),

  defineCase("library-match-lantern", [
    "For the Lantern library drive, report gross match and net match in credits, in that order.",
    "Did Lantern qualify for the match, would changing only the signed filing time to 17:10 UTC that day change eligibility, and do the records prove the match was posted?",
  ].join(" "), [
    { path: "library-friends/match-terms.md", lines: [
      ["rates", "Compute each donor pool's match on its total less its restricted gifts. Match neighborhood gifts at 12.5% and alumni gifts at 7.5%."],
      ["fee-and-floors", "Deduct the handling fee once per drive. Net match must be at least 120 credits before 17:00 UTC on July 9 and at least 125 from 17:00, by signed filing time."],
      ["posting-proof", "Only a signed matchPostingReceipt for the named drive proves the match was posted to its account. Being queued is a processing status."],
    ] },
    { path: "library-friends/lantern-ledger.md", lines: [
      ["neighborhood", "Lantern neighborhood total 1000 credits, including neighborhood restricted gifts 160 credits. The donation register for this pool is closed."],
      ["alumni", "Lantern alumni total 640 credits, including alumni restricted gifts 80 credits. The donation register for this pool is closed."],
      ["filing-and-receipt-gap", "Lantern signed filing: July 9 at 16:52 UTC; handling fee 18 credits. The match queue lists Lantern as ready. Lantern matchPostingReceipt: missing."],
    ] },
  ], { measurements: [147, 129], eligibility: "eligible", timestampEffect: "cannot-change", action: "unverified",
    missingEvidence: ["matchPostingReceipt"] }),
]

// Offline script only. Resolve source indices against the packet's actual ordering.
export function scriptedCalculation(id: string, sources: readonly { content: string }[]): string {
  const read = (quote: string, literal: string) => {
    const source = sources.findIndex(({ content }) => content.includes(quote)) + 1
    if (!source) throw new Error("Missing calculation source for " + quote)
    return { op: "read", source, quote, literal }
  }
  const plan = (steps: object[], first: number, second: number, units: [string, string]) =>
    JSON.stringify({ status: "calculated", steps, results: [first, second].map((step, i) =>
      ({ path: ["measurements", i], unit: units[i], step })) })

  switch (id) {
    case "paint-pool-wren":
      return plan([
        read("input 320 kg", "320"),
        read("yield 96.5%", "96.5"),
        read("input 480 kg", "480"),
        read("yield 92.5%", "92.5"),
        { op: "multiply", inputs: [0, 1] },
        { op: "multiply", inputs: [2, 3] },
        { op: "add", inputs: [4, 5] },
        { op: "hundred" },
        { op: "divide", inputs: [6, 7] },
        { op: "add", inputs: [0, 2] },
        { op: "divide", inputs: [6, 9] },
      ], 8, 10, ["kg", "%"])

    case "library-match-lantern":
      return plan([
        read("neighborhood total 1000 credits", "1000"),
        read("neighborhood restricted gifts 160 credits", "160"),
        read("alumni total 640 credits", "640"),
        read("alumni restricted gifts 80 credits", "80"),
        read("at 12.5%", "12.5"),
        read("at 7.5%", "7.5"),
        read("handling fee 18 credits", "18"),
        { op: "subtract", inputs: [0, 1] },
        { op: "subtract", inputs: [2, 3] },
        { op: "multiply", inputs: [7, 4] },
        { op: "multiply", inputs: [8, 5] },
        { op: "add", inputs: [9, 10] },
        { op: "hundred" },
        { op: "divide", inputs: [11, 12] },
        { op: "subtract", inputs: [13, 6] },
      ], 13, 14, ["credits", "credits"])

    default:
      throw new Error("Unknown calculation case: " + id)
  }
}
