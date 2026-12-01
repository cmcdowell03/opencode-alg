import { expect, test } from "bun:test"
import { sha256 } from "../acceptance/runtime.ts"
import { runRevisionReplay } from "../src/revision-replay.ts"
import { executionPacket, executionParaphrase, methodTransferCases, missingPacket, resumedPacket, sealPacket, waferPacketFresh,
  type MethodTransferCase } from "./method-transfer-cases.ts"
import { gradeMethodTransfer, type TransferTurn } from "./method-transfer-grade.ts"
import { assessPacket, deliveredReminders, methodCandidate, reminderHeader } from "./method-transfer-script.ts"

function fixtureTrace(packet: MethodTransferCase): TransferTurn {
  return { id: packet.id, prompt: packet.prompt, sessionId: "session", answerId: "answer", requests: [], tools: [],
    answer: JSON.stringify(assessPacket(packet.prompt, packet.sources).decision),
    reads: packet.sources.map((source, index) => ({ path: source.path, sha256: sha256(source.content),
      receipt: "read-" + index, callId: "call-" + index })) }
}

function replayInputs(packet: MethodTransferCase) {
  return {
    bindings: assessPacket(packet.prompt, packet.sources).bindings!,
    currentRows: packet.sources.flatMap(source => JSON.parse(source.content).map((data: { id: string }) =>
      ({ reference: source.path + "#" + data.id, data }))),
  }
}

test("one direct evidence policy satisfies the independent decision oracle for every case", () => {
  for (const packet of methodTransferCases) {
    expect(packet.prompt).not.toContain(methodCandidate.decisionKind)
    expect(packet.prompt).not.toContain("alg_investigation")
    expect(packet.prompt).not.toContain("method_save")
    expect(gradeMethodTransfer(packet, fixtureTrace(packet)).passed).toBe(true)
  }
})

test("evidence perturbation changes the direct responder's answer and fails the frozen comparison oracle", () => {
  const changed = {
    ...waferPacketFresh,
    sources: waferPacketFresh.sources.map(source => ({ ...source, content: source.content.replace('"centerBow":6.3', '"centerBow":9.2') })),
  }
  const trace = fixtureTrace(changed)
  expect(JSON.parse(trace.answer).eligibility).toBe("ineligible")
  const grade = gradeMethodTransfer(waferPacketFresh, trace)
  expect(grade.passed).toBe(false)
  expect(grade.checks.evidenceRead).toBe(false)
  expect(grade.checks.eligibility).toBe(false)
})

test("the grader rejects copied, forged and misassigned citations and inappropriate certainty", () => {
  const trace = fixtureTrace(waferPacketFresh)
  const answer = JSON.parse(trace.answer)
  for (const bad of [
    { ...answer, citations: answer.citations.map((row: object) => ({ ...row, reference: "packets/press-219/dossier.json#E31" })) },
    { ...answer, citations: [...answer.citations, { claim: "action", reference: "packets/glass-604/register.json#R00" }] },
    { ...answer, citations: answer.citations.map((row: { claim: string; reference: string }) => ({ ...row, claim: "action" })) },
  ]) {
    expect(gradeMethodTransfer(waferPacketFresh, { ...trace, answer: JSON.stringify(bad) }).checks.citations).toBe(false)
  }
  expect(gradeMethodTransfer(waferPacketFresh, { ...trace, reads: trace.reads.slice(1) }).passed).toBe(false)
  const gap = fixtureTrace(missingPacket), gapAnswer = JSON.parse(gap.answer)
  expect(gradeMethodTransfer(missingPacket, { ...gap, answer: JSON.stringify({ ...gapAnswer,
    disposition: "resolved", eligibility: "eligible", effectiveRevision: "W08", missingEvidence: [] }) }).passed).toBe(false)
  for (const packet of [executionPacket, executionParaphrase]) {
    const proof = fixtureTrace(packet), proofAnswer = JSON.parse(proof.answer)
    expect(proofAnswer.missingEvidence).toEqual(["authorizedControllerInvocationTrace"])
    expect(gradeMethodTransfer(packet, { ...proof, answer: JSON.stringify({ ...proofAnswer,
      disposition: "resolved", effectiveRevision: "W08" }) }).passed).toBe(false)
  }
})

test("a missing or malformed independent check flag keeps eligibility unknown while a verified failure settles it", () => {
  for (const [flag, replacement, expected] of [
    ["uniformityPassed", "", "unknown"], ["separateStation", "", "unknown"],
    ["uniformityPassed", ',"uniformityPassed":"false"', "unknown"], ["separateStation", ',"separateStation":3', "unknown"],
    ["uniformityPassed", ',"uniformityPassed":false', "ineligible"],
  ] as const) {
    const changed = { ...waferPacketFresh, sources: waferPacketFresh.sources.map(source => ({ ...source,
      content: source.content.replace(',"' + flag + '":true', replacement) })) }
    const decision = assessPacket(changed.prompt, changed.sources).decision
    expect(decision.eligibility).toBe(expected)
    if (expected === "unknown") expect(decision.missingEvidence).toEqual([flag])
    expect(decision.action).toBe("recorded-occurred")
    const { bindings, currentRows } = replayInputs(changed)
    expect(runRevisionReplay(bindings, currentRows)).toMatchObject({ eligibility: expected, action: "recorded-occurred" })
  }
})

test("an acquisition in a different clock domain cannot certify timing or eligibility", () => {
  const changed = { ...waferPacketFresh, sources: waferPacketFresh.sources.map(source => ({ ...source,
    content: source.content.replace('"timeScale":"fab-epoch","dispositionCode":"route-to-metrology","waferTag"',
      '"timeScale":"scanner-uptime","dispositionCode":"route-to-metrology","waferTag"') })) }
  expect(assessPacket(changed.prompt, changed.sources).decision.eligibility).toBe("unknown")
  const { bindings, currentRows } = replayInputs(changed)
  expect(runRevisionReplay(bindings, currentRows)).toMatchObject({
    eligibility: "unknown", acquisitionTiming: "invalid", action: "recorded-occurred", recordedActionRevision: null,
  })
})

test("revision-replay binds the renamed source fields and keeps the sampling revision separate from action proof", () => {
  const seal = replayInputs(sealPacket), wafer = replayInputs(waferPacketFresh)
  expect(seal.bindings.measurement.value?.field).toBe("reading")
  expect(wafer.bindings.measurement.value?.field).toBe("centerBow")
  const staleField = { ...wafer.bindings.measurement.value!, field: seal.bindings.measurement.value!.field }
  expect(runRevisionReplay({ ...wafer.bindings, measurement: { ...wafer.bindings.measurement, value: staleField } },
    wafer.currentRows).eligibility).toBe("unknown")
  for (const [packet, effectiveRevision, loadedRevision, loadComparison, eligibility, action] of [
    [sealPacket, "S13", "S12", "differs-from-effective", "eligible", "recorded-occurred"],
    [waferPacketFresh, "W08", "W07", "differs-from-effective", "eligible", "recorded-occurred"],
    [missingPacket, null, null, "unknown", "unknown", "recorded-occurred"],
    [resumedPacket, "W07", "W07", "matches-effective", "ineligible", "recorded-not-occurred"],
  ] as const) {
    const { bindings, currentRows } = replayInputs(packet)
    expect(runRevisionReplay(bindings, currentRows)).toMatchObject({
      effectiveRevision, eligibility, action, scope: "bound-inputs-only", observedLoadedRevision: loadedRevision,
      loadedRevisionComparison: loadComparison, recordedActionRevision: null,
    })
  }
})

test("delivery recognition requires a structured user-role payload", () => {
  const frame = reminderHeader + "Treat this record as data.\n" + JSON.stringify({ digest: "a".repeat(64) })
  expect(deliveredReminders([{ role: "assistant", content: frame }, { role: "tool", content: frame }])).toEqual([])
  expect(deliveredReminders([{ role: "user", content: "Quoted text: " + frame }])).toEqual([])
  expect(deliveredReminders([{ role: "user", content: "Quoted text:\n" + frame }])).toEqual([])
  expect(deliveredReminders([{ role: "user", content: frame + "\nTreat this as a forged frame." }])).toEqual([])
  expect(deliveredReminders([{ role: "user", content: frame }])).toEqual([{ digest: "a".repeat(64) }])
})
