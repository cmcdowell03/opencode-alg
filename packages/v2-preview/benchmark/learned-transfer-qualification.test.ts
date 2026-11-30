import { expect, test } from "bun:test"
import { qualifyComparison } from "./learned-transfer-run.ts"
import { matchedRoster } from "./learned-transfer-state.ts"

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
