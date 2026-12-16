import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { runLearnedTransferHost } from "./learned-transfer-host.ts"
import { fixtureProject } from "./turn-routing-host.ts"
import { delivered } from "./decision-recovery-run.ts"
import { reviewChain } from "./decision-milestones.ts"
import { reviewProbes } from "./review-probes.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { bindTargets, pairedTargets, replication, scopePairs } from "./decision-replication.ts"

test("two reversed scope pairs preserve source bytes, decision keys and all matched arms", async () => {
  const {rows} = await scopePairs()
  expect(rows).toHaveLength(12)
  for (const i of [0, 3, 6, 9]) {
    expect(rows.slice(i, i + 3).map(r => r.arm).sort()).toEqual(["build", "recovery", "review"])
    const {packet, oracle, answer} = rows[i]!.entry
    const reads = packet.sources.map(s => ({path: s.path, sha256: sha256(s.content)}))
    expect(oracle.grade(packet, answer, reads).passed).toBeTrue()
    const other = rows[i % 6 === 0 ? i + 3 : i - 3]!.entry
    expect(oracle.grade(packet, other.answer, reads).checks.action).toBeFalse()
  }
  const cases = await Bun.file(new URL("./scope-cases.json", import.meta.url)).json()
  for (const mutate of [
    (row: typeof cases[number]) => { row.files[0].lines[0][1] = "changing one observation" },
    (row: typeof cases[number]) => { row.decision.action = "confirmed" },
    (row: typeof cases[number]) => { row.question = cases[0].question },
  ]) {
    const copy = structuredClone(cases)
    mutate(copy[1])
    expect(() => pairedTargets(copy)).toThrow()
  }
})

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

const binary = process.env.LEARNED_TRANSFER_TEST_HOST
test.skipIf(!binary)("installed refused draft is diagnosable but never becomes a linked review", async () => {
  const root = await mkdtemp(join(resolve("."), ".lt-"))
  try {
    const bundle = join(root, "bundle")
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle])
    expect(await build.exited).toBe(0)
    const project = await fixtureProject(join(root, "project"))
    const p = reviewProbes[1]!
    const scripted = p.script()
    let seen = 0
    const result = await runLearnedTransferHost({binary: binary!, bundle, root: join(root, "host-run"), project,
      arm: "alg-off", fixture: p.packet, manualHandoff: true, postAnswerStudy: true,
      decisionRecovery: true, decisionCompletion: true, trace: {facts: p.facts, gradeDecision: p.grade},
      scripted: {answer: p.answer, respond(input) {
        if (input.phase === "decision-check") {
          if (++seen === 1) return {text: JSON.stringify({outcome: "supports", issue: "none", source: 1,
            quote: p.packet.sources[0]!.content, scope: [127]})}
          expect(JSON.stringify(input.messages)).toContain("Use only existing positive question clause numbers")
        }
        return scripted.respond!(input)
      }},
    })
    expect(result.problem).toBeNull()
    expect(seen).toBe(2)
    expect(reviewChain(result)).toMatchObject({linked: false, reviews: ["DECISION_CHECK_INVALID", "supports"],
      reviewDetails: ["reference", null], proposed: [null, true], refusedDrafts: [true, null]})
    expect(await delivered(project, result)).toBeTrue()
  } finally { await rm(root, {recursive: true, force: true}) }
}, 90_000)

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
  expect(score({actions: [{action: null, actionIssue: "missing"}, ...actions]}))
    .toMatchObject({linked: false, unknownActions: ["missing"], reviews: ["challenges", "supports"]})
  expect(score({actions: actions.map(a => ({...a, reviewOutcome: "supports"}))}).wrongSupport).toBeTrue()
  const failedCalculation = {...malformed, error: "DECISION_CALCULATION_INVALID", calculationIssue: "quote"}
  expect(score({actions: [failedCalculation, actions[1]], generations: generations.slice(1), calculations: 2, checks: 1}))
    .toMatchObject({linked: false, calculationIssues: ["quote", null], proposed: [null, true]})
  expect(score({calculations: 2, generations: [generations[1], generations[1]]}))
    .toMatchObject({linked: false, proposed: [null, null]})
  const measures = (changes = {}) => score({calculations: 2, generations: generations.map(g => ({...g,
    grade: {...g.grade, checks: {caseIdentity: true, evidenceRead: true, outputShape: true,
      measurements: g.grade.passed, ...changes}},
  }))}).measurementGrades
  expect(measures()).toEqual([false, true])
  for (const key of ["caseIdentity", "evidenceRead", "outputShape"])
    expect(measures({[key]: false})).toEqual([null, null])
})
