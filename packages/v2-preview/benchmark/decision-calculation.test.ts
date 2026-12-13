import {expect, test} from "bun:test"
import {mkdtemp, rm} from "node:fs/promises"
import {join, resolve} from "node:path"
import {fileURLToPath} from "node:url"
import {algTool} from "../acceptance/host.ts"
import {sha256} from "../acceptance/runtime.ts"
import {reviewChain} from "./decision-milestones.ts"
import {delivered} from "./decision-recovery-run.ts"
import {adjudicationPairs} from "./decision-replication.ts"
import {runLearnedTransferHost} from "./learned-transfer-host.ts"
import {decisionCheckPacket} from "./native-observer.ts"
import {fixtureProject} from "./turn-routing-host.ts"

const binary = process.env.LEARNED_TRANSFER_TEST_HOST

// Reconstruct the exact two incorrect proposals supported on preview.39.
// Only synthetic benchmark values and the verified draft digests are stored.
const mistakes = {
  "change-full": {values:[45,45], hash:"27e0acf30c1b87933f53eddea84ca08cb192c406ba6d7d47e53cb1cde1efbc04"},
  "sensor-proven": {values:[10.30144,10.30244], hash:"c8f76a41bd547da2d4c9365379b006bfd0a2d7f633cb51547477e81318b84504"},
}

function program(id: string, sources: {content:string}[], shared: boolean) {
  const read = (quote: string, literal: string) =>
    ({op: "read", quote, literal, source: 1 + sources.findIndex(s => s.content.includes(quote))})
  const op = (op: string, ...inputs: number[]) => ({op, inputs})
  const plan = (steps: object[], indices: number[], unit: string) => JSON.stringify({
    status: "calculated", steps, results: indices.map((step, i) => ({path:["measurements", i], unit, step})),
  })
  if (id === "change-full") {
    const steps = [read("route validation 17","17"), read("mapping 20","20"), read("accessibility review 16","16"),
      read("final proofreading 8","8"), op("max",1,2), op("sum",0,4,3)]
    if (!shared) steps.push(op("sum",1,0,2,3))
    return plan(steps, [5, steps.length - 1], "min")
  }
  // With power, P(both fail) = A * B. Using P(either fails) instead
  // reproduces the historical wrong numbers exactly, including the allowance.
  const steps: object[] = [read("shared power loss 0.6%", "0.6"), read("sensor A outage 4%", "4"),
    read("sensor B outage 6%", "6"), read("required 0.001 percentage point", "0.001"), {op:"hundred"},
    op("subtract",4,0), op("multiply",1,2), op("divide",6,4)]
  if (shared) steps.push(op("add",1,2), op("subtract",8,7))
  const next = steps.length
  steps.push(op("multiply",5,next-1), op("divide",next,4), op("add",0,next+1), op("add",next+2,3))
  return plan(steps, [next+2, next+3], "%")
}

for (const id of ["change-full", "sensor-proven"] as const)
test.skipIf(!binary)("installed blind comparison detects disagreement and exposes shared errors for " + id, async () => {
  const root = await mkdtemp(join(resolve("."), ".math-"))
  try {
    const bundle = join(root, "bundle")
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle])
    expect(await build.exited).toBe(0)
    const {packet, answer, oracle} = (await adjudicationPairs()).rows.find(r => r.entry.packet.id === id)!.entry
    const {eligibility, timestampEffect, action, citations, missingEvidence} = JSON.parse(answer)
    const wrong = JSON.stringify({eligibility, timestampEffect, action, measurements: mistakes[id].values, citations, missingEvidence})
    expect(sha256(wrong)).toBe(mistakes[id].hash)
    const grade = (text: string, reads: Parameters<typeof oracle.grade>[2]) => oracle.grade(packet, text, reads)
    // The first proposal, any revision and the review sequence are scripted
    // independently. A supported delivery can still fail the external grade.
    const cases = [
      {mode:"old-wrong", draft:wrong, trusted:true, falseApproval:true},
      {mode:"blind-wrong", draft:wrong, trusted:false, falseApproval:false},
      {mode:"old-correct", draft:answer, trusted:true, falseApproval:false},
      {mode:"blind-correct", draft:answer, trusted:true, falseApproval:false},
      {mode:"repair", draft:wrong, revision:answer, challenge:true, trusted:true, falseApproval:false},
      {mode:"shared-error", draft:wrong, mistaken:true, trusted:true, falseApproval:true},
      {mode:"retry-correct", draft:answer, revision:answer, trusted:true, falseApproval:false},
      {mode:"defend-correct", draft:answer, mistaken:true, challenge:true, trusted:false, falseApproval:false},
      {mode:"lose-correct", draft:answer, revision:wrong, mistaken:true, challenge:true, trusted:true, falseApproval:true},
    ]
    for (const {mode, draft, revision, challenge, mistaken, trusted, falseApproval} of cases) {
      const project = await fixtureProject(join(root, "project-" + mode))
      const independentCalculation = !mode.startsWith("old")
      const retry = mode === "retry-correct"
      const deliveredText = revision ?? draft
      const stages: string[] = []
      const blindInputs: string[] = []
      let submissions = 0
      const result = await runLearnedTransferHost({binary: binary!, bundle, root: join(root, "host-" + mode),
        project, arm: "alg-off", fixture: packet, manualHandoff: true, postAnswerStudy: true,
        decisionRecovery: true, decisionCompletion: true, ...(independentCalculation && {independentCalculation: true}),
        trace: {facts: oracle.facts(packet), gradeDecision: grade}, scripted: { answer: deliveredText, respond(input) {
          if (input.phase === "calculation") {
            stages.push("calculate")
            const text = decisionCheckPacket(input.messages, false, "ALG independent calculation v1")!
            blindInputs.push(text)
            const sources = JSON.parse(text).sources as {content:string}[]
            if (retry && submissions === 1) return {text: '{"status":"none","private-key":1}'}
            if (retry) expect(JSON.stringify(input.messages)).toContain("Use the exact program schema")
            return {text: program(id, sources, !!mistaken)}
          }
          if (input.phase === "decision-check") {
            stages.push("review")
            const {sources} = JSON.parse(decisionCheckPacket(input.messages, false)!)
            const quote = sources[0].content.slice(0, 80)
            return {text: JSON.stringify(challenge && submissions === 1
              ? {outcome:"challenges", issue:"method", source:1, quote}
              : {outcome:"supports", issue:"none", source:1, quote, scope:[1, 2, 3, 4, 4, 4]})}
          }
          if (input.phase === "final" && !input.summary) {
            if (submissions >= (revision ? 2 : 1)) return {text: deliveredText}
            return {tool: algTool, args:{action:"check_decision", proposal: submissions++ ? deliveredText : draft}}
          }
        }} })
      expect({mode, problem:result.problem}).toEqual({mode, problem:null})
      expect(stages).toEqual(retry ? ["calculate","calculate","review"] : revision ? ["calculate","review","calculate","review"] :
        independentCalculation ? ["calculate","review"] : ["review"])
      expect(result.calculations ?? 0).toBe(blindInputs.length)
      for (const text of blindInputs) expect(Object.keys(JSON.parse(text)).sort()).toEqual(["question","sources"])
      if (revision) expect(blindInputs[0]).toBe(blindInputs[1])
      expect(result.answer).toBe(deliveredText)
      const chain = reviewChain(result)
      expect(chain.cut).toBeTrue()
      expect(chain.recovered).toBe(6)
      expect(chain.linked).toBe(mode !== "blind-wrong" && !retry)
      expect(chain.wrongSupport).toBe(falseApproval)
      expect(await delivered(project, result)).toBe(trusted)
      expect(grade(result.answer!, result.reads).passed).toBe(deliveredText === answer)
      if (mode === "blind-wrong") expect(chain.reviews).toEqual(["DECISION_CALCULATION_CONFLICT"])
      if (mode === "repair") expect(chain).toMatchObject({proposed:[false,true], measurementGrades:[false,true],
        reviews:["challenges","supports"], comparisons:["conflict","match"]})
      if (mode === "defend-correct") expect(chain).toMatchObject({proposed:[true],
        reviews:["challenges"], comparisons:["conflict"]})
      if (mode === "lose-correct") expect(chain).toMatchObject({proposed:[true,false], measurementGrades:[true,false],
        reviews:["challenges","supports"], comparisons:["conflict","match"]})
      if (retry) {
        expect(chain).toMatchObject({proposed:[null,true], measurementGrades:[null,true],
          calculationIssues:["program",null], reviews:["DECISION_CALCULATION_INVALID","supports"]})
        expect(JSON.stringify(result.actions)).not.toContain("private-key")
      }
    }
  } finally { await rm(root, {recursive:true, force:true}) }
}, 150_000)
