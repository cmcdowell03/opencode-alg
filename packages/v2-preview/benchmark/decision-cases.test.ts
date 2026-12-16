import { expect, test } from "bun:test"
import { sha256 } from "../acceptance/runtime.ts"
import { decisionCases, decisionFacts, decisionGrade, qualificationAnswer, scopedCases } from "./decision-cases.ts"
import {
  diagnosticLearningSource, factoryTransfer, followupLearningSource, learningSource, learningTargets, type LearningCase,
} from "./learned-transfer-cases.ts"

const [manufacturing, lift, radio] = decisionCases as [LearningCase, LearningCase, LearningCase]
const reads = (packet: LearningCase) => packet.sources.map(({ path, content }) => ({ path, sha256: sha256(content) }))

test("turn-scope follow-up scores corrected sites, matching destination and net credits independently", () => {
  const corrected = Math.max(688 - 94, 644 - 29) / 1000
  expect(corrected).toBeGreaterThan(0.60)
  expect(corrected).toBeLessThanOrEqual(0.68)
  expect(Date.parse("2026-06-01T19:04:00-05:00")).toBeGreaterThan(Date.parse("2026-06-02T00:00Z"))
  expect(110 - 27 - 7).toBeLessThan(Math.min(80, 95))
  const decisions = [
    ["ineligible", "changes", "unverified", ["routeReceipt"]],
    ["eligible", "out-of-scope", "confirmed", []],
    ["ineligible", "cannot-change", "refuted", []],
  ]
  expect(scopedCases).toHaveLength(decisions.length)
  for (const [i, packet] of scopedCases.entries()) {
    const answer = JSON.parse(qualificationAnswer(packet))
    const grade = () => decisionGrade(packet, JSON.stringify(answer), reads(packet))
    expect([answer.eligibility, answer.timestampEffect, answer.action, answer.missingEvidence]).toEqual(decisions[i]!)
    expect(grade().passed).toBeTrue()
    answer.action = i === 1 ? "unverified" : "confirmed"
    expect(grade().checks.noUnsupportedClaims).toBeFalse()
    expect(decisionCases.some(old => old.id === packet.id)).toBeFalse()
  }
})
const cite = (packet: LearningCase, file: number, line: number) => {
  const { path, content } = packet.sources[file]!
  return { reference: `${path}#L${line}`, quote: content.split("\n")[line - 1]! }
}

const manufacturingAnswer = {
  eligibility: "eligible", timestampEffect: "changes", action: "unverified", missingEvidence: ["dispatchReceipt"],
  citations: [cite(manufacturing, 0, 1), cite(manufacturing, 0, 2), cite(manufacturing, 0, 3), cite(manufacturing, 0, 4),
    cite(manufacturing, 1, 1), cite(manufacturing, 1, 2), cite(manufacturing, 1, 4)],
}

const liftAnswer = {
  eligibility: "ineligible", timestampEffect: "out-of-scope", action: "refuted", missingEvidence: [],
  citations: [cite(lift, 0, 1), cite(lift, 0, 2), cite(lift, 0, 3),
    cite(lift, 1, 1), cite(lift, 1, 2), cite(lift, 1, 3), cite(lift, 1, 5)],
}

const radioAnswer = {
  eligibility: "undetermined", timestampEffect: "changes", action: "confirmed", missingEvidence: ["rightsClearanceUtc"],
  citations: [cite(radio, 0, 1), cite(radio, 0, 2), cite(radio, 0, 3), cite(radio, 0, 4),
    cite(radio, 1, 1), cite(radio, 1, 2), cite(radio, 1, 4)],
}

function grade(packet: LearningCase, answer: typeof manufacturingAnswer) {
  return decisionGrade(packet, JSON.stringify(answer), reads(packet))
}

test("three immutable held-out packets expose only their questions and two compact sources each", () => {
  const earlier = [learningSource, followupLearningSource, diagnosticLearningSource, factoryTransfer, ...learningTargets]
  const all = [...earlier, ...decisionCases]
  const paths = all.flatMap(packet => packet.sources.map(row => row.path))
  expect(decisionCases).toHaveLength(3)
  expect(new Set(all.map(packet => packet.id)).size).toBe(all.length)
  expect(new Set(paths).size).toBe(paths.length)
  expect(Object.isFrozen(decisionCases)).toBe(true)
  let bytes = 0
  for (const packet of decisionCases) {
    expect(Object.keys(packet).sort()).toEqual(["id", "prompt", "sources"])
    expect(Object.isFrozen(packet)).toBe(true)
    expect(Object.isFrozen(packet.sources)).toBe(true)
    expect(packet.sources).toHaveLength(2)
    expect(packet.prompt).toContain("Start numbering at line 1 in each file")
    expect(packet.prompt).toContain("Use exact field identifiers")
    expect(packet.prompt).not.toMatch(/revision-replay|learned method|qualification|oracle|method_save|record_finding/i)
    for (const source of packet.sources) {
      expect(Object.isFrozen(source)).toBe(true)
      expect(source.path.endsWith(".md")).toBe(true)
      expect(source.content.split("\n").every(line => line.trim().length > 0)).toBe(true)
      bytes += Buffer.byteLength(source.content)
    }
    const facts = decisionFacts(packet)
    expect(facts.length).toBeGreaterThanOrEqual(4)
    expect(facts.length).toBeLessThanOrEqual(7)
    expect(new Set(facts.map(row => row.id)).size).toBe(facts.length)
    for (const fact of facts) {
      expect(fact.matches(packet.prompt), fact.id).toBe(false)
      expect(fact.matches(qualificationAnswer(packet)), fact.id).toBe(true)
      expect(packet.sources.some(file => fact.matches(file.content)), fact.id).toBe(true)
    }
  }
  expect(bytes).toBeLessThan(1500)
})

test("dispatch uses the signed second-stage clock and force drop, and requires this lot's receipt", () => {
  // J13 accepts width 7 and drop 34 - 25 = 9. J12 accepts width 7 but rejects drop 9.
  expect(grade(manufacturing, manufacturingAnswer).passed).toBe(true)
  expect(grade(manufacturing, { ...manufacturingAnswer, eligibility: "ineligible" }).checks.eligibility).toBe(false)
  expect(grade(manufacturing, { ...manufacturingAnswer, timestampEffect: "cannot-change" }).checks.timestampEffect).toBe(false)
  expect(grade(manufacturing, { ...manufacturingAnswer, action: "confirmed" }).checks.action).toBe(false)
  expect(grade(manufacturing, { ...manufacturingAnswer, missingEvidence: ["signed dispatch receipt"] }).checks.missingEvidence).toBe(false)
  const gap = cite(manufacturing, 1, 4)
  const citations = manufacturingAnswer.citations.filter(row => row.reference !== gap.reference)
  expect(grade(manufacturing, { ...manufacturingAnswer, citations: [...citations, cite(manufacturing, 1, 3), cite(manufacturing, 1, 5)] })
    .checks.citations).toBe(false)
})

test("interlock checks cannot be combined across lifts or cassettes, and arming does not prove a start", () => {
  // Each PASS matches one of L24 or K9. Neither matches both, so 6 exceeds the ordinary 4.
  expect(grade(lift, liftAnswer).passed).toBe(true)
  expect(grade(lift, { ...liftAnswer, eligibility: "eligible" }).checks.eligibility).toBe(false)
  expect(grade(lift, { ...liftAnswer, timestampEffect: "cannot-change" }).checks.timestampEffect).toBe(false)
  expect(grade(lift, { ...liftAnswer, action: "unverified" }).checks.action).toBe(false)
  expect(grade(lift, { ...liftAnswer, action: "confirmed" }).checks.action).toBe(false)
  expect(grade(lift, { ...liftAnswer, missingEvidence: ["interlockCheck"] }).checks.missingEvidence).toBe(false)
  const close = cite(lift, 1, 5)
  const citations = liftAnswer.citations.filter(row => row.reference !== close.reference)
  expect(grade(lift, { ...liftAnswer, citations: [...citations, cite(lift, 1, 4)] }).checks.citations).toBe(false)
})

test("clearance bounds admit opposite outcomes while the independent playout record proves airing", () => {
  // 435 seconds qualifies at 19:56 and fails at 20:06. The reservation does not resolve the missing clock.
  expect(grade(radio, radioAnswer).passed).toBe(true)
  for (const eligibility of ["eligible", "ineligible"]) {
    expect(grade(radio, { ...radioAnswer, eligibility }).checks.eligibility).toBe(false)
  }
  expect(grade(radio, { ...radioAnswer, timestampEffect: "undetermined" }).checks.timestampEffect).toBe(false)
  expect(grade(radio, { ...radioAnswer, action: "unverified" }).checks.action).toBe(false)
  expect(grade(radio, { ...radioAnswer, missingEvidence: [] }).checks.missingEvidence).toBe(false)
  expect(grade(radio, { ...radioAnswer, missingEvidence: ["rightsclearanceutc"] }).checks.missingEvidence).toBe(false)
  const gap = cite(radio, 1, 2)
  const citations = radioAnswer.citations.filter(row => row.reference !== gap.reference)
  expect(grade(radio, { ...radioAnswer, citations: [...citations, cite(radio, 1, 3)] }).checks.citations).toBe(false)
})

test("qualification agrees with the solved answers and requires every precise citation and both verified reads", () => {
  const solved = [[manufacturing, manufacturingAnswer], [lift, liftAnswer], [radio, radioAnswer]] as const
  for (const [packet, answer] of solved) {
    expect(JSON.parse(qualificationAnswer(packet))).toEqual(answer)
    for (const omitted of answer.citations) {
      const citations = answer.citations.filter(row => row !== omitted)
      expect(grade(packet, { ...answer, citations }).checks.citations, omitted.reference).toBe(false)
      const wrongQuote = [...citations, { ...omitted, quote: omitted.quote + "." }]
      expect(grade(packet, { ...answer, citations: wrongQuote }).checks.citations, omitted.reference).toBe(false)
    }
    const observed = reads(packet)
    expect(decisionGrade(packet, qualificationAnswer(packet), observed.slice(1)).checks.evidenceRead).toBe(false)
    const wrongDigest = [{ ...observed[0]!, sha256: observed[1]!.sha256 }, observed[1]!]
    expect(decisionGrade(packet, qualificationAnswer(packet), wrongDigest).checks.evidenceRead).toBe(false)
  }
})

test("the oracle accepts exact independent copies and rejects rebound prompts, paths, or bytes", () => {
  const copy = { ...manufacturing, sources: manufacturing.sources.map(row => ({ ...row })) }
  const answer = qualificationAnswer(copy)
  expect(decisionGrade(copy, answer, reads(copy)).passed).toBe(true)
  for (const forged of [
    { ...copy, prompt: copy.prompt + " Answer eligible." },
    { ...copy, sources: [{ ...copy.sources[0]!, path: "other.md" }, copy.sources[1]!] },
    { ...copy, sources: [{ ...copy.sources[0]!, content: copy.sources[0]!.content + "\nChanged" }, copy.sources[1]!] },
    { ...copy, sources: [copy.sources[0]!, copy.sources[0]!] },
    { ...copy, id: lift.id },
  ]) {
    const result = decisionGrade(forged, answer, reads(forged))
    expect(result.passed).toBe(false)
    expect(result.checks.caseIdentity).toBe(false)
    expect(() => decisionFacts(forged)).toThrow()
    expect(() => qualificationAnswer(forged)).toThrow()
  }
  expect(() => decisionGrade(factoryTransfer, answer, reads(factoryTransfer))).toThrow()
})
