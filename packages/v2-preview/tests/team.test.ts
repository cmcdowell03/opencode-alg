import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { canonicalDirectory } from "../src/host.ts"
import { DISPATCH_POLICY, teamConfigSchema, type TeamConfigInput } from "../src/team/config.ts"
import { agreement, renderDigest } from "../src/team/digest.ts"
import { GATHER } from "../src/team/prompt.ts"
import { lastJsonObject, parseData, parseReport, reportInstructions, sumData } from "../src/team/report.ts"
import { PlanError, planRun, reopen, TeamRunner, type WorkerPort, type WorkerReply } from "../src/team/runner.ts"
import { lessonWords, TeamStore, type RunState } from "../src/team/store.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function tempDir() {
  const directory = await canonicalDirectory(await mkdtemp(join(import.meta.dir, ".team-")))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const baseConfig: TeamConfigInput = {
  specialists: [
    { id: "scout", agent: "alg-scout", tier: "fast", instructions: "Inventory sources.", when: "Sizing and inventory" },
    { id: "analyst", agent: "alg-analyst", skills: ["factory-metrics"], instructions: "Analyse one lot.", when: "Per-item analysis" },
    { id: "second", agent: "alg-second", instructions: "Answer independently.", when: "Second opinion" },
    { id: "verifier", agent: "alg-verifier", kind: "checker", tier: "strong", instructions: "Verify claims.", when: "Independent checks" },
  ],
  models: { fast: { providerID: "openai", id: "luna" }, strong: { providerID: "openai", id: "sol" } },
}

const report = (value: object) => "Done.\n```json\n" + JSON.stringify(value) + "\n```"
const tokens = { input: 100, output: 20, reasoning: 0, cacheRead: 0 }

type Sent = { sessionId: string; promptId: string; text: string; skills: string[] }
class FakePort implements WorkerPort {
  sessions = new Map<string, { agent: string; model?: { providerID: string; id: string }; title: string; deny: string[]; prompts: Sent[] }>()
  replies = new Map<string, WorkerReply | "pending">()
  order: string[] = []
  stopped: string[] = []
  constructor(private respond: (session: { agent: string; prompts: Sent[] }, prompt: Sent) => string | WorkerReply | "pending") {}
  async open(input: Parameters<WorkerPort["open"]>[0]) {
    this.sessions.set(input.sessionId, { agent: input.agent, ...(input.model ? { model: input.model } : {}),
      title: input.title, deny: input.deny, prompts: [] })
  }
  async send(input: Sent & { marker: string }) {
    const session = this.sessions.get(input.sessionId)!
    session.prompts.push(input)
    this.order.push(session.title)
    const reply = this.respond(session, input)
    this.replies.set(input.promptId, reply === "pending" ? "pending" : typeof reply === "string" ? { state: "done", text: reply, tokens } : reply)
  }
  async reply(input: Parameters<WorkerPort["reply"]>[0]): Promise<WorkerReply> {
    await new Promise(resolve => setTimeout(resolve, 1))
    const reply = this.replies.get(input.promptId)
    if (!reply || reply === "pending") {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, input.until - Date.now())))
      return { state: "pending" }
    }
    return reply
  }
  async stop(sessionId: string) { this.stopped.push(sessionId) }
}

function harness(port: FakePort, store: TeamStore, override: Partial<TeamConfigInput> = {}) {
  const config = teamConfigSchema.parse({ ...baseConfig, ...override })
  const roster = new Map(config.specialists.map(s => [s.id, s]))
  let n = 0
  const runner = new TeamRunner({ port, store, config, roster, sessionPrefix: "ses_algv2_team_",
    newId: () => (++n).toString(16).padStart(32, "0"), ownerModel: { providerID: "openai", id: "terra" } })
  const plan = (tasks: object[], goal?: string, id = "team-" + "a".repeat(16)) =>
    planRun({ tasks: tasks as never, ...(goal ? { goal } : {}) }, roster, config, "owner", id, { providerID: "openai", id: "terra" })
  return { config, roster, runner, plan }
}

const run = (runner: TeamRunner, state: RunState, ms = 5_000) =>
  runner.execute(state, Date.now() + ms, new AbortController().signal)

describe("report contract", () => {
  test("parses the last fenced block and clips long values", () => {
    const text = "notes {\"x\":1}\n```json\n" + JSON.stringify({
      summary: "s".repeat(900), answer: 42, findings: [{ claim: "c", evidence: ["a.csv:3"], confidence: "certain" }],
      lessons: [{ kind: "method", text: "Group by lot first." }, { kind: "bogus", text: "dropped" }],
      open_questions: ["q"], skills_used: ["factory-metrics"],
    }) + "\n```"
    const parsed = parseReport(text, "worker")
    expect(parsed.ok).toBeTrue()
    if (!parsed.ok) return
    expect(parsed.report.summary.length).toBe(600)
    expect(parsed.report.answer).toBe("42")
    expect(parsed.report.findings[0]!.confidence).toBe("medium")
    expect(parsed.report.lessons).toEqual([{ kind: "method", text: "Group by lot first." }])
  })

  test("finds a trailing unfenced object and rejects missing structure", () => {
    expect(lastJsonObject("Answer: {\"summary\": \"a } b\", \"findings\": []} end")).toBe("{\"summary\": \"a } b\", \"findings\": []}")
    expect(parseReport("no json here", "worker").ok).toBeFalse()
    expect(parseReport(report({ findings: [] }), "worker").ok).toBeFalse()
  })

  test("keeps only bounded numbers in data and sums them key by key", () => {
    const parsed = parseData(JSON.parse("{\"units\": 4, \"T1\": {\"rejects\": \"2\", \"units\": 9, \"note\": \"x\"}, \"bad\": [1], \"nan\": null," +
      " \"__proto__\": {\"polluted\": 1}, \"empty\": {}}"))
    expect(parsed).toEqual({ units: 4, T1: { rejects: 2, units: 9 } })
    expect(({} as { polluted?: number }).polluted).toBeUndefined()
    expect(parseData([1, 2])).toBeUndefined()
    expect(parseData({ only: "text" })).toBeUndefined()
    const report_ = parseReport(report({ summary: "s", data: { units: 4 } }), "worker")
    expect(report_.ok && report_.report.data).toEqual({ units: 4 })
    expect(sumData([{ units: 4, T1: { rejects: 2 } }, { units: 6, T1: { rejects: 1, units: 5 }, T2: { units: 3 } }, { T1: 7, units: { x: 1 } }]))
      .toEqual({ totals: { units: 10, T1: { rejects: 3, units: 5 }, T2: { units: 3 } }, conflicts: ["T1", "units"], uneven: ["T2"] })
    expect(sumData([{ a: 1 }, { a: 2 }]).uneven).toEqual([])
  })

  test("checkers must give a verdict, and a fail must name failures", () => {
    expect(parseReport(report({ summary: "ok" }), "checker").ok).toBeFalse()
    expect(parseReport(report({ summary: "bad", verdict: { result: "fail", failures: [] } }), "checker").ok).toBeFalse()
    const parsed = parseReport(report({ summary: "ok", verdict: { result: "pass" } }), "checker")
    expect(parsed.ok && parsed.report.verdict).toEqual({ result: "pass", failures: [] })
  })
})

describe("planning", () => {
  test("expands fan-out items and rewires dependents", async () => {
    const { plan } = harness(new FakePort(() => ""), new TeamStore(await tempDir(), "p"))
    const state = plan([
      { id: "inventory", specialist: "scout", task: "List lots" },
      { id: "lots", specialist: "analyst", task: "Analyse", items: ["L1", "L2", "L3"], depends_on: ["inventory"] },
      { id: "reconcile", specialist: "analyst", task: "Combine", depends_on: ["lots"], check: { specialist: "verifier" } },
    ])
    expect(state.tasks.map(t => t.id)).toEqual(["inventory", "lots-1", "lots-2", "lots-3", "reconcile"])
    expect(state.tasks[1]!.depends_on).toEqual(["inventory"])
    expect(state.tasks[4]!.depends_on).toEqual(["lots-1", "lots-2", "lots-3"])
    expect(state.tasks[4]!.check).toEqual({ specialist: "verifier", max_attempts: 2 })
    expect(state.tasks[0]!.model).toBe("openai/luna")
    expect(state.tasks[1]!.model).toBe("openai/terra")
  })

  test("rejects unknown specialists, cycles, self-checks, checker tasks and oversize runs", async () => {
    const { plan } = harness(new FakePort(() => ""), new TeamStore(await tempDir(), "p"), { maxWorkersPerRun: 3 })
    expect(() => plan([{ id: "a", specialist: "nobody", task: "x" }])).toThrow(PlanError)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", depends_on: ["b"] },
      { id: "b", specialist: "scout", task: "y", depends_on: ["a"] }])).toThrow(/cycle/)
    expect(() => plan([{ id: "a", specialist: "verifier", task: "x" }])).toThrow(/checker/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", check: { specialist: "scout" } }])).toThrow(/checker/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", items: ["1", "2", "3", "4"] }])).toThrow(/limit is 3/)
  })
})

describe("execution", () => {
  test("runs a scout, a fan-out and a checked reconcile with dependency inputs", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort((session, prompt) => {
      if (session.agent === "alg-verifier") return report({ summary: "verified", verdict: { result: "pass", failures: [] } })
      const item = /Item assigned to you: (\w+)/.exec(prompt.text)?.[1]
      if (item) return report({ summary: "lot " + item, answer: item === "L2" ? "8 defects" : "2 defects",
        findings: [{ claim: item + " count", evidence: [item + ".csv:1"] }], lessons: [{ kind: "method", text: "Count rejects per lot first." }] })
      if (prompt.text.includes("task reconcile")) return report({ summary: "L2 is worst", answer: "L2",
        findings: [{ claim: "L2 has 8 defects", evidence: ["L2.csv:1"] }] })
      return report({ summary: "found 3 lots", answer: "L1,L2,L3", open_questions: ["Is L4 archived?"] })
    })
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([
      { id: "inventory", specialist: "scout", task: "List lots" },
      { id: "lots", specialist: "analyst", task: "Analyse", items: ["L1", "L2", "L3"], depends_on: ["inventory"] },
      { id: "reconcile", specialist: "analyst", task: "Which lot is worst?", depends_on: ["lots"], check: { specialist: "verifier" } },
    ], "Find the worst lot"))
    expect(state.status).toBe("done")
    expect(state.tasks.every(t => t.status === "done")).toBeTrue()
    expect(port.order[0]).toBe("ALG team: scout · inventory")
    expect(port.order.at(-1)).toBe("ALG team: verifier · reconcile")
    const reconcilePrompt = [...port.sessions.values()].find(s => s.title.endsWith("· reconcile") && s.agent === "alg-analyst")!.prompts[0]!.text
    expect(reconcilePrompt).toContain("8 defects")
    expect(reconcilePrompt).toContain("Team goal: Find the worst lot")
    const analyst = [...port.sessions.values()].find(s => s.agent === "alg-analyst")!
    expect(analyst.prompts[0]!.skills).toEqual(["factory-metrics"])
    // Workers and checkers are told to gather in as few turns as they can; the owner is told to size the sources itself first.
    expect(reconcilePrompt).toContain(GATHER)
    expect([...port.sessions.values()].find(s => s.title.endsWith("· reconcile") && s.agent !== "alg-analyst")!.prompts[0]!.text).toContain(GATHER)
    expect(DISPATCH_POLICY[0]).toStartWith("Size first: list the sources and read one yourself.")
    expect([...port.sessions.values()].find(s => s.agent === "alg-scout")!.model).toEqual({ providerID: "openai", id: "luna" })
    expect(state.tasks.at(-1)!.checkerReport?.verdict?.result).toBe("pass")
    const lessons = store.lessons()
    expect(lessons).toHaveLength(1)
    expect(lessons[0]!.count).toBe(1)
    const digest = JSON.parse(renderDigest(state))
    expect(digest.status).toBe("done")
    expect(digest.open_questions).toEqual(["Is L4 archived?"])
    expect(digest.tokens.input).toBe(600)
    const rows = store.scoreboard()
    expect(rows.find(r => r.specialist === "analyst")!.check_pass).toBe(1)
    expect(rows.find(r => r.specialist === "verifier")!.reported).toBe(1)
  })

  test("repairs an invalid report once in the same session", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort((session) => session.prompts.length === 1 ? "I could not format it." : report({ summary: "fixed" }))
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "a", specialist: "scout", task: "x" }]))
    expect(state.tasks[0]!.status).toBe("done")
    expect(port.sessions.size).toBe(1)
    const prompts = [...port.sessions.values()][0]!.prompts
    expect(prompts).toHaveLength(2)
    expect(prompts[1]!.text).toContain("could not be accepted")
    expect(store.dispatches("owner")).toBe(1)
  })

  test("gives an unusable report a fresh worker, then marks it invalid and blocks its dependents", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(() => "still no report")
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([
      { id: "a", specialist: "scout", task: "x" },
      { id: "b", specialist: "analyst", task: "y", depends_on: ["a"] },
    ]))
    expect(state.tasks.map(t => t.status)).toEqual(["invalid", "blocked"])
    expect(state.status).toBe("done")
    // One repair in each of two sessions: the original worker and one retry.
    expect(port.sessions.size).toBe(2)
    expect(state.tasks[0]!.history).toHaveLength(2)
    expect(store.scoreboard().find(r => r.specialist === "scout")!.invalid).toBe(2)
    expect(store.dispatches("owner")).toBe(2)
  })

  test("retries a failed worker session once, and not at all when retries are off", async () => {
    const reply = (session: { prompts: Sent[] }): WorkerReply | string => ({ state: "failed", reason: "worker session failed", tokens })
    let calls = 0
    const flaky = new FakePort(session => ++calls === 1 ? reply(session) : report({ summary: "second worker" }))
    const first = harness(flaky, new TeamStore(await tempDir(), "p"))
    const recovered = await run(first.runner, first.plan([{ id: "a", specialist: "scout", task: "x" }]))
    expect(recovered.tasks[0]!.status).toBe("done")
    expect(recovered.tasks[0]!.retried).toBe(1)
    expect(recovered.tasks[0]!.history.map(h => h.error)).toEqual(["worker session failed", undefined])
    expect(flaky.sessions.size).toBe(2)

    const dead = new FakePort(reply)
    const second = harness(dead, new TeamStore(await tempDir(), "p"), { retries: 0 })
    const failed = await run(second.runner, second.plan([{ id: "a", specialist: "scout", task: "x" }]))
    expect(failed.tasks[0]!.status).toBe("failed")
    expect(dead.sessions.size).toBe(1)
  })

  test("sums the numbers of a range fan-out and returns totals instead of reports", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort((_session, prompt) => {
      const item = /Item assigned to you: (\d+)-(\d+)/.exec(prompt.text)
      if (!item) return report({ summary: "combined", answer: prompt.text.includes("\"totals\":{\"units\":250") ? "saw totals" : "no totals" })
      const count = Number(item[2]) - Number(item[1]) + 1
      return report({ summary: "x".repeat(500), answer: "y".repeat(900),
        data: { units: count, T4: { rejects: "2", units: count }, note: "dropped" } })
    })
    const { runner, plan } = harness(port, store, { maxWorkersPerRun: 30 })
    const state = await run(runner, plan([
      { id: "count", specialist: "analyst", task: "Count units", range: { from: 0, to: 249, size: 10 }, reduce: "sum" },
      { id: "name", specialist: "second", task: "Name the worst tool", depends_on: ["count"] },
    ]))
    expect(state.tasks).toHaveLength(26)
    expect(state.tasks[0]!.item).toBe("0-9")
    expect(state.tasks[24]!.item).toBe("240-249")
    expect(state.fans).toEqual({ count: { reduce: "sum" } })
    expect([...port.sessions.values()][0]!.prompts[0]!.text).toContain("the host adds the slices together")
    expect(state.tasks.at(-1)!.report?.answer).toBe("saw totals")
    const text = renderDigest(state)
    const digest = JSON.parse(text)
    expect(digest.fan_out).toEqual([{ id: "count", specialist: "analyst", reduce: "sum", slices: 25, done: 25,
      totals: { units: 250, T4: { rejects: 50, units: 250 } } }])
    expect(digest.tasks.map((t: { id: string }) => t.id)).toEqual(["name"])
    // The owner's result does not grow with the fan-out width.
    expect(text.length).toBeLessThan(900)
    expect(text).not.toContain("yyyy")
  })

  test("asks again for missing data, and retry re-dispatches only what did not finish", async () => {
    const store = new TeamStore(await tempDir(), "p")
    let broken = true
    const port = new FakePort((session, prompt) => {
      const item = /Item assigned to you: (\S+)/.exec(session.prompts[0]!.text)?.[1]
      if (item === "3-4" && broken) return report({ summary: "no numbers" })
      if (item === "5-5" && session.prompts.length === 1) return report({ summary: "forgot data" })
      return report({ summary: "counted " + item, data: { units: prompt.text.includes("could not be accepted") ? 1 : 2 } })
    })
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "count", specialist: "analyst", task: "Count units", range: { from: 1, to: 5, size: 2 }, reduce: "sum" }]))
    expect(state.tasks.map(t => t.status)).toEqual(["done", "invalid", "done"])
    expect(state.tasks[2]!.report?.data).toEqual({ units: 1 })
    const partial = JSON.parse(renderDigest(state))
    expect(partial.fan_out[0]).toMatchObject({ slices: 3, done: 2, totals: { units: 3 } })
    expect(partial.fan_out[0].keys_missing_from_some_slices).toBeUndefined()
    expect(partial.fan_out[0].not_done).toEqual([{ id: "count-2", item: "3-4", status: "invalid",
      error: "This task needs \"data\": a JSON object of numbers with the keys the task names." }])
    expect(partial.next).toContain("action retry")

    broken = false
    const sessions = port.sessions.size
    expect(reopen(state)).toBe(1)
    const finished = await run(runner, state)
    expect(finished.status).toBe("done")
    expect(port.sessions.size).toBe(sessions + 1)
    const digest = JSON.parse(renderDigest(finished))
    expect(digest.fan_out[0]).toMatchObject({ slices: 3, done: 3, totals: { units: 5 } })
    expect(digest.next).toContain("cover every slice")
    expect(reopen(finished)).toBe(0)
  })

  test("checks only a sample of a fan-out and rejects malformed fan-outs", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const { plan } = harness(new FakePort(() => ""), store, { maxWorkersPerRun: 64 })
    const state = plan([{ id: "count", specialist: "analyst", task: "Count", range: { from: 1, to: 120, size: 10 }, reduce: "sum",
      check: { specialist: "verifier", sample: 3 } }])
    expect(state.tasks).toHaveLength(12)
    expect(state.tasks.filter(t => t.check)).toHaveLength(3)
    expect(plan([{ id: "count", specialist: "analyst", task: "Count", items: ["a", "b"], check: { specialist: "verifier", sample: 5 } }])
      .tasks.filter(t => t.check)).toHaveLength(2)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", reduce: "sum" }])).toThrow(/reduce needs/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", items: ["1"], range: { from: 1, to: 2, size: 1 } }])).toThrow(/both items and range/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", range: { from: 5, to: 2, size: 1 } }])).toThrow(/ends before/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", range: { from: 0, to: 999, size: 10 } }])).toThrow(/size of at least 16/)
    expect(() => plan([{ id: "a", specialist: "scout", task: "x", check: { specialist: "verifier", sample: 2 } }])).toThrow(/sample needs/)
  })

  test("re-dispatches with checker failures until the check passes", async () => {
    const store = new TeamStore(await tempDir(), "p")
    let checks = 0
    const port = new FakePort((session, prompt) => {
      if (session.agent === "alg-verifier") {
        checks++
        return checks === 1
          ? report({ summary: "wrong", verdict: { result: "fail", failures: ["L3 total ignores reworked units"] } })
          : report({ summary: "right", verdict: { result: "pass", failures: [] } })
      }
      return report({ summary: prompt.text.includes("reworked units") ? "corrected" : "first try", answer: "x" })
    })
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x", check: { specialist: "verifier", max_attempts: 3 } }]))
    const task = state.tasks[0]!
    expect(task.status).toBe("done")
    expect(task.attempt).toBe(2)
    expect(task.report!.summary).toBe("corrected")
    expect(task.history.map(h => h.verdict)).toEqual(["fail", "pass"])
    expect([...port.sessions.values()].filter(s => s.agent === "alg-analyst")).toHaveLength(2)
    const row = store.scoreboard().find(r => r.specialist === "analyst")!
    expect([row.check_fail, row.check_pass]).toEqual([1, 1])
  })

  test("stops at the last attempt when the checker keeps failing", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(session => session.agent === "alg-verifier"
      ? report({ summary: "no", verdict: { result: "fail", failures: ["unsupported"] } })
      : report({ summary: "try" }))
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x", check: { specialist: "verifier", max_attempts: 2 } }]))
    expect(state.tasks[0]!.status).toBe("failed")
    expect(state.tasks[0]!.attempt).toBe(2)
  })

  test("treats a crashed checker session as an inconclusive check", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(session => session.agent === "alg-verifier"
      ? { state: "failed", reason: "worker session failed", tokens }
      : report({ summary: "fine" }))
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x", check: { specialist: "verifier" } }]))
    expect(state.tasks[0]!.status).toBe("done")
    expect(state.tasks[0]!.checkerReport!.verdict!.result).toBe("inconclusive")
  })

  test("skips work once the session dispatch budget is spent", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const { runner, plan } = harness(new FakePort(() => report({ summary: "ok" })), store, { maxDispatchesPerSession: 2 })
    const state = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x", items: ["1", "2", "3"] }]))
    expect(state.tasks.map(t => t.status).sort()).toEqual(["done", "done", "skipped"])
  })

  test("respects concurrency", async () => {
    const store = new TeamStore(await tempDir(), "p")
    let active = 0
    let peak = 0
    const port = new FakePort(() => report({ summary: "ok" }))
    const reply = port.reply.bind(port)
    port.reply = async input => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 15))
      try { return await reply(input) } finally { active-- }
    }
    const { runner, plan } = harness(port, store, { concurrency: 2 })
    const state = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x", items: ["1", "2", "3", "4", "5"] }]))
    expect(state.status).toBe("done")
    expect(peak).toBe(2)
  })

  test("reports disagreement between specialists asked the same question", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(session => report({ summary: "s", answer: session.agent === "alg-analyst" ? "Lot 7." : "lot 9" }))
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([
      { id: "one", specialist: "analyst", task: "Which lot failed?" },
      { id: "two", specialist: "second", task: "Which  lot failed?" },
    ]))
    const groups = agreement(state)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.agree).toBeFalse()
    expect(JSON.parse(renderDigest(state)).next).toContain("disagree")
  })

  test("returns at the deadline and resumes the same stages later", async () => {
    const store = new TeamStore(await tempDir(), "p")
    let ready = false
    const port = new FakePort(() => "pending")
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "a", specialist: "scout", task: "x" }]), 30)
    expect(state.status).toBe("running")
    expect(state.tasks[0]!.status).toBe("working")
    // The worker finishes while nobody is waiting; a later execution reattaches to the same session.
    const stage = state.tasks[0]!.stage!
    port.replies.set(stage.promptId, { state: "done", text: report({ summary: "late" }), tokens })
    ready = true
    const reloaded = store.readRun(state.runId)!
    const finished = await run(runner, reloaded)
    expect(ready && finished.status).toBe("done")
    expect(finished.tasks[0]!.report!.summary).toBe("late")
    expect(port.sessions.size).toBe(1)
  })

  test.each(["open", "send"] as const)("cancel during %s never resurrects a worker or launches a sibling", async point => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(() => report({ summary: "late" }))
    const { runner, plan } = harness(port, store)
    const state = plan(["a", "b"].map(id => ({ id, specialist: "scout", task: "x" })))
    const open = port.open.bind(port)
    const send = port.send.bind(port)
    if (point === "open") port.open = async input => { await open(input); await runner.cancel(state) }
    else port.send = async input => { await send(input); await runner.cancel(state) }
    await run(runner, state)
    expect(port.sessions.size).toBe(1)
    expect(port.order.length).toBe(point === "open" ? 0 : 1)
    expect(port.stopped).toEqual([...port.sessions.keys()])
    const saved = store.readRun(state.runId)!
    expect(saved.status).toBe("cancelled")
    expect(saved.tasks.map(t => t.status)).toEqual(["skipped", "skipped"])
    expect(saved.tasks.some(t => t.stage)).toBeFalse()
  })

  test("the absolute team limit closes pending work on resume without launching more children", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(() => "pending")
    const { runner, plan } = harness(port, store, { concurrency: 1 })
    const state = await run(runner, plan(["a", "b"].map(id => ({ id, specialist: "scout", task: "x" }))), 50)
    expect(port.order.length).toBe(1)
    state.created = Date.now() - 4 * 3_600_000 - 1
    await run(runner, state)
    expect(port.stopped).toEqual([...port.sessions.keys()])
    expect(port.order.length).toBe(1)
    const saved = store.readRun(state.runId)!
    expect(saved.expired).toBeTrue()
    expect(saved.status).toBe("cancelled")
    expect(reopen(saved)).toBe(0)
    expect(JSON.parse(renderDigest(saved)).next).toContain("time limit")
    const neverOpened = plan([{ id: "c", specialist: "scout", task: "x" }], undefined, "team-" + "b".repeat(16))
    neverOpened.created = state.created
    await run(runner, neverOpened)
    expect(port.sessions.size).toBe(1)
    expect(neverOpened.status).toBe("cancelled")
  })

  test("cancel interrupts active workers and skips the rest", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(() => "pending")
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([
      { id: "a", specialist: "scout", task: "x" },
      { id: "b", specialist: "analyst", task: "y", depends_on: ["a"] },
    ]), 20)
    await runner.cancel(state)
    expect(state.status).toBe("cancelled")
    expect(state.tasks.map(t => t.status)).toEqual(["skipped", "skipped"])
    expect(port.stopped).toHaveLength(1)
  })
})

describe("learning", () => {
  test("corroborated lessons are promoted into the playbook that later prompts carry", async () => {
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort(() => report({ summary: "ok", lessons: [{ kind: "gotcha", text: "Rework rows repeat the lot ID; dedupe them." },
      { kind: "skill_gap", text: "A spreadsheet reader would help." }] }))
    const { runner, plan } = harness(port, store, { learning: { promotion: "corroborated", minCorroboration: 2 } })
    await run(runner, plan([{ id: "a", specialist: "analyst", task: "x" }], undefined, "team-" + "1".repeat(16)))
    expect(store.playbook("analyst").entries).toHaveLength(0)
    await run(runner, plan([{ id: "a", specialist: "analyst", task: "x" }], undefined, "team-" + "2".repeat(16)))
    const book = store.playbook("analyst")
    expect(book.entries.map(e => e.text)).toEqual(["Rework rows repeat the lot ID; dedupe them."])
    expect(book.revision).not.toBe("none")
    // Skill gaps stay in the inbox for the user.
    expect(store.lessons().find(l => l.kind === "skill_gap")!.status).toBe("inbox")
    const third = await run(runner, plan([{ id: "a", specialist: "analyst", task: "x" }], undefined, "team-" + "3".repeat(16)))
    const prompt = [...port.sessions.values()].at(-1)!.prompts[0]!.text
    expect(prompt).toContain("Field notes from earlier runs")
    expect(prompt).toContain("dedupe them")
    expect(third.tasks[0]!.playbook).toBe(book.revision)
  })

  test("same-run duplicates do not corroborate, and wrong feedback blocks promotion", async () => {
    const store = new TeamStore(await tempDir(), "p")
    await store.harvest({ run: "r1", task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: "Use lot IDs." }] })
    await store.harvest({ run: "r1", task: "b", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: "use lot ids" }] })
    expect(store.lessons()[0]!.count).toBe(1)
    await store.rateLessons("r1", "a", "wrong")
    expect(store.lessons()[0]!.wrong).toBe(1)
    const id = store.lessons()[0]!.id
    expect(await store.promote([id], "owner")).toEqual([id])
    expect(await store.retire([id])).toEqual([id])
    expect(store.playbook("analyst").entries).toHaveLength(0)
  })
})

describe("verified notes", () => {
  const NOTE = "Keep the last result for each unit in physical row order."
  const seed = async (store: TeamStore, text = NOTE) => {
    for (const run of ["r1", "r2"]) await store.harvest({ run, task: "a", specialist: "analyst", model: "openai/terra",
      lessons: [{ kind: "method", text: run === "r1" ? text : "Keep each unit's last result in physical row order." }], merge: { taskText: "Analyse lots" } })
  }
  const verified = { learning: { promotion: "verified" as const, minCorroboration: 2, trialTasks: 2 } }
  const fan = (size = 8) => [{ id: "lots", specialist: "analyst", task: "Analyse each lot", range: { from: 1, to: size, size: 1 }, reduce: "sum" }]
  const counted = (prompt: string) => report({ summary: "counted", data: { units: 1 } })

  test("rewordings merge, restatements of the task are dropped, and notes citing numbers are never tried", async () => {
    const store = new TeamStore(await tempDir(), "p")
    await seed(store)
    expect(store.lessons()).toHaveLength(1)
    expect(store.lessons()[0]).toMatchObject({ text: NOTE, count: 2, variants: 1, status: "inbox" })
    // Different advice that shares most words is kept apart by its negation.
    await store.harvest({ run: "r3", task: "a", specialist: "analyst", model: "m", merge: { taskText: "Analyse lots" },
      lessons: [{ kind: "method", text: "Do not keep the last result for each unit in physical row order." }] })
    expect(store.lessons()).toHaveLength(2)
    // A lesson that only restates the task is not a lesson.
    await store.harvest({ run: "r3", task: "b", specialist: "analyst", model: "m", merge: { taskText: "Count final rejects from the last row of each unit." },
      lessons: [{ kind: "gotcha", text: "Count each unit's final reject from its last row." }] })
    expect(store.lessons()).toHaveLength(2)
    await store.harvest({ run: "r3", task: "c", specialist: "analyst", model: "m", merge: { taskText: "x" },
      lessons: [{ kind: "gotcha", text: "Lots 1000 to 1239 hold 240 records." }] })
    await store.harvest({ run: "r4", task: "c", specialist: "analyst", model: "m", merge: { taskText: "x" },
      lessons: [{ kind: "gotcha", text: "Lots 1000 to 1239 hold 240 records." }] })
    expect(store.lessons().find(l => l.text.startsWith("Lots"))).toMatchObject({ count: 2, specific: true })
    expect((await store.trialFor("analyst", 2))!.text).toBe(NOTE)
    // Within one run, two workers are not enough to try a lesson; three are.
    const one = new TeamStore(await tempDir(), "p")
    const within = (task: string, text: string) => one.harvest({ run: "r1", task, specialist: "counter", model: "m", merge: { taskText: "x" },
      lessons: [{ kind: "method", text }] })
    await within("s1", "Cross-check the tool totals against the batch subtotals.")
    await within("s2", "Cross-check tool totals against batch subtotals.")
    expect(await one.trialFor("counter", 2)).toBeUndefined()
    await within("s3", "Cross-check the tool totals against batch subtotals.")
    expect(await one.trialFor("counter", 2)).toMatchObject({ count: 1, variants: 2, status: "trial" })
    expect(reportInstructions("worker")).toContain("one rule in one sentence")
    // Common words do not count toward a match.
    expect([...lessonWords("Keep the tally per lot before merging.")]).toEqual(["keep", "tally", "lot", "merg"])
    // Without merge (other policies) rewordings stay separate, as before.
    const plain = new TeamStore(await tempDir(), "p")
    for (const [run, text] of [["r1", NOTE], ["r2", "Keep each unit's last result in physical row order."]]) {
      await plain.harvest({ run: run!, task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: text! }] })
    }
    expect(plain.lessons()).toHaveLength(2)
  })

  test("workers confirm by ID, after their own report, lessons other workers wrote, and that can qualify one for trial", async () => {
    const OTHER = "Keep a per-lot tally before merging by tool."
    const store = new TeamStore(await tempDir(), "p")
    await store.harvest({ run: "r0", task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: OTHER }], merge: { taskText: "x" } })
    expect(store.candidates("analyst", "r0", "a")).toEqual([])
    let asked = 0
    const port = new FakePort((_session, prompt) => {
      if (!prompt.text.includes("Other workers of your specialist wrote")) return counted(prompt.text)
      asked++
      // A confirmation without a reason and a reply without JSON count for nothing, and neither fails the task.
      if (asked === 1) return report({ confirms: [{ note: "n1" }] })
      if (asked === 2) return "nothing to add"
      return report({ confirms: [{ note: "n1", because: "Tallying lot by lot caught a duplicate row." }, { note: "n9", because: "a note nobody listed" }] })
    })
    const { runner, plan } = harness(port, store, verified)
    const state = await run(runner, plan(fan(4), undefined, "team-" + "8".repeat(16)))
    expect(state.tasks.map(t => t.status)).toEqual(["done", "done", "done", "done"])
    expect(state.tasks.every(t => t.confirming === undefined)).toBeTrue()
    const sessions = [...port.sessions.values()]
    // The note stays out of the work itself; it is shown only once the worker's report is in.
    expect(sessions.every(s => !s.prompts[0]!.text.includes(OTHER))).toBeTrue()
    expect(sessions.map(s => s.prompts.length)).toEqual([2, 2, 2, 2])
    expect(sessions[0]!.prompts[1]!.text).toContain("n1: " + OTHER)
    const lesson = store.lessons().find(l => l.text === OTHER)!
    expect(lesson).toMatchObject({ count: 2, confirmed: 2, status: "inbox" })
    expect(lesson.sources).toHaveLength(3)
    expect(await store.trialFor("analyst", 2)).toMatchObject({ text: OTHER, status: "trial" })
    // A lesson on trial is not shown for confirmation, and under other policies nobody is asked.
    expect(store.candidates("analyst", "r5", "a")).toEqual([])
    const other = new TeamStore(await tempDir(), "p")
    await other.harvest({ run: "r0", task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: OTHER }] })
    const plainPort = new FakePort((_session, prompt) => counted(prompt.text))
    const plain = harness(plainPort, other, { learning: { promotion: "owner", minCorroboration: 2, trialTasks: 2 } })
    await run(plain.runner, plain.plan(fan(4), undefined, "team-" + "9".repeat(16)))
    expect([...plainPort.sessions.values()].every(s => s.prompts.length === 1)).toBeTrue()
    // At most four workers of a specialist are asked in one run.
    const many = new TeamStore(await tempDir(), "p")
    await many.harvest({ run: "r0", task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: OTHER }], merge: { taskText: "x" } })
    const manyPort = new FakePort((_session, prompt) => prompt.text.includes("Other workers of your specialist wrote") ? "nothing to add" : counted(prompt.text))
    const capped = harness(manyPort, many, verified)
    await run(capped.runner, capped.plan(fan(6), undefined, "team-" + "a".repeat(16)))
    expect([...manyPort.sessions.values()].map(s => s.prompts.length).sort()).toEqual([1, 1, 2, 2, 2, 2])
  })

  test("a note is tried on half of a fan-out, adopted when those slices cost measurably less, and written to a draft skill", async () => {
    const store = new TeamStore(await tempDir(), "p")
    await seed(store)
    // Slices given the note use about 40 percent fewer prompt tokens; each slice differs a little from the next.
    const port = new FakePort((_session, prompt) => ({ state: "done", text: counted(prompt.text),
      tokens: { ...tokens, input: (prompt.text.includes(NOTE) ? 60 : 100) + Number(/Item assigned to you: (\d+)/.exec(prompt.text)?.[1] ?? 0) } }))
    const { runner, plan } = harness(port, store, verified)
    const state = await run(runner, plan(fan(), undefined, "team-" + "4".repeat(16)))
    const prompts = [...port.sessions.values()].map(s => s.prompts[0]!.text)
    expect(prompts.filter(p => p.includes(NOTE)).length).toBe(4)
    expect(prompts.filter(p => !p.includes(NOTE)).length).toBe(4)
    expect(prompts.find(p => p.includes(NOTE))).toContain("your task above takes precedence")
    const lesson = store.lessons().find(l => l.text === NOTE)!
    expect(lesson.status).toBe("promoted")
    // A rank test cannot call two slices against two; four a side, all cheaper with the note, it can.
    expect(lesson.trial).toMatchObject({ result: "adopted", with: { tasks: 4, problems: 0, units: 4, unitless: 0 }, without: { tasks: 4, problems: 0, units: 4 } })
    expect(lesson.trial!.reason).toContain("cost less")
    expect(store.playbook("analyst").entries).toMatchObject([{ lesson: lesson.id, by: "trial" }])
    expect(state.learned).toMatchObject([{ lesson: lesson.id, result: "adopted" }])
    const draft = readFileSync(store.draftPath("analyst"), "utf8")
    expect(draft).toContain("name: alg-analyst-field-notes")
    expect(draft).toContain(NOTE)
    expect(draft).toContain("the plugin does not install it")
    expect(draft).toContain("prompt tokens per unit")
    expect(store.drafts()).toEqual([{ specialist: "analyst", path: store.draftPath("analyst"), notes: 1 }])
    // Every worker of the next run gets the adopted note.
    const next = await run(runner, plan(fan(4), undefined, "team-" + "5".repeat(16)))
    const later = [...port.sessions.values()].slice(8).map(s => s.prompts[0]!.text)
    expect(later.every(p => p.includes(NOTE))).toBeTrue()
    expect(next.tasks.every(t => t.notes?.adopted.includes(lesson.id))).toBeTrue()
    // An adopted note whose tasks then do clearly worse is retired, and its draft goes with it.
    const failing = new FakePort(() => "no report")
    const broken = harness(failing, store, verified)
    await run(broken.runner, broken.plan(fan(4), undefined, "team-" + "6".repeat(16)))
    expect(store.lessons().find(l => l.id === lesson.id)!).toMatchObject({ status: "retired", trial: { result: "retired" } })
    expect(store.lessons().find(l => l.id === lesson.id)!.trial!.reason).toContain("since adoption")
    expect(store.playbook("analyst").entries).toHaveLength(0)
    expect(existsSync(store.draftPath("analyst"))).toBeFalse()
  })

  test("a check sample of two or more covers slices given the note and slices not given it", async () => {
    const { plan } = harness(new FakePort(() => "x"), new TeamStore(await tempDir(), "p"))
    for (const n of "0123456789abcdef") for (const size of [6, 8, 12]) {
      const state = plan([{ id: "lots", specialist: "analyst", task: "t", range: { from: 1, to: size, size: 1 }, reduce: "sum",
        check: { specialist: "verifier", sample: 2 } }], undefined, "team-" + n.repeat(16))
      const checked = state.tasks.filter(t => t.check).map(t => Number(t.id.split("-")[1]))
      expect(checked).toHaveLength(2)
      expect(new Set(checked.map(i => i % 2)).size).toBe(2)
    }
  })

  test("a trial adopts only a significant benefit, retires significant harm, and retires a note with no measurable effect", async () => {
    const { decideTrial, hypergeometricTail } = await import("../src/team/store.ts")
    // Slices of one run differ by about 30 percent in prompt tokens per unit: deterministic draws around a mean.
    const spread = [0.62, 1.31, 0.88, 1.12, 0.71, 1.27, 0.95, 1.05, 0.79, 1.21, 0.9, 1.19]
    const arm = (n: number, perUnit: number, problems = 0) => ({ tasks: n, problems, tokens: 0, units: 33 * n, unitless: 0,
      samples: Array.from({ length: n }, (_, i) => [Math.round(perUnit * spread[i % spread.length]! * 33), 33] as [number, number]) })
    const trial = (w: ReturnType<typeof arm>, wo: ReturnType<typeof arm>) => ({ started: 0, with: w, without: wo })
    // The live case: 9 percent dearer per unit over 7 and 6 slices is within the spread, so the trial goes on.
    expect(decideTrial(trial(arm(7, 528), arm(6, 485)), 6, 24)).toBeUndefined()
    // At the cap with no measurable difference it is retired, not adopted.
    expect(decideTrial(trial(arm(24, 520), arm(24, 500)), 6, 24)).toMatchObject({ result: "retired" })
    expect(decideTrial(trial(arm(24, 520), arm(24, 500)), 6, 24)!.reason).toContain("no measurable effect")
    // Clearly dearer is retired; clearly cheaper with no more problems is adopted.
    expect(decideTrial(trial(arm(12, 700), arm(12, 450)), 6, 24)).toMatchObject({ result: "retired" })
    expect(decideTrial(trial(arm(12, 330), arm(12, 500)), 6, 24)).toMatchObject({ result: "adopted" })
    expect(decideTrial(trial(arm(12, 330, 3), arm(12, 500)), 6, 24)).toMatchObject({ result: "retired" })
    // Fewer problems is a benefit only when the difference is significant.
    expect(hypergeometricTail(4, 12, 4, 24)).toBeCloseTo(495 / 10626, 6)
    expect(decideTrial(trial(arm(12, 500), arm(12, 500, 4)), 6, 24)).toMatchObject({ result: "adopted" })
    expect(decideTrial(trial(arm(12, 500), arm(12, 500, 2)), 6, 24)).toBeUndefined()
    // Most slices alike and a few far heavier: a shift in the typical slice still shows.
    const bulk = (n: number, perUnit: number, heavy: number[]) => ({ tasks: n, problems: 0, tokens: 0, units: 33 * n, unitless: 0,
      samples: Array.from({ length: n }, (_, i) => [Math.round(perUnit * (heavy.includes(i) ? 1.6 : 1 + (i % 3) * 0.01) * 33), 33] as [number, number]) })
    expect(decideTrial(trial(bulk(8, 410, [2]), bulk(8, 375, [5])), 6, 24)).toMatchObject({ result: "retired" })
    // A probe or remainder slice is left out of the per-unit test.
    const probe = arm(6, 500)
    probe.samples.push([5_000, 5])
    probe.tasks++
    expect(decideTrial(trial(probe, arm(6, 500)), 6, 24)).toBeUndefined()
  })

  test("trial cost compares range slices per unit, so a small probe slice on one side does not tilt it", async () => {
    const { trialCost } = await import("../src/team/store.ts")
    // Five slices of 33 units and a probe of 10 without the note; six slices of 33 with it, at the same cost per unit.
    const without = { tasks: 6, problems: 0, tokens: 5 * 10_725 + 3_250, units: 175, unitless: 0 }
    const withNote = { tasks: 6, problems: 0, tokens: 6 * 10_725, units: 198, unitless: 0 }
    expect(withNote.tokens / 6 / (without.tokens / 6)).toBeGreaterThan(1.1)
    expect(trialCost(withNote, without)).toEqual({ per: "unit", a: 325, b: (5 * 10_725 + 3_250) / 175 })
    expect(trialCost({ ...withNote, unitless: 1 }, without).per).toBe("task")
  })

  test("a note whose slices have problems is retired without reaching any other prompt", async () => {
    const store = new TeamStore(await tempDir(), "p")
    await seed(store)
    // Workers given the note return reports the plugin cannot use; the others report normally.
    const port = new FakePort((_session, prompt) => prompt.text.includes(NOTE) ? "no report" : counted(prompt.text))
    const { runner, plan } = harness(port, store, verified)
    const state = await run(runner, plan(fan(), undefined, "team-" + "7".repeat(16)))
    const lesson = store.lessons().find(l => l.text === NOTE)!
    expect(lesson).toMatchObject({ status: "retired", trial: { result: "retired" } })
    expect(lesson.trial!.reason).toContain("had problems")
    expect(state.learned).toMatchObject([{ lesson: lesson.id, result: "retired" }])
    expect(store.playbook("analyst").entries).toHaveLength(0)
    expect(store.drafts()).toEqual([])
    // A retired note is not tried again, even when proposed again.
    await store.harvest({ run: "r9", task: "a", specialist: "analyst", model: "m", lessons: [{ kind: "method", text: NOTE }], merge: { taskText: "x" } })
    expect(await store.trialFor("analyst", 2)).toBeUndefined()
  })

  test("slices whose worker sessions failed before reporting do not count toward a trial", async () => {
    const store = new TeamStore(await tempDir(), "p")
    await seed(store)
    // A provider limit fails every session, with and without the note: the trial learns nothing and the note stays on trial.
    const limit: WorkerReply = { state: "failed", reason: "worker session failed: usage limit reached", tokens }
    const outage = harness(new FakePort(() => limit), store, verified)
    const failed = await run(outage.runner, outage.plan(fan(), undefined, "team-" + "5".repeat(16)))
    expect(failed.tasks.every(t => t.status === "failed")).toBeTrue()
    const trial = () => store.lessons().find(l => l.text === NOTE)!
    expect(trial()).toMatchObject({ status: "trial", trial: { with: { tasks: 0, problems: 0 }, without: { tasks: 0, problems: 0 } } })
    // A report the plugin cannot use is still a problem of the work.
    const port = new FakePort((_session, prompt) => prompt.text.includes(NOTE) ? "no report" : counted(prompt.text))
    const usable = harness(port, store, verified)
    await run(usable.runner, usable.plan(fan(), undefined, "team-" + "6".repeat(16)))
    expect(trial()).toMatchObject({ status: "retired", trial: { result: "retired" } })
    expect(trial().trial!.with.problems).toBeGreaterThan(0)
  })
})

describe("worker context", () => {
  test("a slice whose worker ran out of context is reported, with advice to cut it smaller", async () => {
    const overflowing = (text: string): WorkerReply => ({ state: "done", text, tokens, overflowed: true })
    // Reduced: the totals still show, but the owner is told one slice did not fit and that a retry will not help.
    const store = new TeamStore(await tempDir(), "p")
    const port = new FakePort((_session, prompt) => {
      const item = /Item assigned to you: (\d+)-(\d+)/.exec(prompt.text)!
      const text = report({ summary: "counted", data: { units: Number(item[2]) - Number(item[1]) + 1 } })
      return item[1] === "0" ? overflowing(text) : text
    })
    const { runner, plan } = harness(port, store)
    const state = await run(runner, plan([{ id: "count", specialist: "analyst", task: "Count units", range: { from: 0, to: 29, size: 10 }, reduce: "sum" }]))
    expect(state.tasks.map(task => task.overflowed)).toEqual([1, undefined, undefined])
    const digest = JSON.parse(renderDigest(state))
    expect(digest.fan_out[0]).toMatchObject({ slices: 3, done: 3, totals: { units: 30 }, out_of_context: 1 })
    expect(digest.next).toContain("1 slice was too large for one worker")
    expect(digest.next).toContain("smaller size")
    expect(digest.next).not.toContain("reduce")

    // Not reduced: each affected slice is marked, and the summed form is suggested as well.
    const plain = new FakePort(() => overflowing(report({ summary: "partial", answer: "could not finish" })))
    const second = harness(plain, new TeamStore(await tempDir(), "p"))
    const loose = await run(second.runner, second.plan([{ id: "count", specialist: "analyst", task: "Count units", range: { from: 0, to: 19, size: 10 } }]))
    const other = JSON.parse(renderDigest(loose))
    expect(other.tasks.map((task: { out_of_context?: boolean }) => task.out_of_context)).toEqual([true, true])
    expect(other.next).toContain("2 slices were too large for one worker")
    expect(other.next).toContain("reduce \"sum\"")
    // A checker that runs out of context says nothing about the slice.
    const checked = new FakePort(session => session.agent === "alg-verifier"
      ? overflowing(report({ summary: "ok", verdict: { result: "pass", failures: [] } })) : report({ summary: "fine" }))
    const third = harness(checked, new TeamStore(await tempDir(), "p"))
    const ok = await run(third.runner, third.plan([{ id: "a", specialist: "analyst", task: "x", check: { specialist: "verifier" } }]))
    expect(ok.tasks[0]!.overflowed).toBeUndefined()
  })
})
