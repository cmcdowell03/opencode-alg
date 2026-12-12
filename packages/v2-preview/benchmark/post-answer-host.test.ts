import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { fixtureProject } from "./turn-routing-host.ts"
import { runLearnedTransferHost } from "./learned-transfer-host.ts"
import { learningSource } from "./learned-transfer-cases.ts"
import { scriptedLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { verifiedProposal } from "./learned-transfer-run.ts"
import { startNativeObserver } from "./native-observer.ts"

test("native proposal accounting rejects tools, history, out-of-order and repeated calls", async () => {
  for (const mode of ["disabled", "early", "tools", "history", "ordinary", "once"]) {
    const observer = startNativeObserver({id: "fixture", profile: "learned-transfer-v1", stale: "", correction: "",
      skill: () => undefined, ...(mode !== "disabled" && {postAnswer: true}),
      classify: messages => ({role: "root", phase: messages[0]?.content === "proposal" ? "post-answer" : "final"})})
    try {
      observer.bindRoot("owner")
      const rpc = async (name: string, value: unknown) => {
        const response = await fetch(observer.setupOptions.endpoint + name, {method: "POST",
          headers: {authorization: "Bearer " + observer.setupOptions.key}, body: JSON.stringify(value)})
        await response.text()
        return response.status
      }
      const request = {sessionID: "owner", kind: "primary", bytes: 50, messages: [], tools: []}
      if (mode !== "early") {
        expect(await rpc("/begin", request)).toBe(200)
        expect(await rpc("/finish", {id: 1, terminal: {status: 200, bytes: 80,
          usage: {input: 10, output: 5, total: 15}}})).toBe(204)
      }
      const proposal = {...request, kind: "generate", tools: mode === "tools" ? ["inspect"] : [],
        messages: [{role: "user", content: mode === "ordinary" ? "other" : "proposal"},
          ...(mode === "history" ? [{role: "assistant", content: "private"}] : [])]}
      expect(await rpc("/begin", proposal)).toBe(mode === "once" ? 200 : 409)
      if (mode === "once") {
        expect(await rpc("/begin", request)).toBe(409)
        expect(observer.requests).toHaveLength(2)
      }
    } finally { observer.stop() }
  }
})

const binary = process.env.LEARNED_TRANSFER_TEST_HOST
test.skipIf(!binary)("an installed independent proposal leaves the owner answer unchanged and persists a fresh-session idea", async () => {
  const root = await mkdtemp(join(resolve("."), ".lesson-"))
  try {
    const bundle = join(root, "bundle")
    expect(await Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle]).exited).toBe(0)
    const project = await fixtureProject(root)
    const answer = scriptedLearnedTransferAnswer(learningSource)
    let calls = 0
    const result = await runLearnedTransferHost({ binary: binary!, bundle, project, root, arm: "source",
      fixture: learningSource, postAnswerStudy: true,
      scripted: { answer, respond(input) {
        if (input.phase !== "post-answer") return
        calls++
        expect(input.tools).toEqual([])
        expect(input.messages.filter(m => m.role === "user")).toHaveLength(1)
        return { text: JSON.stringify({ candidate: scriptedLearnedMethodCandidate,
          support: learningSource.sources.map((r,i) => ({ source: i+1, quote: r.content.split("\n")[1] })) }) }
      } } })
    expect({ problem: result.problem, calls, status: result.proposal?.status }).toEqual({ problem: null, calls: 1, status: "saved" })
    expect(result.answer).toBe(answer)
    expect(result.actions).toHaveLength(0)
    expect(result.reads).toHaveLength(2)
    const memory = new MethodMemory({ directory: project.directory, project: project.id, enabled: true })
    expect((await memory.listCandidates()).map(c => c.digest)).toEqual([result.proposal!.method!])
    expect((await verifiedProposal(result, project, memory, learningSource))?.digest).toBe(result.proposal!.method!)
    expect(await verifiedProposal({...result, reads: result.reads.slice(1)}, project, memory, learningSource)).toBeUndefined()
    expect(await verifiedProposal({...result, answer: "changed"}, project, memory, learningSource)).toBeUndefined()
  } finally { await rm(root, {recursive: true, force: true, maxRetries: 3}) }
}, 60_000)
