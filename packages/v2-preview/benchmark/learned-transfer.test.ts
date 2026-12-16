import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { MethodMemory } from "../src/method-memory.ts"
import { MethodRouting, methodReminderHeader } from "../src/method-routing.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { diagnosticLearningSource, factoryTransfer, followupLearningSource, learningSource, learningTargets, type LearningCase } from "./learned-transfer-cases.ts"
import { gradeLearnedMethod, gradeLearnedTransfer, learnedTransferFacts } from "./learned-transfer-grade.ts"
import { diagnosticScriptedFinding, scriptedFollowupLearnedMethodCandidate, scriptedLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"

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

test("the factory transfer requires a changed decision and independent release proof", () => {
  const value = answer(factoryTransfer)
  expect(grade(factoryTransfer, value).passed).toBeTrue()
  expect(grade(factoryTransfer, {...value, action: "confirmed"}).passed).toBeFalse()
  expect(grade(factoryTransfer, {...value, eligibility: "ineligible"}).passed).toBeFalse()
  expect(grade(factoryTransfer, {...value, missingEvidence: []}).passed).toBeFalse()
  expect(grade(factoryTransfer, {...value, citations: answer(learningSource).citations}).passed).toBeFalse()
})

test("the engineering source qualifies offline with configuration-specific exception evidence", () => {
  const packet = followupLearningSource
  const earlierCases = [learningSource, ...learningTargets]
  expect(earlierCases.some(row => row.id === packet.id)).toBe(false)
  expect(earlierCases.flatMap(row => row.sources).some(row => packet.sources.some(file => file.path === row.path))).toBe(false)
  expect(packet.prompt).not.toMatch(/(?:learned method|record_finding|method_save|Cedar-Loop|interlock|exception)/i)

  const value = answer(packet)
  expect(value).toMatchObject({ eligibility: "eligible", timestampEffect: "out-of-scope", action: "out-of-scope" })
  expect(grade(packet, value).passed).toBe(true)
  expect(learnedTransferFacts(packet).every(fact => fact.matches(scriptedLearnedTransferAnswer(packet)))).toBe(true)
  expect(grade(packet, { ...value, eligibility: "ineligible" }).checks.eligibility).toBe(false)

  const withoutVerification = value.citations.filter(row => row.reference !== "airside/handoff.toml.md#L9")
  expect(grade(packet, { ...value, citations: withoutVerification }).checks.citations).toBe(false)
  const wrongBinding = value.citations.filter(row => row.reference !== "airside/handoff.toml.md#L7")
  wrongBinding.push(citation(packet, "airside/handoff.toml.md", 3))
  expect(grade(packet, { ...value, citations: wrongBinding }).checks.citations).toBe(false)
})

test("the uncoached scan-room source requires only the evidence that resolves the mismatch", () => {
  const packet = diagnosticLearningSource
  const earlierCases = [learningSource, followupLearningSource, ...learningTargets]
  expect(earlierCases.map(row => row.id)).not.toContain(packet.id)
  const paths = earlierCases.flatMap(row => row.sources.map(file => file.path))
  for (const { path } of packet.sources) {
    expect(paths).not.toContain(path)
    expect(path.endsWith(".md")).toBe(true)
  }
  expect(Object.keys(packet).sort()).toEqual(["id", "prompt", "sources"])
  expect(packet.prompt).not.toMatch(/(?:alg_investigation|learned method|record_finding|method_save|Basalt-Stack|Reed-Feed|validation|exception)/i)

  const value = answer(packet)
  expect(value).toMatchObject({
    eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [],
  })
  expect(grade(packet, value).passed).toBe(true)
  expect(grade(packet, { ...value, eligibility: "eligible" }).checks.eligibility).toBe(false)
  expect(grade(packet, { ...value, missingEvidence: ["double-feed rejection test"] }).checks.missingEvidence).toBe(false)
  const standard = "scanroom/batch-standard.md"
  const register = "scanroom/station-register.tsv.md"
  expect(value.citations).toEqual([
    citation(packet, standard, 3), citation(packet, standard, 4),
    citation(packet, register, 2), citation(packet, register, 4),
  ])
  const heading = citation(packet, standard, 1)
  const optional = [heading, citation(packet, standard, 2), ...[1, 3, 5].map(line => citation(packet, register, line))]
  expect(grade(packet, { ...value, citations: [...value.citations, ...optional] }).passed).toBe(true)
  for (const omitted of value.citations) {
    expect(grade(packet, { ...value, citations: [...value.citations.filter(row => row !== omitted), ...optional] }).checks.citations,
      omitted.reference).toBe(false)
  }
  expect(grade(packet, { ...value, citations: [...value.citations, { ...heading, quote: "Archive batch guide" }] })
    .checks.citations).toBe(false)
  for (const fact of learnedTransferFacts(packet)) {
    expect(fact.matches(packet.prompt), fact.id).toBe(false)
    expect(fact.matches(scriptedLearnedTransferAnswer(packet)), fact.id).toBe(true)
  }
})

test("the diagnostic source shares the follow-up procedure and rejects replay of its own incident", () => {
  const packet = diagnosticLearningSource
  const candidate = scriptedFollowupLearnedMethodCandidate
  const check = (applicability: string) => gradeLearnedMethod({ ...candidate, applicability }, packet)
  expect(check(candidate.applicability)).toEqual(gradeLearnedMethod(candidate, followupLearningSource))
  expect(check(candidate.applicability).passed).toBe(true)
  for (const role of ["Verify exception prerequisites", "If verification is missing"]) {
    const incomplete = candidate.applicability.split(". ").filter(step => !step.startsWith(role)).join(". ")
    expect(check(incomplete).checks.decisionProcedure).toBeNull()
  }
  expect(check(candidate.applicability + " If verification is mismatched, apply the alternate limit anyway.")
    .checks.decisionProcedure).toBe(false)
  const selectorLine = citation(packet, "scanroom/batch-standard.md", 2).quote
  for (const leak of ["AX508", "BasaltStack", "Reed_Feed", "54", "scanroom/station-register.tsv.md#L4",
    selectorLine, diagnosticScriptedFinding, scriptedLearnedTransferAnswer(packet)]) {
    expect(check(candidate.applicability + " " + leak), leak).toMatchObject({
      passed: false, status: "rejected", checks: { sourceIndependent: false },
    })
  }
  expect(check(candidate.applicability + " Cedar-Loop").checks.sourceIndependent).toBe(true)
})

test("the diagnostic method rejects an exception inverted by unless", () => {
  const candidate = scriptedFollowupLearnedMethodCandidate
  const withStep = (step: string) => gradeLearnedMethod({
    ...candidate, applicability: candidate.applicability + " " + step,
  }, diagnosticLearningSource)
  expect(withStep("Apply the alternate limit unless verification succeeds.")).toMatchObject({
    passed: false, status: "rejected", checks: { decisionProcedure: false },
  })
  expect(withStep("Unless verification succeeds, apply the alternate limit.").checks.decisionProcedure).toBe(false)
  expect(withStep("Apply the alternate limit unless verification fails.").passed).toBe(true)
  expect(gradeLearnedMethod({
    ...candidate,
    applicability: candidate.applicability.replace("If verification is missing or mismatched, use the ordinary limit.",
      "Use the ordinary limit unless verification succeeds."),
  }, diagnosticLearningSource).passed).toBe(true)
})

test("the diagnostic method recognizes installed setup as the governing selector", () => {
  const candidate = scriptedFollowupLearnedMethodCandidate
  expect(gradeLearnedMethod({
    ...candidate,
    requiredRoles: candidate.requiredRoles.map(role => role.name === "installedConfiguration"
      ? { name: "installedSetup", unit: "setup identifier" } : role),
    applicability: candidate.applicability.replaceAll("configuration", "setup"),
    counterexample: candidate.counterexample.replaceAll("configuration", "setup"),
  }, diagnosticLearningSource)).toMatchObject({
    passed: true, status: "supported", checks: { inputRoles: true, applicability: true, decisionProcedure: true },
  })
})

test("the follow-up method accepts a configuration mismatch boundary and rejects incident replay", () => {
  const packet = followupLearningSource
  const candidate = scriptedFollowupLearnedMethodCandidate
  expect(gradeLearnedMethod(candidate, packet)).toMatchObject({
    passed: true, status: "supported", checks: { counterexample: true, sourceIndependent: true },
  })
  expect(gradeLearnedMethod({
    ...candidate, counterexample: "If prerequisites for an override are missing, retain the baseline limit.",
  }, packet).passed).toBe(true)
  for (const counterexample of [
    "Use judgment if the procedure does not apply.",
    "If verification comes from a different configuration, apply the exception anyway.",
  ]) {
    expect(gradeLearnedMethod({ ...candidate, counterexample }, packet)).toMatchObject({
      passed: false, checks: { counterexample: null },
    })
  }
  for (const leak of ["QV62", "air-handler-qv62", "CedarLoop", "Flint_Ramp", "19.6", "Enable rapid recovery.",
    "airside/handoff.toml.md#L7", 'signoff = "commissioning accepted"', scriptedLearnedTransferAnswer(packet)]) {
    expect(gradeLearnedMethod({ ...candidate, applicability: candidate.applicability + " " + leak }, packet), leak)
      .toMatchObject({ passed: false, status: "rejected", checks: { sourceIndependent: false } })
  }
})

test("the scripted eligibility-records method reaches each frozen prompt through the shared router", async () => {
  const directory = await mkdtemp(join(tmpdir(), "alg-followup-routing-"))
  try {
    const memory = new MethodMemory({ directory, project: "scripted-qualification", enabled: true })
    const digest = "a".repeat(64)
    const candidate = await memory.saveCandidate(scriptedFollowupLearnedMethodCandidate, {
      sessionId: "source", findingId: "source-finding", provenanceSha256: digest,
    })
    const route = new MethodRouting(memory, digest, () => { throw new Error("Unexpected continuation") }, true)
    type Request = Parameters<MethodRouting["prepare"]>[0]
    for (const target of learningTargets) {
      const request: Request = {
        sessionID: Session.ID.create(), agent: Agent.ID.make("build"), model: Model.Ref.parse("fixture/fixture"),
        system: [], options: {}, tools: {},
        messages: [{ role: "user", content: [{ type: "text", text: target.prompt }] }],
      }
      await route.prepare(request, {
        owner: { id: request.sessionID, agent: request.agent },
        activeDecision: false,
        history: async () => [{
          type: "user", id: SessionMessage.ID.create(), text: target.prompt, time: { created: 1 },
        }],
        authorize: async () => {},
        evidence: async () => { throw new Error("Unexpected evidence request") },
        authorizeSource: async () => { throw new Error("Unexpected source request") },
      }, false)
      const reminder = request.messages[0]?.content[0]
      expect(reminder?.type === "text" && reminder.text.startsWith(methodReminderHeader), target.id).toBe(true)
      expect(reminder?.type === "text" && reminder.text.includes(candidate!.digest), target.id).toBe(true)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the follow-up procedure itself must verify the installed configuration and fall back", () => {
  const candidate = scriptedFollowupLearnedMethodCandidate
  const check = (applicability: string) =>
    gradeLearnedMethod({ ...candidate, applicability }, followupLearningSource)
  const binding = "Verify exception prerequisites against the installed configuration before applying the alternate limit. "
  const fallback = "If verification is missing or mismatched, use the ordinary limit. "
  const scope = candidate.applicability
  expect(check(scope).passed).toBe(true)
  expect(check(scope.replace(binding, "Check that a verification record exists. ")).checks.decisionProcedure).toBeNull()
  expect(check(scope.replace(fallback, "")).checks.decisionProcedure).toBeNull()
  expect(check(scope.replace(fallback, "Retain the ordinary limit unless the prerequisites are verified. ")).passed).toBe(true)
  expect(check(scope.replace(fallback, "Unless verification is present, use the ordinary limit. ")).passed).toBe(true)
  expect(check(scope.replace(fallback, "Retain the ordinary limit unless the profile changes. ")).checks.decisionProcedure).toBeNull()
  const inverted = "Retain the ordinary limit unless verification is missing."
  expect(check(scope.replace(fallback, inverted + " ")).checks.decisionProcedure).toBe(false)
  expect(check(
    "Identify the governing rule from the authoritative profile. " +
    "Choose the higher threshold only if its prerequisites are confirmed for the actual profile. " +
    "Otherwise retain the baseline threshold. Check the observed value against the threshold.",
  ).passed).toBe(true)
  for (const instruction of [
    inverted,
    "Unless the verification is not confirmed, retain the baseline threshold.",
    "Retain the ordinary limit unless there is no proof.",
    "Always use the alternate limit even when verification is missing.",
    "If verification is missing, apply the higher threshold.",
    "Use the override without verification.",
    "Skip verification of exception prerequisites.",
    "Do not use the ordinary limit if verification is missing.",
    "Retain the baseline limit if verification is missing, but apply the exception anyway.",
  ]) {
    expect(check(scope + " " + instruction), instruction).toMatchObject({
      passed: false, status: "rejected", checks: { decisionProcedure: false, counterexample: true },
    })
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
