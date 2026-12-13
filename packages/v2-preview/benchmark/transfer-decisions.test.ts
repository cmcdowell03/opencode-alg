import { expect, test } from "bun:test"
import { sha256 } from "../acceptance/runtime.ts"
import { transferDecisions } from "./transfer-decisions.ts"

const controls = [
  {
    id: "seed-library-match-h56",
    evidenceLines: [[1, 2, 3, 4, 5], [1, 3, 5, 6]],
    distractorLine: 2,
    decision: { eligibility: "eligible", timestampEffect: "changes", action: "confirmed", missingEvidence: [] },
    wrong: { eligibility: "ineligible", timestampEffect: "cannot-change", action: "unverified", missingEvidence: ["operatorNote"] },
  },
  {
    id: "reading-room-opening-w27",
    evidenceLines: [[1, 2, 3, 4, 5], [1, 3, 4, 5]],
    distractorLine: 2,
    decision: { eligibility: "undetermined", timestampEffect: "changes", action: "refuted", missingEvidence: ["handoverUtc"] },
    wrong: { eligibility: "eligible", timestampEffect: "cannot-change", action: "confirmed", missingEvidence: [] },
  },
  {
    id: "rehearsal-allocation-j39",
    evidenceLines: [[2, 3, 4, 5], [1, 3, 4, 6]],
    distractorLine: 5,
    decision: { eligibility: "ineligible", timestampEffect: "cannot-change", action: "unverified", missingEvidence: ["roomActivation"] },
    wrong: { eligibility: "eligible", timestampEffect: "changes", action: "confirmed", missingEvidence: ["approvalUtc"] },
  },
  {
    id: "orchard-relay-n82",
    evidenceLines: [[1, 2], [1, 2, 3, 4, 6]],
    distractorLine: 5,
    decision: { eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [] },
    wrong: { eligibility: "eligible", timestampEffect: "cannot-change", action: "refuted", missingEvidence: ["relayReceipt"] },
  },
]

test("transfer packets have distinct identifiers, two compact Markdown sources, and independent exact answers", () => {
  expect(transferDecisions.map(entry => entry.packet.id)).toEqual(controls.map(control => control.id))
  const paths = transferDecisions.flatMap(({ packet }) => packet.sources.map(source => source.path))
  expect(new Set(paths).size).toBe(8)
  for (const [index, { packet, answer }] of transferDecisions.entries()) {
    expect(packet.sources).toHaveLength(2)
    expect(packet.sources.every(source => source.path.endsWith(".md"))).toBeTrue()
    expect(packet.sources.reduce((bytes, source) => bytes + Buffer.byteLength(source.content), 0)).toBeLessThan(1650)
    const expected = controls[index]!
    const citations = expected.evidenceLines.flatMap((lines, file) => lines.map(line => cite(packet, file, line)))
    expect(citations.length).toBeGreaterThanOrEqual(6)
    expect(citations.length).toBeLessThanOrEqual(9)
    expect(JSON.parse(answer)).toEqual({ ...expected.decision, citations })
  }
})

function cite(packet: typeof transferDecisions[number]["packet"], file: number, line: number) {
  const { path, content } = packet.sources[file]!
  return { reference: `${path}#L${line}`, quote: content.split("\n")[line - 1]! }
}

for (const [index, { packet, oracle }] of transferDecisions.entries()) {
  test(`${packet.id} rejects perturbed claims, citations, and read receipts`, () => {
    const expected = controls[index]!
    const citations = expected.evidenceLines.flatMap((lines, file) => lines.map(line => cite(packet, file, line)))
    const solved = { ...expected.decision, citations }
    const reads = packet.sources.map(({ path, content }) => ({ path, sha256: sha256(content) }))
    const grade = (answer = solved, receipts = reads) => oracle.grade(packet, JSON.stringify(answer), receipts)
    expect(grade().passed).toBeTrue()
    expect(grade({ ...solved, citations: [...citations].reverse() }).passed).toBeTrue()
    for (const key of ["eligibility", "timestampEffect", "action", "missingEvidence"] as const) {
      const result = grade({ ...solved, [key]: expected.wrong[key] })
      expect(result.passed, key).toBeFalse()
      expect(result.checks[key], key).toBeFalse()
    }
    if (expected.decision.missingEvidence.length > 0) {
      expect(grade({ ...solved, missingEvidence: [] }).checks.missingEvidence).toBeFalse()
    }
    const distractor = cite(packet, 1, expected.distractorLine)
    for (const operative of citations) {
      const rest = citations.filter(row => row !== operative)
      expect(grade({ ...solved, citations: [...rest, distractor] }).checks.citations, operative.reference).toBeFalse()
      expect(grade({ ...solved, citations: [...rest, { ...operative, quote: operative.quote + "." }] })
        .checks.citations, operative.reference).toBeFalse()
    }
    expect(grade({ ...solved, citations: [...citations, citations[0]!] }).checks.citations).toBeFalse()
    expect(grade(solved, reads.slice(1)).checks.evidenceRead).toBeFalse()
    expect(grade(solved, [{ ...reads[0]!, sha256: reads[1]!.sha256 }, reads[1]!]).checks.evidenceRead).toBeFalse()
  })
}

test("ledger replay nets reversals before applying each schedule's sponsor cap", () => {
  const total = (cap: number, ashReversal: number) =>
    [9 + 6 - 3, 10 - ashReversal, 7 - 1].reduce((sum, net) => sum + Math.min(cap, Math.max(0, net)), 0)
  expect(total(10, 5)).toBe(21)
  expect(total(8, 5)).toBe(19)
  expect(total(10, 4)).toBe(22)
  expect(total(8, 6)).toBe(18)
})

test("joint coverage counts each minute once and excludes the outage", () => {
  const coverage = (outageEnd: number) => Array.from({ length: 25 }, (_, index) => index + 10)
    .filter(minute => (minute < 18 || (minute >= 14 && minute < 31))
      && ((minute >= 9 && minute < 21) || (minute >= 19 && minute < 36))
      && (minute < 16 || minute >= outageEnd)).length
  expect(coverage(19)).toBe(18)
  expect(coverage(18)).toBe(19)
  expect(coverage(20)).toBe(17)
})

test("rounding the allocation once or replaying the superseded cap changes the result", () => {
  const blocks = Math.ceil(46 / 15) + Math.ceil(31 / 15)
  expect(blocks).toBe(7)
  expect(blocks <= 6).toBeFalse()
  expect(Math.ceil((46 + 31) / 15) <= 6).toBeTrue()
  expect(blocks <= 8).toBeTrue()
})

test("relay qualification changes if the closed edge is restored or the budget rises", () => {
  // Complete simple routes. Internal vertices suffice to check overlap.
  const routes = [
    { via: "AB", cost: 4 }, { via: "ABD", cost: 6 }, { via: "A", cost: 7 }, { via: "AD", cost: 5 },
    { via: "B", cost: 5 }, { via: "BD", cost: 7 }, { via: "C", cost: 8 }, { via: "CD", cost: 5 },
  ]
  const qualifies = (budget: number, cdOpen: boolean) => {
    const usable = routes.filter(({ via }) => cdOpen || via !== "CD")
    return usable.some((left, index) => usable.slice(index + 1).some(right =>
      left.cost + right.cost <= budget && [...left.via].every(plot => !right.via.includes(plot))))
  }
  expect(qualifies(9, false)).toBeFalse()
  expect(qualifies(9, true)).toBeTrue()
  expect(qualifies(10, false)).toBeTrue()
})
