import { expect, test } from "bun:test"
import { scoreScopePairs, type ScopeGradeRow } from "./decision-pairs.ts"
import { scopePairs } from "./decision-replication.ts"

const {rows: roster} = await scopePairs()
const repairCase = roster[0]!.entry.packet.id
const rows = roster.map(({entry, arm}) => {
  const repair = entry.packet.id === repairCase
  const reviewing = arm === "review"
  const passed = arm !== "recovery" || !repair
  return {id: entry.packet.id + "-" + arm, arm, controller: arm === "build" ? "build" : "alg-off",
    passed, decision: {passed}, cut: true, verified: reviewing, linked: reviewing, wrongSupport: false,
    proposed: reviewing ? repair ? [false, true] : [true] : [],
    reviews: reviewing ? repair ? ["challenges", "supports"] : ["supports"] : []}
})
const repair = rows.find(row => row.id === repairCase + "-review")!
const change = (patch: Partial<ScopeGradeRow>) => rows.map(row => row === repair ? {...row, ...patch} : row)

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

test("a verified repair cannot offset a lost success", async () => {
  const score = await scoreScopePairs(rows.map(row => row.arm !== "review" || row === repair ? row :
    {...row, passed: false, decision: {passed: false}, proposed: [true, false], reviews: ["challenges", "supports"]}))
  expect(score.events).toMatchObject({verifiedRepair: 1, correctToWrong: 3})
  expect(score.recovery.losses).toBe(3)
  expect(score.gate).toBe(false)
})
