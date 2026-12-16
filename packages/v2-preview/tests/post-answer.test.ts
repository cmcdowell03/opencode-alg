import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { MethodMemory } from "../src/method-memory.ts"
import { lessonPaths, lessonResult, postAnswerLearner, verifyProposal } from "../src/post-answer.ts"
import { readReceipt } from "../src/journal.ts"

const content = "A full observation is required before evaluation."
const candidate = {decisionKind: "complete-observation", requiredRoles: [{name: "observation", unit: "sample"}],
  applicability: "Check completeness before comparing observed values.", counterexample: "Do not infer missing values."}
const support = [{source: 1, quote: "full observation"}]
const valid = JSON.stringify({candidate, support})

test("a strict proposal must ground every link once and cannot smuggle an implementation", () => {
  expect(verifyProposal(valid, [content])?.candidate).toEqual(candidate)
  expect(verifyProposal('{"abstain":true}', [content])).toBeUndefined()
  for (const bad of [
    '{"abstain":false,"abstain":true}', '{"abstain":true,"candidate":{}}', "Here is " + valid,
    JSON.stringify({candidate, support, approve: true}),
    JSON.stringify({candidate: {...candidate, recipeKind: "revision-replay"}, support}),
    JSON.stringify({candidate: {...candidate, excludeTerms: ["other"]}, support}),
    JSON.stringify({candidate, support: [{source: 1, quote: "invented observation"}]}),
    JSON.stringify({candidate, support: [{source: 2, quote: "full observation"}]}),
  ]) expect(() => verifyProposal(bad, [content])).toThrow()
  expect(() => verifyProposal(valid, [content, content])).toThrow()
  expect(() => verifyProposal(JSON.stringify({candidate, support: [...support, ...support]}), [content, content])).toThrow()
})

type Owner = Parameters<Awaited<ReturnType<typeof postAnswerLearner>>["learn"]>[0]
async function exercise(mode: "ok" | "revoked" | "new-turn" | "abstain" | "provider" | "oversized" | "foreign" |
  "duplicate" | "navigation" | "unlisted" | "list-only") {
  const directory = await mkdtemp(join(tmpdir(), "alg-proposal-"))
  try {
    const project = "project"
    const owner = {id: "owner", projectID: project, agent: "orchestrator"} as Owner
    const paths = lessonPaths(directory, project, owner.id)
    const memory = new MethodMemory({directory, project, enabled: true})
    if (mode === "duplicate") await memory.saveCandidate(candidate,
      {sessionId: "other", findingId: "prior", provenanceSha256: "1".repeat(64)})
    const history: unknown[] = [
      {type: "user", id: "old", text: "do not send earlier messages"},
      {type: "user", id: "prompt", text: mode === "oversized" ? "x".repeat(13000) : "Check sample"},
      {type: "assistant", agent: mode === "foreign" ? "other" : owner.agent, id: "read", finish: "tool-calls",
        content: [{type: "tool", id: "call", name: "inspect", time: {completed: 1}, state: {
          status: "completed", input: {path: "sample.md"}, content: [{type: "text", text: JSON.stringify({
            path: "sample.md", receipt: "r1", content,
          })}],
        }}]},
      {type: "assistant", agent: owner.agent, id: "answer", finish: "stop", time: {completed: 2},
        content: [{type: "text", text: "Insufficient sample."}]},
      {type: "idle"},
    ]
    if (mode === "navigation" || mode === "unlisted" || mode === "list-only") {
      history.splice(2, mode === "list-only" ? 1 : 0, {type: "assistant", agent: owner.agent, id: "listing",
        finish: "tool-calls", content: [{type: "tool", name: mode === "unlisted" ? "other" : "catalog",
          time: {completed: 1}, id: "catalog-call", state: {status: "completed", input: {},
            content: [{type: "text", text: "private navigation output"}]}}]})
    }
    let calls = 0
    let hook: (request: unknown) => void
    let packet: unknown
    const ctx = {permission: {assert: async () => {}}, session: {
      context: async () => structuredClone(history),
      hook: async (_: string, callback: typeof hook) => { hook = callback; return {dispose() {}} },
      generate: async ({sessionID, prompt}: {sessionID: string; prompt: string}) => {
        calls++
        const request = {sessionID, agent: owner.agent, tools: {private: true}, options: {}, messages: [
          {role: "assistant", content: [{type: "text", text: "private"}]},
          {role: "user", content: [{type: "text", text: prompt}]},
        ]}
        hook(request)
        packet = {tools: request.tools, messages: request.messages}
        if (mode === "provider") throw new Error("private provider detail")
        if (mode === "new-turn") history.push({type: "user", id: "next", text: "new task"})
        return {text: mode === "abstain" ? '{"abstain":true}' : valid}
      },
    }} as unknown as Plugin.Context
    const authorize = async () => { if (mode === "revoked" && calls) throw new Error("denied") }
    const start = () => postAnswerLearner(ctx, directory, ["inspect"], memory, ["catalog"])
    const learner = await start()
    await Promise.all([learner.learn(owner, authorize), learner.learn(owner, authorize)])
    await learner.dispose()
    const restarted = await start()
    await restarted.learn(owner, authorize)
    await restarted.dispose()
    const result = await readReceipt(paths.result, lessonResult)
    return {calls, packet, result, count: (await memory.listCandidates()).length}
  } finally { await rm(directory, {recursive: true, force: true}) }
}

test("racing idle events and restart share one durable reservation and send only the completed turn", async () => {
  const {calls, packet, result, count} = await exercise("ok")
  expect(calls).toBe(1)
  expect(count).toBe(1)
  expect(result?.status).toBe("saved")
  expect(packet).toEqual({tools: {}, messages: [{role: "user", content: [{type: "text", text: JSON.stringify({
    question: "Check sample", answer: "Insufficient sample.", sources: [{source: 1, content}],
  })}]}]})
})

test("only declared navigation can precede a read and listing output cannot be evidence", async () => {
  const nav = await exercise("navigation")
  expect(nav.result?.status).toBe("saved")
  expect(nav.packet).toEqual((await exercise("ok")).packet)
  for (const mode of ["unlisted", "list-only"] as const) {
    const skipped = await exercise(mode)
    expect(skipped.calls).toBe(0)
    expect(skipped.count).toBe(0)
  }
})

test("abstention, lost authority, a changed turn and transport failures cannot publish a new method or retry", async () => {
  for (const mode of ["revoked", "new-turn", "abstain", "provider", "oversized", "foreign", "duplicate"] as const) {
    const {calls, result, count} = await exercise(mode)
    expect(count).toBe(mode === "duplicate" ? 1 : 0)
    const skip = mode === "oversized" || mode === "foreign"
    expect(calls).toBe(skip ? 0 : 1)
    expect(result?.status).toBe(skip ? undefined : mode === "abstain" ? "abstained" : mode === "provider" ? "unavailable" : "stale")
    expect(result?.method).toBeUndefined()
  }
})
