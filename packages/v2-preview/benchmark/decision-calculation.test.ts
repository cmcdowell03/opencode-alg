import {expect, test} from "bun:test"
import {mkdtemp, rm} from "node:fs/promises"
import {join, resolve} from "node:path"
import {fileURLToPath} from "node:url"
import {algTool} from "../acceptance/host.ts"
import {reviewChain} from "./decision-milestones.ts"
import {delivered} from "./decision-recovery-run.ts"
import {adjudicationPairs} from "./decision-replication.ts"
import {runLearnedTransferHost} from "./learned-transfer-host.ts"
import {decisionCheckPacket} from "./native-observer.ts"
import {fixtureProject} from "./turn-routing-host.ts"

const binary = process.env.LEARNED_TRANSFER_TEST_HOST

// Observed failure shape, separate from the live study. Script the same
// permissive reviewer both ways. The negative control repeats the model's
// scheduling mistake in the calculator as well as the draft.
test.skipIf(!binary)("installed blind comparison preserves a correct draft, blocks disagreement and exposes shared errors", async () => {
  const root = await mkdtemp(join(resolve("."), ".math-"))
  try {
    const bundle = join(root, "bundle")
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle])
    expect(await build.exited).toBe(0)
    const {packet, answer, oracle} = (await adjudicationPairs()).rows.find(r => r.entry.packet.id === "change-full")!.entry
    const wrong = JSON.stringify({...JSON.parse(answer), measurements: [45, 45]})
    const grade = (text: string, reads: Parameters<typeof oracle.grade>[2]) => oracle.grade(packet, text, reads)
    const cases = ["old-wrong", "blind-wrong", "old-correct", "blind-correct", "repair", "shared-error"]
    for (const mode of cases) {
      const project = await fixtureProject(join(root, "project-" + mode))
      const independentCalculation = !mode.startsWith("old")
      const repair = mode === "repair"
      const draft = mode.endsWith("correct") ? answer : wrong
      const deliveredText = repair ? answer : draft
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
            const source = 1 + sources.findIndex(s => s.content.includes("route validation 17"))
            const read = (quote: string, literal: string) => ({op: "read", quote, literal, source})
            const steps = [read("route validation 17","17"), read("mapping 20","20"), read("accessibility review 16","16"),
              read("final proofreading 8","8"), {op:"max", inputs:[1,2]}, {op:"sum", inputs:[0,4,3]}]
            if (mode !== "shared-error") steps.push({op:"sum", inputs:[1,0,2,3]})
            return {text: JSON.stringify({status: "calculated", steps, results: [5, steps.length - 1].map((step, i) =>
              ({path:["measurements", i], unit:"min", step}))})}
          }
          if (input.phase === "decision-check") {
            stages.push("review")
            const {sources} = JSON.parse(decisionCheckPacket(input.messages, false)!)
            const quote = sources[0].content.slice(0, 80)
            return {text: JSON.stringify(repair && submissions === 1
              ? {outcome:"challenges", issue:"method", source:1, quote}
              : {outcome:"supports", issue:"none", source:1, quote, scope:[1, 2, 3, 4, 4, 4]})}
          }
          if (input.phase === "final" && !input.summary) {
            if (submissions >= (repair ? 2 : 1)) return {text: deliveredText}
            return {tool: algTool, args:{action:"check_decision", proposal: submissions++ ? answer : draft}}
          }
        }} })
      expect({mode, problem:result.problem}).toEqual({mode, problem:null})
      expect(stages).toEqual(repair ? ["calculate","review","calculate","review"] :
        independentCalculation ? ["calculate","review"] : ["review"])
      expect(result.calculations ?? 0).toBe(blindInputs.length)
      for (const text of blindInputs) expect(Object.keys(JSON.parse(text)).sort()).toEqual(["question","sources"])
      if (repair) expect(blindInputs[0]).toBe(blindInputs[1])
      expect(result.answer).toBe(deliveredText)
      const chain = reviewChain(result)
      expect(chain.cut).toBeTrue()
      expect(chain.recovered).toBe(6)
      expect(chain.linked).toBe(mode !== "blind-wrong")
      expect(chain.wrongSupport).toBe(mode === "old-wrong" || mode === "shared-error")
      expect(await delivered(project, result)).toBe(mode !== "blind-wrong")
      expect(grade(result.answer!, result.reads).passed).toBe(deliveredText === answer)
      if (mode === "blind-wrong") expect(chain.reviews).toEqual(["DECISION_CALCULATION_CONFLICT"])
      if (repair) expect(chain.proposed).toEqual([false,true])
    }
  } finally { await rm(root, {recursive:true, force:true}) }
}, 150_000)
