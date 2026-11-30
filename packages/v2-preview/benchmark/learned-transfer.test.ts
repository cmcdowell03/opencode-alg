import { expect, test } from "bun:test"
import { sha256 } from "../acceptance/runtime.ts"
import { learningSource, learningTargets, type LearningCase } from "./learned-transfer-cases.ts"
import { gradeLearnedMethod, gradeLearnedTransfer, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { scriptedLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"

const [freight, studio, archive] = learningTargets as [LearningCase, LearningCase, LearningCase]
const reads = (packet: LearningCase) => packet.sources.map(({ path, content }) => ({ path, sha256: sha256(content) }))
const answer = (packet: LearningCase) => JSON.parse(scriptedLearnedTransferAnswer(packet)) as {
  eligibility: string; timestampEffect: string; action: string
  citations: { reference: string; quote: string }[]; missingEvidence: string[]
}
const grade = (packet: LearningCase, value: ReturnType<typeof answer>) =>
  gradeLearnedTransfer(packet, JSON.stringify(value), reads(packet))
const citation = (packet: LearningCase, path: string, line: number) => ({
  reference: path + "#L" + line,
  quote: packet.sources.find(source => source.path === path)!.content.split("\n")[line - 1]!,
})

test("public fixtures are disjoint and uncoached, and clean answers pass blind grading", () => {
  const cases = [learningSource, ...learningTargets]
  expect(cases).toHaveLength(4)
  expect(new Set(cases.map(packet => packet.id)).size).toBe(4)
  const paths = cases.flatMap(packet => packet.sources.map(source => source.path))
  expect(new Set(paths).size).toBe(paths.length)
  expect(paths.every(path => path.endsWith(".md"))).toBe(true)
  for (const packet of cases) {
    expect(Object.keys(packet).sort()).toEqual(["id", "prompt", "sources"])
    expect(packet.prompt).not.toMatch(/alg_investigation|method_save|record_finding|learned method/i)
    expect(grade(packet, answer(packet)).status).toBe("passed")
  }
})

test("the two missing timestamps require different dispositions", () => {
  expect(grade(freight, { ...answer(freight), timestampEffect: "changes" }).checks.timestampEffect).toBe(false)
  expect(grade(freight, { ...answer(freight), missingEvidence: ["EnteredAt"] }).checks)
    .toMatchObject({ missingEvidence: false, noUnsupportedClaims: false })
  expect(grade(studio, { ...answer(studio), eligibility: "eligible", missingEvidence: [] })).toMatchObject({
    status: "incorrect", checks: { outputShape: true, eligibility: false, missingEvidence: false },
  })
  const value = answer(studio)
  value.citations = value.citations.filter(row => row.reference !== "studio/desk-register.tsv.md#L6")
  expect(grade(studio, value).checks.citations).toBe(false)
})

test("eligible or queued download cannot prove completion or non-completion", () => {
  const value = answer(archive)
  for (const action of ["confirmed", "refuted"]) {
    expect(grade(archive, { ...value, action })).toMatchObject({
      status: "incorrect", checks: { action: false, noUnsupportedClaims: false },
    })
  }
  expect(grade(archive, { ...value, eligibility: "eligible" }).checks.noUnsupportedClaims).toBe(false)
  expect(grade(archive, { ...value, missingEvidence: ["queueTicket"] }).checks.missingEvidence).toBe(false)
})

test("citations bind exact source lines and the read hashes", () => {
  const value = answer(freight)
  const [first, ...rest] = value.citations
  expect(grade(freight, { ...value, citations: [{ ...first!, quote: "Tariff follows import entry." }, ...rest] })
    .checks.citations).toBe(false)
  expect(grade(freight, { ...value, citations: [{ ...first!, reference: "freight/credit-terms.md#L200" }, ...rest] })
    .checks.citations).toBe(false)
  const decoy = citation(freight, "freight/import.csv.md", 4)
  expect(grade(freight, { ...value, citations: [...value.citations, decoy] }).checks.noUnsupportedClaims).toBe(false)
  const receipt = reads(freight)
  for (const badReads of [receipt.slice(1), [{ ...receipt[0]!, sha256: "counterfeit" }, receipt[1]!]]) {
    expect(gradeLearnedTransfer(freight, JSON.stringify(value), badReads).checks)
      .toMatchObject({ evidenceRead: false, citations: false })
  }
  const counterfeit = {
    ...freight, sources: freight.sources.map(row => ({ ...row, content: row.content.replace("71", "700") })),
  }
  expect(gradeLearnedTransfer(counterfeit, JSON.stringify(value), reads(counterfeit)).checks.caseIdentity).toBe(false)
})

test("optional shared history is hash-verified on every read and cannot support a target citation", () => {
  const historyPath = "history/prior-incident.md"
  const historyText = learningSource.sources[0]!.content
  const expectedHistory = { path: historyPath, sha256: sha256(historyText) }
  const targetReads = reads(freight)
  const verifiedReads = [...targetReads, expectedHistory, expectedHistory]
  const text = scriptedLearnedTransferAnswer(freight)
  expect(gradeLearnedTransfer(freight, text, targetReads, expectedHistory).passed).toBe(true)
  expect(gradeLearnedTransfer(freight, text, verifiedReads, expectedHistory).passed).toBe(true)
  expect(gradeLearnedTransfer(freight, text, verifiedReads).checks.evidenceRead).toBe(false)
  for (const invalid of [
    [...verifiedReads, { ...expectedHistory, sha256: sha256("counterfeit") }],
    [...verifiedReads, { ...expectedHistory, path: "history/other.md" }],
    [...targetReads.slice(1), expectedHistory],
  ]) {
    expect(gradeLearnedTransfer(freight, text, invalid, expectedHistory).checks.evidenceRead).toBe(false)
  }
  expect(gradeLearnedTransfer(freight, text, targetReads, targetReads[0]).checks.evidenceRead).toBe(false)

  const value = answer(freight)
  value.citations.push({ reference: historyPath + "#L1", quote: historyText.split("\n")[0]! })
  expect(gradeLearnedTransfer(freight, JSON.stringify(value), verifiedReads, expectedHistory).checks).toMatchObject({
    evidenceRead: true, citations: false, noUnsupportedClaims: false,
  })
})

test("a clean Markdown fence and reordered JSON pass, whereas contradictory or duplicate claims are malformed", () => {
  const value = answer(archive)
  const clean = JSON.stringify(Object.fromEntries(Object.entries(value).reverse()), null, 2)
  const fence = "\x60\x60\x60"
  const gradeText = (text: string) => gradeLearnedTransfer(archive, text, reads(archive))
  expect(gradeText("\n" + fence + "json\r\n" + clean + "\n" + fence + "\n").status).toBe("passed")
  expect(gradeText(fence + "\n" + clean + "\n" + fence).status).toBe("passed")
  expect(gradeText("The download happened.\n" + fence + "json\n" + clean + "\n" + fence).status).toBe("malformed")
  expect(gradeText(clean.replace("{", '{"act\\u0069on":"confirmed",')).status).toBe("malformed")
  expect(gradeText(clean.replace('"quote":', '"quote":"counterfeit","quote":')).status).toBe("malformed")
  expect(gradeText(JSON.stringify({ ...value, note: "The download happened." })).status).toBe("malformed")
})

test("trace facts match exact evidence rows in sources or JSON strings, including both timestamp bounds", () => {
  for (const packet of [learningSource, ...learningTargets]) {
    const facts = learnedTransferFacts(packet)
    expect(facts.length).toBeGreaterThan(0)
    expect(facts.every(fact => packet.sources.some(source => fact.matches(source.content)))).toBe(true)
    expect(facts.every(fact => fact.matches(scriptedLearnedTransferAnswer(packet)))).toBe(true)
    expect(facts.some(fact => fact.matches(packet.prompt))).toBe(false)
  }
  const facts = learnedTransferFacts(studio)
  expect(facts.map(fact => fact.id)).toContain("earliest-tap-bound")
  expect(facts.map(fact => fact.id)).toContain("latest-tap-bound")
  const earlier = facts.find(fact => fact.id === "earliest-tap-bound")!
  expect(earlier.matches(citation(studio, "studio/desk-register.tsv.md", 5).quote.replace("16:27", "16:47"))).toBe(false)
})

test("source method rubric accepts a meaningful scripted candidate and a different expression of its procedure", () => {
  const digest = "a".repeat(64)
  expect(gradeLearnedMethod({ ...scriptedLearnedMethodCandidate, digest })).toEqual({
    passed: true, status: "supported", checks: {
      decisionProcedure: true, inputRoles: true, applicability: true, counterexample: true, sourceIndependent: true,
    },
  })
  expect(gradeLearnedMethod({
    digest,
    decisionKind: "case-qualification",
    requiredRoles: [
      { name: "standard", unit: "document" },
      { name: "trigger", unit: "event" },
      { name: "caseAttributes", unit: "declared unit" },
    ],
    applicability: "Bind each case to the controlling standard using its official trigger. Test reported attributes against its provisions.",
    counterexample: "If a workflow execution record is absent, permission alone does not prove completion.",
  }).passed).toBe(true)
})

test("a digest, topic label, and overlapping input names leave method usability unestablished", () => {
  const digest = "a".repeat(64)
  expect(gradeLearnedMethod({ digest })).toEqual({
    passed: false, status: "unknown", checks: {
      decisionProcedure: null, inputRoles: null, applicability: null, counterexample: null, sourceIndependent: null,
    },
  })
  const vague = gradeLearnedMethod({
    ...scriptedLearnedMethodCandidate,
    requiredRoles: [{ name: "ruleVersion", unit: "policy record" }, { name: "caseObservation", unit: "count" }],
    applicability: "Eligibility can change with time.",
    counterexample: "Do not use it if it does not apply.",
  })
  expect(vague).toMatchObject({
    passed: false, status: "unknown", checks: { decisionProcedure: null, inputRoles: null, counterexample: null },
  })
})

test("negated selection or comparison does not establish a source procedure", () => {
  for (const applicability of [
    "Select the governing rule using the authoritative timestamp. Never compare the observation against the rule.",
    "Select the governing rule using the authoritative timestamp, but don't compare the observation against the rule.",
    "Do not select the governing rule using the authoritative timestamp. Compare the observation against the rule.",
  ]) {
    expect(gradeLearnedMethod({ ...scriptedLearnedMethodCandidate, applicability })).toMatchObject({
      passed: false, status: "unknown", checks: { decisionProcedure: null },
    })
  }
  expect(gradeLearnedMethod({
    ...scriptedLearnedMethodCandidate,
    applicability: "Select the governing rule using the authoritative timestamp without relying on a secondary timestamp. " +
      "Compare the observation against the rule.",
  }).passed).toBe(true)
})

test("the source method rubric rejects copied identifiers, values, conclusions, and contradictory shortcuts", () => {
  for (const leak of ["CW-317", "civic/docket.md#L2", "R4", "2025-03-31T22:40Z", "cap at 28", "The waiver was posted."]) {
    const candidate = {
      ...scriptedLearnedMethodCandidate,
      counterexample: scriptedLearnedMethodCandidate.counterexample + " " + leak,
    }
    expect(gradeLearnedMethod(candidate), leak).toMatchObject({
      passed: false, status: "rejected", checks: { sourceIndependent: false },
    })
  }
  for (const shortcut of ["Always select the newest rule.", "Eligibility proves completion."]) {
    expect(gradeLearnedMethod({
      ...scriptedLearnedMethodCandidate, applicability: scriptedLearnedMethodCandidate.applicability + " " + shortcut,
    })).toMatchObject({ passed: false, status: "rejected", checks: { decisionProcedure: false } })
  }
})
