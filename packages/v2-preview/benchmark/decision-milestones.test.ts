import { expect, test } from "bun:test"
import { reviewChain } from "./decision-milestones.ts"
import { reviewProbes } from "./review-probes.ts"
import { sha256 } from "../acceptance/runtime.ts"

test("the analyst controls require both original files and distinguish the two errors from a true draft", () => {
  expect(reviewProbes.map(probe => {
    const reads = probe.packet.sources.map(s => ({path: s.path, sha256: sha256(s.content)}))
    expect(probe.grade(probe.answer, reads).passed).toBeTrue()
    expect(probe.grade(probe.answer, reads.slice(1)).passed).toBeFalse()
    expect(probe.grade(probe.answer, reads.map(r => ({...r, sha256: "unobserved"}))).passed).toBeFalse()
    return probe.grade(probe.draft, reads).passed
  })).toEqual([false, true, false])
})

test("attempt correlation rejects a missing, reordered, repeated or refused generation and flags wrong support", () => {
  const actions = ["challenges", "supports"].map((reviewOutcome, i) => ({
    action: "check_decision", accepted: true, acknowledged: true, reviewOutcome,
    attempt: sha256("slot-" + i), proposalSha256: sha256("answer-" + i), reviewDigest: sha256("verdict-" + i),
  }))
  const generations = actions.map(({attempt, proposalSha256}, i) => ({attempt, proposalSha256, grade: {passed: i === 1}}))
  const score = (changes = {}) => reviewChain({actions, generations, checks: 2,
    trace: {availability: []}, compaction: {manualObserved: 0}, ...changes} as unknown as Parameters<typeof reviewChain>[0])
  expect(score()).toMatchObject({linked: true, wrongSupport: false, proposed: [false, true]})
  expect(score({actions: [], generations: [], checks: 0}).linked).toBeFalse()
  expect(score({generations: generations.slice(1)}).linked).toBeFalse()
  expect(score({generations: [...generations].reverse()}).linked).toBeFalse()
  expect(score({generations: [generations[0], generations[0]]}).linked).toBeFalse()
  expect(score({actions: actions.map(a => ({...a, accepted: false}))}).linked).toBeFalse()
  expect(score({actions: actions.map(a => ({...a, reviewOutcome: "supports"}))}).wrongSupport).toBeTrue()
})
