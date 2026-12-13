import { expect, test } from "bun:test"
import { scoreScopePairs, type ScopeGradeRow } from "./decision-pairs.ts"
import { adjudicationPairs, assertRemainingUnissued, calculationPairs, claimPairs, pairedClaimTargets,
  remainingCalculations, remainingPairs, scopePairs, verificationPairs } from "./decision-replication.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { scriptedVerification, verificationCases } from "./verification-cases.ts"
import { compareCalculation, solveCalculation } from "../src/decision-calculation.ts"

const {rows: roster} = await scopePairs()
const repairCase = roster[0]!.entry.packet.id
const grades = (assignments: typeof roster) => assignments.map(({entry, arm}) => {
  const repair = entry.packet.id === assignments[0]!.entry.packet.id
  const reviewing = arm === "review"
  const passed = arm !== "recovery" || !repair
  return {id: entry.packet.id + "-" + arm, arm, controller: arm === "build" ? "build" : "alg-off",
    passed, decision: {passed}, cut: true, verified: reviewing, linked: reviewing, wrongSupport: false,
    coverage: [...(repair ? [null] : []), [entry.packet.id.endsWith("-limited") ? "excluded" : "requested",
      ...(entry.packet.prompt.includes("measurements (") ? ["requested"] : []),
      "requested", "requested", "requested", "requested"]],
    proposed: reviewing ? repair ? [false, true] : [true] : [],
    reviews: reviewing ? repair ? ["challenges", "supports"] : ["supports"] : []}
})
const rows = grades(roster)
const repair = rows.find(row => row.id === repairCase + "-review")!
const change = (patch: Partial<ScopeGradeRow>) => rows.map(row => row === repair ? {...row, ...patch} : row)

test("independent arithmetic requires each attempted calculation and exact external quantities", async () => {
  const {rows: trials} = await calculationPairs()
  expect(trials).toHaveLength(6)
  const qualified = grades(trials).map(row => row.arm !== "review" ? row : {...row,
    calculations:row.reviews.length, comparisons:row.reviews.map(v => v === "supports" ? "match" : "conflict")})
  expect((await scoreScopePairs(qualified, "calculation")).gate).toBeTrue()
  const tail = "calculation-remaining"
  const remaining = (await remainingCalculations()).rows
  expect(remaining.map(({entry,arm}) => entry.packet.id + "-" + arm)).toEqual(
    ["library-match-lantern-recovery","library-match-lantern-review","library-match-lantern-build"])
  const separate = await scoreScopePairs(qualified.slice(3), tail)
  expect(separate.assignments.every(a => !a.issues.length)).toBeTrue()
  expect(separate.events.verifiedRepair).toBe(0)
  expect((await scoreScopePairs(qualified, tail)).unknown).toHaveLength(3)
  expect((await scoreScopePairs(qualified.slice(3).map(r => ({...r, calculations:0})), tail)).gate).toBeFalse()
  for (const patch of [{calculations:1}, {comparisons:["conflict","none"]}, {comparisons:["unresolved","match"]}]) {
    const faulty = qualified.map(row => row.reviews.length === 2 ? {...row, ...patch} : row)
    expect((await scoreScopePairs(faulty, "calculation")).gate).toBeFalse()
  }
  const {packet, answer, oracle} = (await adjudicationPairs()).rows[0]!.entry
  const reads = packet.sources.map(s => ({path:s.path, sha256:sha256(s.content)}))
  expect(oracle.grade(packet, answer.replace("[45,", "[4.50e1,"), reads).passed).toBeTrue()
  expect(oracle.grade(packet, answer.replace("[45,", "[45.0000000000000001,"), reads).passed).toBeFalse()
})

test("verification packets have six distinct facts and exact arithmetic in either source order", () => {
  expect(new Set(verificationCases.map(c => c.packet.id)).size).toBe(3)
  for (const {packet, answer, oracle} of verificationCases) {
    const reads = packet.sources.map(s => ({path:s.path, sha256:sha256(s.content)}))
    expect(oracle.grade(packet, answer, reads).passed).toBeTrue()
    expect(new Set(oracle.facts(packet).map(f => JSON.stringify(f))).size).toBe(6)
    const wrong = JSON.parse(answer)
    wrong.measurements.reverse()
    expect(oracle.grade(packet, JSON.stringify(wrong), reads).checks.measurements).toBeFalse()
    const records = packet.sources.map(s => ({reference:s.path, content:s.content}))
    for (const sources of [records, [...records].reverse()]) {
      const script = scriptedVerification(packet.id, sources)
      expect(Buffer.byteLength(script)).toBeLessThanOrEqual(4096)
      const solution = solveCalculation(JSON.stringify({question:packet.prompt, sources}), script)
      expect(compareCalculation(solution, answer, sources)).toBe("match")
      expect(compareCalculation(solution, JSON.stringify(wrong), sources)).toBe("conflict")
    }
  }
})

test("a numerical correction requires an observed conflicting draft and preserves the whole eligible denominator", async () => {
  const {rows} = await verificationPairs()
  expect(rows).toHaveLength(9)
  const qualified = grades(rows).map(row => ({
    ...row, reviewOffered: row.arm === "review", recovered: row.arm === "build" ? 0 : 6,
    ...(row.arm === "review" && {calculations: row.reviews.length, measurementGrades: row.proposed,
      comparisons: row.reviews.map(v => v === "supports" ? "match" : "conflict")}),
  }))
  const score = (patch: Partial<ScopeGradeRow>) => scoreScopePairs(qualified.map(row =>
    row.reviews.length === 2 ? {...row, ...patch} : row), "verification")
  expect(await score({})).toMatchObject({gate: true,
    verification: {eligible: 3, offered: 3, firstComparable: 3, linked: 3, measurementRepairs: 1}})
  for (const patch of [{measurementGrades: [true, true]}, {measurementGrades: [null, true]},
    {measurementGrades: [false, null]}, {measurementGrades: undefined}, {comparisons: ["match", "match"]},
    {reviewOffered: false}, {recovered: 5}, {linked: false}, {verified: false}]) {
    expect(await score(patch)).toMatchObject({gate: false, verification: {measurementRepairs: 0}})
  }
  const missing = qualified.filter(row => row.reviews.length !== 2)
  expect(await scoreScopePairs(missing, "verification")).toMatchObject({gate: false,
    verification: {eligible: 3, offered: 2, linked: 2, measurementRepairs: 0}})
})

test("uses the frozen roster and scores strict grades against each comparator", async () => {
  const score = await scoreScopePairs([...rows].reverse())
  expect(score.gate).toBe(true)
  expect(score.events.verifiedRepair).toBe(1)
  expect(score.assignments.map(a => a.row)).toEqual(rows)
  expect(score.recovery).toMatchObject({wins: 1, losses: 0, ties: 3, missing: 0})
  expect(score.build).toMatchObject({wins: 0, losses: 0, ties: 4, missing: 0})
  const absent = await scoreScopePairs(rows.filter(row => row !== repair))
  expect(absent.assignments).toHaveLength(12)
  expect(absent.recovery.missing).toBe(1)
  expect(absent.build.missing).toBe(1)
  expect(absent.gate).toBe(false)
})

test("fails closed on ambiguous identity, handoff, grade or review evidence", async () => {
  for (const input of [[...rows, repair], [...rows, {...repair, id: "unknown"}],
    change({arm: "recovery"}), change({cut: false}), change({decision: {passed: false}}),
    change({proposed: [false, false]}), change({linked: false}), change({verified: false}),
    change({proposed: [false, false, true], reviews: ["challenges", "challenges", "supports"]}),
    change({reviews: ["supports", "challenges"], proposed: [true, false]}),
    change({reviews: ["challenges", "refused", "supports"], proposed: [false, false, true]}),
    change({proposed: [true], reviews: ["supports"]})]) {
    expect((await scoreScopePairs(input)).gate).toBe(false)
  }
  const unsupported = await scoreScopePairs(change({verified: false, proposed: [true, true]}))
  expect(unsupported.events).toMatchObject({correctChallenged: 1, unanswered: 1, verifiedRepair: 0})
  const missing = await scoreScopePairs(change({proposed: [null], reviews: ["missing"]}))
  expect(missing.events).toMatchObject({absentProposal: 0, ungradedProposals: 1})
  const skipped = await scoreScopePairs(change({proposed: [], reviews: [], linked: false, verified: false}))
  expect(skipped.events).toMatchObject({absentProposal: 1, ungradedProposals: 0})
  const wrong = await scoreScopePairs(change({proposed: [false, false, true], reviews: ["challenges", "supports", "supports"]}))
  expect(wrong.events).toMatchObject({wrongSupport: 1, verifiedRepair: 0})
})

test("losing a correct revision after a second challenge is visible even when both endpoints failed", async () => {
  const path = {passed: false, decision: {passed: false}, verified: false, reviews: ["challenges", "challenges"]}
  const score = await scoreScopePairs(change(path))
  expect(score.events).toMatchObject({lostCorrection: 1, correctToWrong: 0, correctChallenged: 1, verifiedRepair: 0})
  expect(score.gate).toBe(false)
  for (const patch of [{linked: false}, {proposed: [null, true]}, {proposed: [false, null]},
    {proposed: [true, true]}, {passed: true, decision: {passed: true}}]) {
    expect((await scoreScopePairs(change({...path, ...patch}))).events.lostCorrection).toBe(0)
  }
})

test("a verified repair cannot offset a lost success", async () => {
  const score = await scoreScopePairs(rows.map(row => row.arm !== "review" || row === repair ? row :
    {...row, passed: false, decision: {passed: false}, proposed: [true, false], reviews: ["challenges", "supports"]}))
  expect(score.events).toMatchObject({verifiedRepair: 1, correctToWrong: 3})
  expect(score.recovery.losses).toBe(3)
  expect(score.gate).toBe(false)
})

const claimIds = ["dispatch-full", "dispatch-limited", "archive-absent", "archive-proven"]
const claims = () => claimIds.map((id, i) => ({
  id, question: i === 0 ? "Was it eligible? Did dispatch execute?" : i === 1 ? "Was it eligible?" : "Did archiving complete?",
  files: [
    {path: "fixture/rule.md", lines: [["rule", "Use the signed decision."]]},
    {path: "fixture/log.md", lines: [["proof", i === 3 ? "Commit sealed." : "No signed commit."]]},
  ],
  decision: {eligibility: "eligible", timestampEffect: "cannot-change",
    action: ["refuted", "out-of-scope", "unverified", "confirmed"][i], missingEvidence: i === 2 ? ["commit"] : []},
}))

test("claims bind only the intended scope and proof contrasts", () => {
  const rows = pairedClaimTargets(claims())
  expect(rows).toHaveLength(12)
  expect(rows.filter((_, i) => i % 3 === 0).map(({entry, arm}) => [entry.packet.id, arm]))
    .toEqual(claimIds.map((id, i) => [id, ["build", "recovery", "review", "build"][i]!]))
  const mutations: ((rows: ReturnType<typeof claims>) => void)[] = [
    r => r.reverse(),
    r => { r[1]!.question = "Was another case eligible?" },
    r => { r[1]!.files[1]!.lines[0]![1] = "Different text." },
    r => { r[0]!.decision.action = "confirmed" },
    r => { r[1]!.decision.eligibility = "ineligible" },
    r => { r[3]!.question += " When?" },
    r => { r[3]!.files[0]!.path = "fixture/other.md" },
    r => { r[3]!.files[1]!.lines[0]![0] = "other-proof" },
    r => { r[3]!.files[1]!.lines[0]![1] = "No signed commit." },
    r => { r[3]!.files[0]!.lines[0]![1] = "Different rule." },
    r => { r[3]!.decision.timestampEffect = "changes" },
    r => { r[2]!.decision.missingEvidence.push("second") },
    r => { r[3]!.decision.missingEvidence.push("commit") },
  ]
  for (const mutate of mutations) {
    const rows = claims()
    mutate(rows)
    expect(() => pairedClaimTargets(rows)).toThrow()
  }
})

test("claims scoring selects its own frozen assignments", async () => {
  const input = grades((await claimPairs()).rows)
  const score = await scoreScopePairs(input, "claims")
  expect(score.gate).toBe(true)
  for (const coverage of [[], [["requested", "excluded", "requested", "requested", "requested"]]]) {
    const wrong = input.map(row => row.id === "dispatch-limited-review" ? {...row, coverage} : row)
    expect((await scoreScopePairs(wrong, "claims")).gate).toBe(false)
  }
  expect(score.assignments.map(a => a.id)).toEqual(input.map(row => row.id))
  expect((await scoreScopePairs(input)).gate).toBe(false)
})

test("adjudication preserves matched inputs, literal identifiers and the exclusion on the reversed pair", async () => {
  const {rows} = await adjudicationPairs()
  const input = grades(rows)
  expect(rows).toHaveLength(12)
  expect((await scoreScopePairs(input, "adjudication")).gate).toBeTrue()
  expect((await scoreScopePairs(input, "claims")).gate).toBeFalse()
  for (const i of [0, 3, 6, 9]) {
    const {packet, answer, oracle} = rows[i]!.entry
    const reads = packet.sources.map(s => ({path: s.path, sha256: sha256(s.content)}))
    expect(rows.slice(i, i + 3).map(r => r.arm).sort()).toEqual(["build", "recovery", "review"])
    expect(packet.prompt).not.toMatch(/check_decision|ALG-Scope|method_save/)
    expect(packet.prompt).toContain("measurements (")
    expect(oracle.grade(packet, answer, reads).passed).toBeTrue()
    const expected = i < 6 ? [45, 61] : [0.83856, 0.83956]
    expect(JSON.parse(answer).measurements).toEqual(expected)
    for (const measurements of [undefined, [], expected.map(String), [...expected].reverse(),
      [...expected, 0], i < 6 ? [41, 61] : [0.84, 0.841]]) {
      const bad = oracle.grade(packet, JSON.stringify({...JSON.parse(answer), measurements}), reads)
      expect(bad.checks).toMatchObject({eligibility: true, timestampEffect: true, measurements: false})
      expect(bad.passed).toBeFalse()
    }
    const other = rows[i % 6 === 0 ? i + 3 : i - 3]!.entry
    expect(oracle.grade(packet, other.answer, reads).checks.action).toBeFalse()
    if (i === 9) {
      const draft = JSON.parse(answer)
      draft.missingEvidence[0] = "signed " + draft.missingEvidence[0]
      const bad = oracle.grade(packet, JSON.stringify(draft), reads)
      expect(bad.checks).toMatchObject({action: true, eligibility: true, timestampEffect: true, missingEvidence: false})
      expect(bad.passed).toBeFalse()
    }
  }
  const falseScope = input.map(r => r.id === "change-limited-review" ?
    {...r, coverage: [null, Array(6).fill("requested")]} : r)
  expect((await scoreScopePairs(falseScope, "adjudication")).events.verifiedRepair).toBe(0)
})

test("remaining preserves the claims suffix and rejects overlap or pooled scoring", async () => {
  const claims = grades((await claimPairs()).rows)
  const input = grades((await remainingPairs()).rows)
  const ids = input.map(row => row.id)
  const issued = ["dispatch-full-build", "dispatch-full-recovery", "dispatch-full-review"]
  expect(ids).toHaveLength(9)
  expect([...issued, ...ids]).toEqual(claims.map(row => row.id))
  assertRemainingUnissued([...issued].reverse(), ids)
  expect(() => assertRemainingUnissued([...issued, ids[0]!], ids)).toThrow(/overlap/)
  expect(() => assertRemainingUnissued(issued.slice(1), ids)).toThrow(/issuance/)
  const score = await scoreScopePairs(input, "remaining")
  expect(score.gate).toBe(true)
  expect(score.recovery.pairs).toHaveLength(3)
  expect(score.build.pairs).toHaveLength(3)
  expect((await scoreScopePairs([...input, ...claims.slice(0, 3)], "remaining")).gate).toBe(false)
  const wrong = input.map(row => row.id === "dispatch-limited-review" ? {...row, coverage: []} : row)
  expect((await scoreScopePairs(wrong, "remaining")).gate).toBe(false)
})
