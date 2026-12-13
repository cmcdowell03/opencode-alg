import { expect, test } from "bun:test"
import { reviewChain } from "./decision-milestones.ts"
import { reviewProbes } from "./review-probes.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { bindTargets, replication } from "./decision-replication.ts"

test("replication binds the source bytes and rejects duplicate cases, paths and citation keys", async () => {
  const { targets } = await replication()
  expect(targets).toHaveLength(4)
  for (const {packet, answer, oracle} of targets) {
    const reads = packet.sources.map(s => ({path: s.path, sha256: sha256(s.content)}))
    expect(oracle.grade(packet, answer, reads).passed).toBeTrue()
    expect(oracle.grade(packet, answer, reads.slice(1)).passed).toBeFalse()
    expect(oracle.grade(packet, answer.replace("#L", "#L0"), reads).passed).toBeFalse()
    expect(oracle.grade({...packet, prompt: "another question"}, answer, reads).passed).toBeFalse()
  }
  const cases = await Bun.file(new URL("./industrial-cases.json", import.meta.url)).json()
  expect(() => bindTargets([...cases.slice(0, 3), cases[0]])).toThrow()
  const [file, other] = cases[0].files
  file.lines = [["fact", "first"]]
  other.lines = [["fact", "second"]]
  expect(() => bindTargets(cases)).toThrow()
  other.lines = [["other", "second"]]
  other.path = file.path
  expect(() => bindTargets(cases)).toThrow()
  other.path = "../outside.md"
  expect(() => bindTargets(cases)).toThrow()
})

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
  const malformed = {...actions[0], accepted: false, reviewOutcome: undefined,
    attempt: undefined, error: "UNSUPPORTED_OR_INVALID_ACTION", proposalIssue: "missing"}
  expect(score({actions: [malformed, actions[1]], generations: generations.slice(1), checks: 1}))
    .toMatchObject({linked: false, reviews: ["UNSUPPORTED_OR_INVALID_ACTION", "supports"], proposed: [true]})
  expect(score({actions: actions.map(a => ({...a, reviewOutcome: "supports"}))}).wrongSupport).toBeTrue()
})
