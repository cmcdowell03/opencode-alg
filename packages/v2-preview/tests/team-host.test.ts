import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { canonicalDirectory, InvestigationHost } from "../src/host.ts"
import { TeamStore } from "../src/team/store.ts"
import type { TeamConfigInput } from "../src/team/config.ts"
import { dropWorkerEchoes, ownerBriefing, PRESSURE_SHARE, pressureNotice, promptSizes, registerEchoFilter, registerTeam, settleTranscript, notesBriefing, sizingBriefing,
  TEAM_SESSION_PREFIX, verbatimRecord } from "../src/team/register.ts"

type Context = Plugin.Context
type Session = Awaited<ReturnType<Context["session"]["get"]>>
type Message = Awaited<ReturnType<Context["session"]["context"]>>[number]
type Execute = (input: object, call: { sessionID: string; agent: string; signal: AbortSignal;
  progress?: (data: Record<string, unknown>) => Promise<void> }) => Promise<{ content: string; metadata?: Record<string, unknown> }>

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

const config: TeamConfigInput = {
  specialists: [
    { id: "scout", agent: "alg-scout", skills: ["lot-reader"], deny: ["edit"], instructions: "Inventory.", when: "Sizing" },
    { id: "verifier", agent: "alg-verifier", kind: "checker", instructions: "Verify.", when: "Checks" },
  ],
  waitMs: 2_000,
}

const reportText = (summary: string, extra: object = {}) => "```json\n" + JSON.stringify({ summary, ...extra }) + "\n```"

const teamResult = (digest: object, name = "alg_team") => ({
  role: "tool", content: [{ type: "tool-result", name, result: { type: "text", value: JSON.stringify(digest) } }],
})
const continueMessage = { role: "user", content: [{ type: "text", text: "continue" }] }
const ownerRequest = (messages: object[], sessionID = "owner") => ({
  sessionID, agent: "orchestrator", model: { providerID: "openai", id: "terra" }, tools: {}, system: [], messages,
})
const fireHook = async (hooks: Map<string, Array<(event: any) => unknown>>, kind: string, event: object) => {
  for (const callback of hooks.get(kind) ?? []) await callback(event)
}

async function fixture(behaviour: (session: Session, text: string) => string | "fail" = () => reportText("ok")) {
  const directory = await canonicalDirectory(await mkdtemp(join(import.meta.dir, ".team-host-")))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const projectID = "project"
  const model = { providerID: "openai", id: "terra" }
  const sessions = new Map<string, Session>([["owner", { id: "owner", agent: "orchestrator", model, projectID,
    location: { directory }, time: {} } as unknown as Session]])
  const histories = new Map<string, Message[]>()
  const idle = new Map<string, () => void>()
  const hooks = new Map<string, Array<(event: any) => unknown>>()
  const created: any[] = []
  const prompts: any[] = []
  const interrupted: string[] = []
  let execute: Execute | undefined
  let clock = 1000
  const hook = async (name: string, callback: (event: any) => unknown) => {
    hooks.set(name, [...(hooks.get(name) ?? []), callback])
    return { dispose: async () => { hooks.set(name, (hooks.get(name) ?? []).filter(c => c !== callback)) } }
  }
  const ctx = {
    location: { directory, project: { id: projectID } },
    model: { async list() { return { data: [{ providerID: "openai", id: "terra", limit: { context: 32768 } }] } } },
    agent: {
      async get({ agentID }: { agentID: string }) {
        return { location: { directory }, data: { id: agentID, mode: agentID === "build" ? "primary" : "subagent", permissions: [] } }
      },
    },
    permission: { hook: (name: string, callback: any) => hook("permission." + name, callback) },
    session: {
      hook,
      async get({ sessionID }: { sessionID: string }) {
        const session = sessions.get(sessionID)
        if (!session) throw new Error("unknown session")
        return session
      },
      async create(input: any) {
        created.push(input)
        const child = { ...input, projectID, time: {} }
        sessions.set(input.id, child)
        histories.set(input.id, [])
        return child
      },
      async prompt(input: any) {
        prompts.push(input)
        const history = histories.get(input.sessionID)!
        history.push({ type: "user", id: input.id, text: input.text, metadata: input.metadata, time: { created: clock++ } } as unknown as Message)
        setTimeout(() => {
          const outcome = behaviour(sessions.get(input.sessionID)!, input.text)
          if (outcome === "fail") {
            history.push({ type: "idle", outcome: "failed", time: { created: clock++ } } as unknown as Message)
          } else {
            history.push({ type: "assistant", agent: sessions.get(input.sessionID)!.agent, finish: "stop", time: { created: clock++, completed: clock },
              content: [{ type: "text", text: outcome }], tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 5, write: 0 } } } as unknown as Message)
            history.push({ type: "idle", outcome: "succeeded", time: { created: clock++ } } as unknown as Message)
          }
          idle.get(input.sessionID)?.()
        }, 5)
        return { id: input.id, sessionID: input.sessionID, payload: { metadata: input.metadata, text: input.text } }
      },
      async context({ sessionID }: { sessionID: string }) { return [...(histories.get(sessionID) ?? [])] },
      async wait({ sessionID }: { sessionID: string }) {
        await new Promise<void>(resolve => { idle.set(sessionID, resolve); setTimeout(resolve, 50) })
      },
      async interrupt({ sessionID }: { sessionID: string }) { interrupted.push(sessionID) },
    },
    tool: {
      async transform(callback: (editor: any) => void) {
        callback({ get: () => undefined, add: (tool: { execute: Execute }) => { execute = tool.execute } })
        return { dispose: async () => {} }
      },
    },
  } as unknown as Context
  const host = new InvestigationHost(ctx, directory, "orchestrator", "alg-investigation-checker")
  await registerEchoFilter(ctx, host)
  const registration = await registerTeam(ctx, host, config, ["orchestrator", "alg-investigation-checker"])
  cleanup.push(() => registration.dispose())
  const call = (input: object, agent = "orchestrator", sessionID = "owner") =>
    execute!(input, { sessionID, agent, signal: new AbortController().signal }).then(r => JSON.parse(r.content))
  return { ctx, call, created, prompts, hooks, sessions, interrupted, execute: execute!, store: new TeamStore(directory, projectID) }
}

test("live updates and the owner context follow an admitted task through an independent check", async () => {
  const { execute, hooks } = await fixture(session => session.agent === "alg-verifier"
    ? reportText("private verdict", { verdict: { result: "pass", failures: [] } }) : reportText("private report"))
  const updates: string[] = []
  const requests: any[] = []
  const result = await execute({ action: "run", tasks: [{ id: "lots", specialist: "scout",
    task: "private question", check: { specialist: "verifier" } }] }, {
    sessionID: "owner", agent: "orchestrator", signal: new AbortController().signal,
    async progress(update) {
      const text = String(update.algProgress)
      updates.push(text)
      if (!text.includes("active")) return
      const request = { sessionID: "owner", agent: "orchestrator", tools: {}, model: { providerID: "openai", id: "terra" },
        system: [], messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }] }
      requests.push(request)
      for (const cb of hooks.get("context")!) await cb(request)
    },
  })
  expect(updates[0]).toContain("queued")
  expect(updates.some(text => text.includes("scout/lots"))).toBeTrue()
  expect(updates.some(text => text.includes("verifier/lots"))).toBeTrue()
  expect(updates.join(" ")).not.toContain("private")
  expect(result.metadata?.algProgress).toBe("ALG 1/1 done")
  expect(requests[0].messages[0].content[0].text).toContain("ALG team (live)")
  expect(requests[1].messages[0].content[0].text).toContain("verifier/lots")
  const run_id = JSON.parse(result.content).run_id
  const request = requests[1]
  request.messages = [teamResult({ run_id, status: "running" }), continueMessage]
  for (const cb of hooks.get("context")!) await cb(request)
  expect(request.messages.at(-2).content[0].text).toContain('"status":"done"')
})

test("a broken progress consumer does not repeat a dispatch or lose the result", async () => {
  const { execute, created } = await fixture()
  const result = await execute({ action: "run", tasks: [{ id: "one", specialist: "scout", task: "x" }] }, {
    sessionID: "owner", agent: "orchestrator", signal: new AbortController().signal,
    async progress() { throw new Error("disconnected") },
  })
  expect(created).toHaveLength(1)
  expect(JSON.parse(result.content).tasks[0].status).toBe("done")
})

test("the owner dispatches a checked task through native child sessions", async () => {
  const { call, created, prompts } = await fixture((session, text) => session.agent === "alg-verifier"
    ? reportText("verified", { verdict: { result: "pass", failures: [] } })
    : reportText("three lots", { answer: "3", findings: [{ claim: "3 lots", evidence: ["lots.csv:1"] }],
      lessons: [{ kind: "environment", text: "Lot files live under data/lots." }] }))
  const digest = await call({ action: "run", goal: "Count lots", tasks: [
    { id: "count", specialist: "scout", task: "How many lots?", check: { specialist: "verifier" } },
  ] })
  expect(digest.status).toBe("done")
  expect(digest.tasks[0]).toMatchObject({ id: "count", status: "done", check: "pass", answer: "3" })
  expect(digest.tokens).toEqual({ input: 100, output: 20 })
  expect(created).toHaveLength(2)
  expect(created[0].id.startsWith(TEAM_SESSION_PREFIX)).toBeTrue()
  expect(created[0]).toMatchObject({ parentID: "owner", agent: "alg-scout", model: { providerID: "openai", id: "terra" } })
  expect(created[0].permissions).toContainEqual({ action: "alg_investigation", resource: "*", effect: "deny" })
  expect(created[0].permissions).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
  expect(prompts[0].skills).toEqual([{ id: "lot-reader" }])
  expect(prompts[0].delivery).toBe("queue")
  expect(prompts[1].skills).toBeUndefined()

  const roster = await call({ action: "roster" })
  expect(roster.specialists[0]).toMatchObject({ id: "scout", record: { dispatched: 1, reported: 1, check_pass: 1 }, inbox: 1 })
  const lessons = await call({ action: "lessons" })
  expect(lessons.lessons[0]).toMatchObject({ specialist: "scout", kind: "environment", runs: 1, status: "inbox" })
  const promoted = await call({ action: "promote", lesson_ids: [lessons.lessons[0].id] })
  expect(promoted.promoted).toHaveLength(1)
  const full = await call({ action: "read", task_id: "count" })
  expect(full.report.findings[0].evidence).toEqual(["lots.csv:1"])
  expect(full.check.verdict.result).toBe("pass")
  expect(await call({ action: "feedback", task_id: "count", rating: "useful" })).toMatchObject({ recorded: true })
  expect((await call({ action: "roster" })).specialists[0].record.useful).toBe(1)
})

test("a failed worker session is reported, not hidden", async () => {
  const { call } = await fixture(() => "fail")
  const digest = await call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }] })
  expect(digest.tasks[0].status).toBe("failed")
  expect(digest.tasks[0].error).toContain("failed")
})

test("only the top-level owner may use the team, and plans are validated", async () => {
  const { call } = await fixture()
  expect((await call({ action: "roster" }, "build")).error).toContain("owner")
  expect((await call({ action: "run", tasks: [{ id: "a", specialist: "ghost", task: "x" }] })).error).toContain("Unknown specialist")
  expect((await call({ action: "status" })).error).toContain("Unknown run")
})

test("a task option written beside tasks is refused, not dropped", async () => {
  const { call, sessions } = await fixture()
  const task = { id: "count", specialist: "scout", task: "Count your slice.", range: { from: 0, to: 59, size: 20 } }
  // A model that puts the check next to tasks would otherwise get a run with no check and never be told.
  const one = await call({ action: "run", tasks: [task], check: { specialist: "verifier", sample: 2 } })
  expect(one.error).toContain("check belongs inside a task")
  const two = await call({ action: "run", tasks: [task], reduce: "sum", check: { specialist: "verifier" } })
  expect(two.error).toContain("check, reduce belong inside a task")
  expect(two.error).toContain("Nothing was dispatched")
  // Only the owner session exists: no worker was started.
  expect(sessions.size).toBe(1)
  // Unset options are not a mistake.
  expect((await call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }], check: null })).status).toBe("done")
})

test("team sessions lose ALG tools and never wait for approval", async () => {
  const { hooks } = await fixture()
  const evaluate = hooks.get("permission.evaluate")![0]!
  const ask = { sessionID: TEAM_SESSION_PREFIX + "1".repeat(32), action: "bash", resources: ["*"], effect: "ask" }
  await evaluate(ask)
  expect(ask.effect).toBe("deny")
  const alg = { sessionID: TEAM_SESSION_PREFIX + "1".repeat(32), action: "alg_team", resources: ["*"], effect: "allow" }
  await evaluate(alg)
  expect(alg.effect).toBe("deny")
  const owner = { sessionID: "owner", action: "bash", resources: ["*"], effect: "ask" }
  await evaluate(owner)
  expect(owner.effect).toBe("ask")
  const request = { sessionID: TEAM_SESSION_PREFIX + "1".repeat(32), agent: "alg-scout", messages: [], system: [] as any[],
    model: { providerID: "openai", id: "terra" }, tools: { read: {}, alg_team: {}, alg_investigation: {} } }
  for (const callback of hooks.get("context")!) await callback(request)
  expect(Object.keys(request.tools)).toEqual(["read"])
  expect(request.system).toEqual([])
})

test("a stale owner index cannot disclose another session's result after compaction", async () => {
  const { call, hooks, store } = await fixture(() => reportText("private answer"))
  const digest = await call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }] })
  await store.registerRun("different-owner", digest.run_id)
  const request = { sessionID: "different-owner", agent: "orchestrator", tools: {}, system: [],
    model: { providerID: "openai", id: "terra" }, messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }] }
  for (const cb of hooks.get("context")!) await cb(request)
  expect(request.messages).toHaveLength(1)
})

test("overlapping runs refresh the newest genuine status for each run", async () => {
  const { ctx, call, hooks, store } = await fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const prompt = ctx.session.prompt
  ctx.session.prompt = async input => {
    if (input.text?.includes("hold earlier work")) {
      entered.resolve()
      await release.promise
    }
    return prompt(input)
  }

  const unrelated = await call({ action: "run", tasks: [{ id: "old", specialist: "scout", task: "unrelated work" }] })
  const pending = call({ action: "run", tasks: [{ id: "earlier", specialist: "scout", task: "hold earlier work" }] })
  let earlier: { run_id: string; status: string }
  let recent: { run_id: string; status: string }
  try {
    await entered.promise
    earlier = await call({ action: "status", run_id: store.runsFor("owner").at(-1) })
    expect(earlier.status).toBe("running")
    recent = await call({ action: "run", tasks: [{ id: "recent", specialist: "scout", task: "finish later dispatch first" }] })
    expect(recent.status).toBe("done")

    const compacted = ownerRequest([continueMessage])
    await fireHook(hooks, "context", compacted)
    expect(JSON.stringify(compacted.messages)).toContain("ALG team (live): " + earlier.run_id)
    expect(JSON.stringify(compacted.messages)).not.toContain(recent.run_id)
  } finally {
    release.resolve()
  }
  const finished = await pending
  expect(finished.status).toBe("done")

  const quoted = { role: "user", content: [{ type: "text", text: JSON.stringify({ ...unrelated, status: "running" }) }] }
  const unrelatedTool = teamResult({ ...recent, status: "running" }, "some_other_tool")
  const messages = [teamResult(finished), teamResult(earlier), teamResult(recent), quoted, unrelatedTool, continueMessage]
  const request = ownerRequest([...messages])
  await fireHook(hooks, "context", request)
  const projection = JSON.stringify(request.messages.at(-2))
  expect(projection).toContain(earlier.run_id)
  expect(projection).toContain("done")
  expect(projection).not.toContain(unrelated.run_id)
  expect(projection).not.toContain(recent.run_id)
  await fireHook(hooks, "context", request)
  expect(request.messages).toHaveLength(messages.length + 1)

  const current = [teamResult(earlier), teamResult(recent), teamResult(finished),
    teamResult(earlier, "some_other_tool"), quoted, continueMessage]
  request.messages = [...current]
  await fireHook(hooks, "context", request)
  expect(request.messages).toEqual(current)
})

test("compaction replaces bounded recovered run pointers with current owner-only state", async () => {
  const { call, hooks, store } = await fixture()
  const finished = await call({ action: "run", tasks: [{ id: "seed", specialist: "scout", task: "x" }] })
  const seed = store.readRun(finished.run_id)!
  const recovered = Array.from({ length: 5 }, (_, i) => "team-" + String(i).padStart(16, "0"))
  for (const runId of recovered) {
    store.writeRun({ ...seed, runId, status: "running", tasks: [] })
    await store.registerRun("owner", runId)
  }
  const foreign = "team-ffffffffffffffff"
  store.writeRun({ ...seed, runId: foreign, owner: "other", status: "running" })
  await store.registerRun("owner", foreign)

  const request = ownerRequest([continueMessage])
  await fireHook(hooks, "context", request)
  const projection = JSON.stringify(request.messages[0])
  expect(projection.match(/ALG team \(last recorded\)/g)).toHaveLength(4)
  for (const id of recovered.slice(1)) expect(projection).toContain(id)
  expect(projection).not.toContain(recovered[0]!)
  expect(projection).not.toContain(foreign)
  expect(projection).not.toContain(finished.run_id)

  const settled = recovered.at(-1)!
  store.writeRun({ ...seed, runId: settled, status: "done" })
  await fireHook(hooks, "compaction", request)
  expect(request.messages).toEqual([continueMessage])
  await fireHook(hooks, "context", request)
  expect(JSON.stringify(request.messages[0])).toContain(recovered[0]!)
  expect(JSON.stringify(request.messages[0])).not.toContain(settled)
  expect(request.messages).toHaveLength(2)
})

test("retry leaves a cancelled run alone while its previous executor settles", async () => {
  const { ctx, call, store, created } = await fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const prompt = ctx.session.prompt
  ctx.session.prompt = async input => {
    if (created.length === 1) {
      entered.resolve()
      await release.promise
    }
    return prompt(input)
  }
  const pending = call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }] })
  let run_id: string
  try {
    await entered.promise
    run_id = store.runsFor("owner").at(-1)!
    expect((await call({ action: "cancel", run_id })).status).toBe("cancelled")
    expect((await call({ action: "retry", run_id })).status).toBe("cancelled")
    expect(store.readRun(run_id)?.status).toBe("cancelled")
    expect(created).toHaveLength(1)
  } finally {
    release.resolve()
  }
  expect((await pending).status).toBe("cancelled")
  expect((await call({ action: "retry", run_id })).status).toBe("done")
  expect(created).toHaveLength(2)
})

test("after compaction the owner is pointed back at its latest run", async () => {
  const { call, hooks } = await fixture()
  const digest = await call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }] })
  const request = { sessionID: "owner", agent: "orchestrator", tools: {}, model: { providerID: "openai", id: "terra" }, system: [] as any[],
    messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }] as any[] }
  for (const callback of hooks.get("context")!) await callback(request)
  expect(request.messages).toHaveLength(2)
  expect(request.messages[0].content[0].text).toContain(digest.run_id)
  // A visible run ID needs no pointer, and earlier pointers are removed.
  for (const callback of hooks.get("context")!) await callback(request)
  expect(request.messages).toHaveLength(2)
})

test("a range fan-out returns summed totals, retry finishes what failed, and the result survives compaction", async () => {
  let outage = true
  const { call, created, hooks } = await fixture((_session, text) => {
    const item = /Item assigned to you: (\d+)-(\d+)/.exec(text)
    if (!item) return reportText("fixed", { data: { records: 0 } })
    if (item[1] === "20" && outage) return "fail"
    return reportText("counted", { answer: "long ".repeat(100), data: { records: Number(item[2]) - Number(item[1]) + 1, T4: { rejects: 1 } } })
  })
  const first = await call({ action: "run", goal: "Count records", tasks: [
    { id: "count", specialist: "scout", task: "Count the records at these positions. Report data {records, T4: {rejects}}.",
      range: { from: 0, to: 39, size: 10 }, reduce: "sum" },
  ] })
  expect(first.status).toBe("done")
  expect(first.tasks).toBeUndefined()
  expect(first.fan_out[0]).toMatchObject({ id: "count", slices: 4, done: 3, totals: { records: 30, T4: { rejects: 3 } } })
  expect(first.fan_out[0].not_done.map((t: { id: string; status: string }) => [t.id, t.status])).toEqual([["count-3", "failed"]])
  expect(first.next).toContain("action retry")
  // The failed slice had its own retry before it was reported: four slices and one fresh worker.
  expect(created).toHaveLength(5)

  outage = false
  const second = await call({ action: "retry" })
  expect(second.run_id).toBe(first.run_id)
  expect(second.fan_out[0]).toMatchObject({ slices: 4, done: 4, totals: { records: 40, T4: { rejects: 4 } } })
  expect(second.fan_out[0].not_done).toBeUndefined()
  expect(created).toHaveLength(6)
  expect(JSON.stringify(second).length).toBeLessThan(700)
  expect((await call({ action: "retry" })).fan_out[0].done).toBe(4)
  expect(created).toHaveLength(6)

  // After compaction the totals are restated without another tool call.
  const request = { sessionID: "owner", agent: "orchestrator", tools: {}, model: { providerID: "openai", id: "terra" }, system: [] as any[],
    messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }] as any[] }
  for (const callback of hooks.get("context")!) await callback(request)
  expect(request.messages).toHaveLength(2)
  expect(request.messages[0].content[0].text).toContain("\"totals\":{\"records\":40,\"T4\":{\"rejects\":4}}")
  expect((await call({ action: "read", task_id: "count-3" })).report.data).toEqual({ records: 10, T4: { rejects: 1 } })
})

test("transcripts settle on the idle marker, or on the session record when it is absent", () => {
  const user = { type: "user", id: "msg_1", time: { created: 10 } } as unknown as Message
  const answer = { type: "assistant", finish: "stop", time: { created: 11, completed: 12 }, content: [{ type: "text", text: "hi" }],
    tokens: { input: 7, output: 3, reasoning: 0, cache: { read: 0, write: 0 } } } as unknown as Message
  expect(settleTranscript([user], "msg_1", 0)).toBeUndefined()
  expect(settleTranscript([user, answer, { type: "idle", outcome: "succeeded" } as unknown as Message], "msg_1", 0))
    .toEqual({ state: "done", text: "hi", tokens: { input: 7, output: 3, reasoning: 0, cacheRead: 0 }, context: { first: 7, peak: 7 } })
  expect(settleTranscript([user, answer, { type: "idle", outcome: "interrupted" } as unknown as Message], "msg_1", 0)?.state).toBe("failed")
  expect(settleTranscript([user, answer], "msg_1", 0)).toBeUndefined()
  expect(settleTranscript([user, answer], "msg_1", 0, { outcome: "succeeded", time: { busy: 10, idle: 13 } } as never)?.state).toBe("done")
  // A compacted window without the prompt falls back to messages created after dispatch.
  expect(settleTranscript([answer, { type: "idle", outcome: "succeeded", time: { created: 13 } } as unknown as Message], "msg_1", 11)?.state).toBe("done")
})

test("a worker's first and fullest requests are measured from the host's token counts", () => {
  const call = (input: number, read: number) => ({ type: "assistant", finish: "tool-calls", time: { created: 11 }, content: [],
    tokens: { input, output: 5, reasoning: 0, cache: { read, write: 0 } } }) as unknown as Message
  expect(promptSizes([call(3000, 0), call(400, 3100), call(900, 3500), call(0, 0)])).toEqual({ first: 3000, peak: 4400 })
  expect(promptSizes([{ type: "user" } as unknown as Message])).toBeUndefined()
})

test("the owner is told the plugin sizes range fan-outs, and what it has measured", () => {
  expect(sizingBriefing([], 0.33)).toContain("give the whole range in one task")
  expect(sizingBriefing([], 0.33)).not.toContain("Measured on earlier runs")
  const fact = { id: "F1", kind: "slice_cost", specialist: "counter", model: "openai/sol", context: 32768, status: "confirmed",
    base: 3000, fixed: 0, per_unit: 180, runs: ["a", "b"], observations: [], overflows: 0, contradictions: 0, first: 1, last: 2 } as const
  const text = sizingBriefing([{ ...fact, runs: [...fact.runs], observations: [] }], 0.33)
  expect(text).toContain("counter on openai/sol: its first request takes about 3,000 tokens and each unit of its range about 180 more")
  expect(text).toContain("slices of 43 units fill about 33% of its context (2 runs)")
  const records = [{ specialist: "counter", model: "openai/sol", pass: 29, fail: 0, inconclusive: 0, streak: 29 },
    { specialist: "counter", model: "openai/terra", pass: 11, fail: 1, inconclusive: 0, streak: 11 },
    { specialist: "counter", model: "openai/luna", pass: 65, fail: 1, inconclusive: 0, streak: 4 },
    { specialist: "verifier", model: "openai/luna", pass: 75, fail: 1, inconclusive: 0, streak: 14 }]
  const checks = sizingBriefing([], 0.33, records)
  expect(checks).toContain("counter on openai/sol passed 29 of 29, so the plugin checks at most one slice of its sized fan-outs")
  // One failure in 12 is too many; one in 66 is not, once 10 checks in a row have passed since.
  expect(checks).toContain("counter on openai/terra passed 11 of 12; every slice you ask to check is checked;")
  expect(checks).toContain("counter on openai/luna passed 65 of 66; every slice you ask to check is checked until it passes 10 in a row")
  expect(checks).toContain("verifier on openai/luna passed 75 of 76, the last 14 in a row, so the plugin checks at most one slice")
  expect(notesBriefing([])).toBeUndefined()
  expect(notesBriefing([{ specialist: "counter", path: "/p/SKILL.md", notes: 2 }])).toContain(
    "counter has 2 adopted notes, collected in a draft skill at /p/SKILL.md. The drafts are not installed")
})

test("a turn in which the worker was compacted is marked as out of context", () => {
  const user = { type: "user", id: "msg_1", time: { created: 10 } } as unknown as Message
  const answer = { type: "assistant", finish: "stop", time: { created: 12, completed: 13 }, content: [{ type: "text", text: "partial" }],
    tokens: { input: 7, output: 3, reasoning: 0, cache: { read: 0, write: 0 } } } as unknown as Message
  const compaction = (created: number) => ({ type: "compaction", status: "completed", summary: "s", time: { created } }) as unknown as Message
  const idle = (outcome: string) => ({ type: "idle", outcome }) as unknown as Message
  expect(settleTranscript([user, compaction(11), answer, idle("succeeded")], "msg_1", 0)).toMatchObject({ state: "done", overflowed: true })
  expect(settleTranscript([user, compaction(11), answer, idle("failed")], "msg_1", 0)).toMatchObject({ state: "failed", overflowed: true })
  // A compaction before this prompt belongs to an earlier turn.
  expect(settleTranscript([compaction(5), user, answer, idle("succeeded")], "msg_1", 0)).not.toHaveProperty("overflowed")
  // When the window no longer holds the prompt, a compaction made after dispatch still counts.
  const later = { type: "idle", outcome: "succeeded", time: { created: 14 } } as unknown as Message
  expect(settleTranscript([compaction(11), answer, later], "msg_1", 10)).toMatchObject({ state: "done", overflowed: true })
})

test("the owner learns its context size and is pushed to delegate when a turn outgrows it", async () => {
  const { call, hooks } = await fixture()
  const fire = async (name: string, event: object) => { for (const callback of hooks.get(name) ?? []) await callback(event) }
  const owner = () => ({ sessionID: "owner", agent: "orchestrator", tools: {}, model: { providerID: "openai", id: "terra" },
    system: [] as any[], messages: [{ role: "user", content: [{ type: "text", text: "count every record" }] }] as any[] })
  const texts = (request: { system: any[] }) => request.system.map(part => part.text as string)

  await fire("prompt", { sessionID: "owner" })
  const quiet = owner()
  await fire("context", quiet)
  expect(texts(quiet)).toEqual([ownerBriefing(32768)])
  expect(texts(quiet)[0]).toContain("32,768 tokens")
  // Hooks run again on the same request without duplicating their text.
  await fire("context", quiet)
  expect(quiet.system).toHaveLength(1)

  // Reading past half the context raises the notice.
  const heavy = owner()
  heavy.messages.push({ role: "tool", content: [{ type: "text", text: "x".repeat(Math.ceil(32768 * PRESSURE_SHARE * 3.5) + 100) }] })
  await fire("context", heavy)
  expect(texts(heavy)[1]).toContain("% full")

  // So does a compaction during the turn.
  await fire("compaction", { sessionID: "owner", agent: "orchestrator", tools: {} })
  const compacted = owner()
  await fire("context", compacted)
  expect(texts(compacted)).toEqual([ownerBriefing(32768), pressureNotice({ compactions: 1 })])

  // Once the team runs, the notice stops; a new prompt starts a new turn.
  expect((await call({ action: "run", tasks: [{ id: "a", specialist: "scout", task: "x" }] })).status).toBe("done")
  const after = owner()
  await fire("context", after)
  expect(texts(after)).toEqual([ownerBriefing(32768)])
  await fire("prompt", { sessionID: "owner" })
  await fire("compaction", { sessionID: "owner", agent: "orchestrator", tools: {} })
  const next = owner()
  await fire("context", next)
  expect(texts(next)[1]).toContain("compacted 1 time")

  // Other agents and team workers get neither.
  const other = { ...owner(), agent: "build" }
  await fire("context", other)
  expect(other.system).toEqual([])
})

test("worker reports the host hands to the owner never reach its model", async () => {
  const { hooks } = await fixture()
  const fire = async (name: string, event: object) => { for (const callback of hooks.get(name) ?? []) await callback(event) }
  const worker = TEAM_SESSION_PREFIX + "a".repeat(32)
  const echo = (id: string, body: string, tagged = true) => ({ role: "user", ...(tagged ? { metadata: { source: "subagent", childID: id } } : {}),
    content: [{ type: "text", text: "<subagent sessionID=\"" + id + "\" state=\"completed\" description=\"x\">\n" + body + "\n</subagent>" }] })
  const question = { role: "user", content: [{ type: "text", text: "Which tool is worst? Reply as `T9: 12/340 = 0.035`." }] }
  const call = { role: "assistant", content: [{ type: "reasoning", text: "hidden" }, { type: "tool-call", id: "c1", name: "alg_team", input: { action: "run" } }] }
  const result = { role: "tool", content: [{ type: "tool-result", id: "c1", name: "alg_team", result: { type: "text", value: "{\"totals\":{\"T4\":3}}" } }] }
  const other = echo("ses_someone_else", "a native sub-agent's answer")
  const owner = (messages: object[]) => ({ sessionID: "owner", agent: "orchestrator", tools: {}, model: { providerID: "openai", id: "terra" },
    system: [] as any[], messages: messages as any[] })

  // Matched by the host's metadata or, without it, by the text; other sub-agents' messages stay.
  const messages = [question, call, result, echo(worker, "x".repeat(5000)), other, echo(worker, "y".repeat(5000), false)] as any[]
  expect(dropWorkerEchoes([...messages])).toBe(2)
  const request = owner(messages)
  await fire("prompt", { sessionID: "owner", prompt: { text: question.content[0]!.text } })
  await fire("context", request)
  expect(request.messages).toEqual([question, call, result, other])
  expect(JSON.stringify(request.system)).not.toContain("% full")

  // Reports that arrive after the owner's turn ended leave it one short notice to answer.
  const late = owner([question, { role: "assistant", content: [{ type: "text", text: "T4" }] }, echo(worker, "z".repeat(5000)), echo(worker, "w")])
  await fire("context", late)
  expect(late.messages).toHaveLength(3)
  expect(late.messages[2].content[0].text).toContain("2 worker sessions have finished")
  await fire("context", late)
  expect(late.messages).toHaveLength(3)

  // When those reports are why the host compacts, the conversation is kept word for word and no model is asked.
  const summarize = { role: "user", content: [{ type: "text", text: "You MUST summarize the conversation above into a structured summary." }] }
  const compaction = { ...owner([question, call, result, echo(worker, "x".repeat(90_000)), summarize]), result: undefined as { summary: string } | undefined }
  await fire("compaction", compaction)
  expect(compaction.result!.summary).toContain("## Objective")
  expect(compaction.result!.summary).toContain("[user] Which tool is worst? Reply as `T9: 12/340 = 0.035`.")
  expect(compaction.result!.summary).toContain("[assistant called alg_team] {\"action\":\"run\"}")
  expect(compaction.result!.summary).toContain("[result of alg_team] {\"totals\":{\"T4\":3}}")
  expect(compaction.result!.summary).not.toContain("xxxx")
  expect(compaction.result!.summary).not.toContain("You MUST summarize")
  // Nothing was lost, so nothing is restated afterwards.
  const after = owner([{ role: "user", content: [{ type: "text", text: "<conversation-checkpoint>" + compaction.result!.summary }] }])
  await fire("context", after)
  expect(after.messages).toHaveLength(1)

  // A conversation that is large in its own right is left to the host, and the request is restated after its summary.
  const big = { ...owner([question, call, { role: "tool", content: [{ type: "tool-result", id: "c1", name: "records_read_many",
    result: { type: "text", value: "r".repeat(80_000) } }] }, echo(worker, "x")]), result: undefined as { summary: string } | undefined }
  await fire("compaction", big)
  expect(big.result).toBeUndefined()
  expect(big.messages).toHaveLength(3)
  const summarized = owner([{ role: "user", content: [{ type: "text", text: "<conversation-checkpoint>## Objective\n- Find the worst tool." }] }])
  await fire("context", summarized)
  expect(summarized.messages).toHaveLength(2)
  expect(summarized.messages[0].content[0].text).toContain("word for word: \"Which tool is worst? Reply as `T9: 12/340 = 0.035`.\"")
  expect(JSON.stringify(summarized.system)).toContain("compacted 1 time")
  // A new prompt starts a new turn: the earlier request is no longer restated.
  await fire("prompt", { sessionID: "owner", prompt: { text: "Thanks." } })
  const next = owner([{ role: "user", content: [{ type: "text", text: "Thanks." }] }])
  await fire("context", next)
  expect(next.messages).toHaveLength(1)
})

test("a word-for-word record is refused when it would not fit or holds non-text content", () => {
  const user = { role: "user", content: [{ type: "text", text: "Count the lots." }] }
  expect(verbatimRecord([user] as any[], 2000)).toContain("[user] Count the lots.")
  expect(verbatimRecord([user] as any[], 100)).toBeUndefined()
  expect(verbatimRecord([{ role: "user", content: [{ type: "media", media: {} }] }] as any[], 2000)).toBeUndefined()
  expect(verbatimRecord([{ role: "system", content: [{ type: "text", text: "rules" }] }] as any[], 2000)).toBeUndefined()
  const error = { role: "tool", content: [{ type: "tool-result", id: "1", name: "records_read", result: { type: "error", value: "Record path unavailable" } }] }
  expect(verbatimRecord([user, error] as any[], 2000)).toContain("[error from records_read] Record path unavailable")
})

test("a worker the host compacts is reported as out of context", async () => {
  let compact = (_id: string) => {}
  const { call, hooks } = await fixture(session => { compact(session.id); return reportText("partial") })
  compact = id => { for (const callback of hooks.get("compaction") ?? []) void callback({ sessionID: id, agent: "alg-team-scout", messages: [] }) }
  const digest = await call({ action: "run", tasks: [{ id: "count", specialist: "scout", task: "Count your slice.", range: { from: 0, to: 19, size: 10 } }] })
  expect(digest.tasks.map((task: { out_of_context?: boolean }) => task.out_of_context)).toEqual([true, true])
  expect(digest.next).toContain("2 slices were too large for one worker")
  expect(digest.next).toContain("smaller size")
})
