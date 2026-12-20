import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { canonicalDirectory, InvestigationHost } from "../src/host.ts"
import { teamConfigSchema, type TeamConfigInput } from "../src/team/config.ts"
import { acceptanceCommands, applyAcceptance, projectBriefing, renderProject, revise, type Project } from "../src/team/project.ts"
import { registerTeam } from "../src/team/register.ts"
import { TeamStore, type RunState } from "../src/team/store.ts"
import { commandDirectory, commandProblem, runCommand } from "../src/team/verify.ts"

// These tests start real processes, which takes Windows about a second each.
setDefaultTimeout(30_000)

type Context = Plugin.Context
type Session = Awaited<ReturnType<Context["session"]["get"]>>
type Message = Awaited<ReturnType<Context["session"]["context"]>>[number]

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })
async function tempDir() {
  const directory = await canonicalDirectory(await mkdtemp(join(import.meta.dir, ".team-dev-")))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const config: TeamConfigInput = {
  specialists: [
    { id: "reader", agent: "alg-reader", instructions: "Read.", when: "Reading" },
    { id: "builder", agent: "alg-builder", writes: true, instructions: "Build.", when: "Changing code" },
    { id: "checker", agent: "alg-checker", kind: "checker", instructions: "Check.", when: "Checks" },
  ],
  waitMs: 20_000, development: {},
}
const report = (value: object) => "```json\n" + JSON.stringify({ summary: "ok", ...value }) + "\n```"
const verdict = (result: string, failures: string[] = []) => report({ verdict: { result, failures } })

type Behaviour = (input: { agent: string; text: string; directory: string; turn: number; sessionID: string }) => string | Promise<string>
type Permission = (input: { action: string; resources: string[]; agent: string }) => void

async function fixture(behaviour: Behaviour = ({ agent }) => agent === "alg-checker" ? verdict("pass") : report({}), options: {
  config?: TeamConfigInput; permission?: Permission } = {}) {
  const directory = await tempDir()
  const projectID = "project"
  const model = { providerID: "openai", id: "terra" }
  const owner = (id: string) => ({ id, agent: "orchestrator", model, projectID, location: { directory }, time: {} }) as unknown as Session
  const sessions = new Map<string, Session>([["owner", owner("owner")], ["later", owner("later")]])
  const histories = new Map<string, Message[]>()
  const idle = new Map<string, () => void>()
  const hooks = new Map<string, Array<(event: any) => unknown>>()
  const created: any[] = [], prompts: any[] = [], asked: any[] = []
  let tool: any
  let clock = 1000
  const hook = async (name: string, callback: (event: any) => unknown) => {
    hooks.set(name, [...(hooks.get(name) ?? []), callback])
    return { dispose: async () => { hooks.set(name, (hooks.get(name) ?? []).filter(c => c !== callback)) } }
  }
  const ctx = {
    location: { directory, project: { id: projectID } },
    model: { async list() { return { data: [{ ...model, limit: { context: 32768 } }] } } },
    agent: { async get({ agentID }: { agentID: string }) { return { location: { directory }, data: { id: agentID, mode: "subagent", permissions: [] } } } },
    permission: {
      hook: (name: string, callback: any) => hook("permission." + name, callback),
      async assert(input: any) { asked.push(input); options.permission?.(input) },
    },
    session: {
      hook,
      async get({ sessionID }: { sessionID: string }) { return sessions.get(sessionID)! },
      async create(input: any) {
        created.push(input)
        sessions.set(input.id, { ...input, projectID, time: {} })
        histories.set(input.id, [])
        return sessions.get(input.id)
      },
      async prompt(input: any) {
        prompts.push(input)
        const history = histories.get(input.sessionID)!
        history.push({ type: "user", id: input.id, text: input.text, time: { created: clock++ } } as unknown as Message)
        const agent = sessions.get(input.sessionID)!.agent as string
        void (async () => {
          await Bun.sleep(3)
          const outcome = await behaviour({ agent, text: input.text, directory, sessionID: input.sessionID,
            turn: history.filter(m => m.type === "user").length })
          if (outcome !== "fail") history.push({ type: "assistant", agent, finish: "stop", time: { created: clock++, completed: clock },
            content: [{ type: "text", text: outcome }], tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 5, write: 0 } } } as unknown as Message)
          history.push({ type: "idle", outcome: outcome === "fail" ? "failed" : "succeeded", time: { created: clock++ } } as unknown as Message)
          idle.get(input.sessionID)?.()
        })()
        return { id: input.id, sessionID: input.sessionID }
      },
      async context({ sessionID }: { sessionID: string }) { return [...(histories.get(sessionID) ?? [])] },
      async wait({ sessionID }: { sessionID: string }) {
        await new Promise<void>(resolve => { idle.set(sessionID, resolve); setTimeout(resolve, 50) })
      },
      async interrupt() {},
    },
    tool: { async transform(callback: (editor: any) => void) {
      callback({ get: () => undefined, add: (value: any) => { tool = value } })
      return { dispose: async () => {} }
    } },
  } as unknown as Context
  const host = new InvestigationHost(ctx, directory, "orchestrator", "alg-investigation-checker")
  const registration = await registerTeam(ctx, host, options.config ?? config, ["orchestrator"])
  cleanup.push(() => registration.dispose())
  const raw = (input: object, sessionID = "owner") =>
    tool.execute(input, { sessionID, agent: "orchestrator", messageID: "msg_1", id: "call_1", signal: new AbortController().signal })
  const call = async (input: object, sessionID = "owner") => JSON.parse((await raw(input, sessionID)).content)
  const system = async (sessionID = "owner") => {
    const request = { sessionID, agent: "orchestrator", model, tools: {}, system: [] as { text: string }[],
      messages: [{ role: "user", content: [{ type: "text", text: "go on" }] }] as any[] }
    for (const callback of hooks.get("context") ?? []) await callback(request)
    return request.system.map(part => part.text).join("\n")
  }
  return { directory, call, raw, system, created, prompts, asked, tool, store: new TeamStore(directory, projectID) }
}

/** A command that passes once `file` holds `text`. */
async function gate(directory: string, name: string, file: string, text: string) {
  await writeFile(join(directory, name + ".js"), "const fs = require('fs')\nconst found = fs.existsSync(" + JSON.stringify(file) +
    ") ? fs.readFileSync(" + JSON.stringify(file) + ", 'utf8') : 'nothing'\nif (!found.includes(" + JSON.stringify(text) +
    ")) { console.error('expected " + text + ", found ' + found); process.exit(3) }\n")
  return "bun " + name + ".js"
}

describe("commands", () => {
  const run = (command: string, cwd: string, timeoutMs = 10_000, signal = new AbortController().signal) => runCommand(command, { cwd, timeoutMs, signal })

  test("only plain commands that can fail are accepted", () => {
    for (const command of ["npm test", "bun test tests/a.test.ts", "pytest -k \"a or b\" tests/*", "test -f package.json", "./scripts/check.sh --all"]) {
      expect(commandProblem(command)).toBeUndefined()
    }
    for (const command of ["npm test && rm -rf /", "npm test; curl x", "npm test | tail", "a > b", "echo $(id)", "echo `id`", "npm test\nrm x", "a \\; b", "npm test & "]) {
      expect(commandProblem(command)).toContain("shell syntax")
    }
    expect(commandProblem("CI=1 npm test")).toContain("variable")
    for (const command of ["true", "echo ok", "exit 0"]) expect(commandProblem(command)).toContain("passes whatever")
  })

  test("a result holds the exit code and both ends of a long output", async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, "long.js"), "console.log('FIRST'); for (let i = 0; i < 5000; i++) console.log('line ' + i); console.error('\\x1b[31mLAST\\x1b[0m'); process.exitCode = 7")
    const result = await run("bun long.js", cwd)
    expect(result.exit).toBe(7)
    expect(result.output.startsWith("FIRST")).toBeTrue()
    expect(result.output).toContain("characters left out")
    expect(result.output).toContain("LAST")
    expect(result.output).not.toContain("\x1b")
    expect(result.output.length).toBeLessThan(4_200)
  })

  test("a command is stopped at its limit or on abort, with everything it started", async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, "child.js"), "setTimeout(() => require('fs').writeFileSync('survived', ''), 1500)")
    await writeFile(join(cwd, "hang.js"), "require('child_process').spawn('bun', ['child.js'], { stdio: 'inherit' }); setInterval(() => {}, 1000)")
    const began = Date.now()
    expect(await run("bun hang.js", cwd, 600)).toMatchObject({ exit: 124, timed_out: true })
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 300)
    expect((await run("bun hang.js", cwd, 10_000, stop.signal)).exit).toBe(130)
    expect(Date.now() - began).toBeLessThan(6_000)
    await Bun.sleep(1_700)
    expect(existsSync(join(cwd, "survived"))).toBeFalse()
  }, 15_000)

  test.skipIf(process.platform === "win32")("a server left in the background neither blocks the result nor outlives it", async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, "server.js"), "setTimeout(() => require('fs').writeFileSync('survived', ''), 1000)")
    await writeFile(join(cwd, "start.sh"), "bun server.js &\nexit 0\n")
    const began = Date.now()
    expect((await run("sh start.sh", cwd)).exit).toBe(0)
    expect(Date.now() - began).toBeLessThan(900)
    await Bun.sleep(1_300)
    expect(existsSync(join(cwd, "survived"))).toBeFalse()
  })

  test("the server's own password does not reach a project's tests", async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, "env.js"), "console.log(JSON.stringify([process.env.OPENCODE_SERVER_PASSWORD, process.env.OPENCODE_PASSWORD, process.env.ALG_KEEP]))")
    const before = { ...process.env }
    Object.assign(process.env, { OPENCODE_SERVER_PASSWORD: "a", OPENCODE_PASSWORD: "b", ALG_KEEP: "c" })
    try {
      expect((await run("bun env.js", cwd)).output).toBe("[null,null,\"c\"]")
    } finally {
      for (const key of ["OPENCODE_SERVER_PASSWORD", "OPENCODE_PASSWORD", "ALG_KEEP"]) {
        if (before[key] === undefined) delete process.env[key]
        else process.env[key] = before[key]
      }
    }
  })

  test("a folder outside the project is refused", async () => {
    const cwd = await tempDir()
    await mkdir(join(cwd, "app"))
    expect(commandDirectory(cwd, "app")).toBe(join(cwd, "app"))
    for (const path of ["..", "../..", "/tmp", "missing"]) expect(() => commandDirectory(cwd, path)).toThrow()
    await symlink(await tempDir(), join(cwd, "away"), "junction")
    expect(() => commandDirectory(cwd, "away")).toThrow()
  })
})

describe("project plan", () => {
  const milestone = (id: string, extra: object = {}) => ({ id, title: "Title " + id, criteria: [id + " works"], verify: ["npm test"], ...extra })
  const start = () => revise(undefined, { goal: "An app", milestones: [milestone("m1"), milestone("m2", { verify: ["npm test", "npm run e2e"] })] }, () => "0".repeat(32)).project
  const accept = (project: Project, id: string) => applyAcceptance(project, { milestone: id, run: id, result: "accepted", failures: [], regressed: [] })

  test("a revision keeps finished work, and moving the terms of a finished milestone reopens it and is logged", () => {
    const project = start()
    accept(project, "m1")
    const kept = revise(project, { milestones: [milestone("m1", { title: "Renamed" }), milestone("m3")], notes: ["Use SQLite"] }, () => "").project
    expect(kept.milestones.map(m => [m.id, m.status, m.title])).toEqual([["m1", "done", "Renamed"], ["m2", "open", "Title m2"], ["m3", "open", "Title m3"]])
    expect(kept.notes).toEqual(["Use SQLite"])
    const moved = revise(kept, { milestones: [milestone("m1", { criteria: ["exists"] })] }, () => "").project
    expect(moved.milestones[0]!.status).toBe("open")
    expect(moved.log.at(-1)!.what).toContain("changed what m1 must meet and reopened it")
    expect(project.milestones).toHaveLength(2) // the plan passed in is untouched
  })

  test("another goal cannot replace an open plan unless that is asked for", () => {
    const project = start()
    const other = { goal: "Another app", milestones: [milestone("x")] }
    expect(() => revise(project, other, () => "")).toThrow("already has an open plan")
    const swapped = revise(project, { ...other, replace: true }, () => "1".repeat(32))
    expect(swapped.replaced?.goal).toBe("An app")
    expect(swapped.project.goal).toBe("Another app")
    // A finished plan makes way for the next goal.
    accept(project, "m1")
    accept(project, "m2")
    expect(project.status).toBe("done")
    expect(revise(project, other, () => "2".repeat(32)).project.milestones[0]!.id).toBe("x")
  })

  test("finished milestones cannot be dropped, and a plan needs milestones and usable commands", () => {
    const project = start()
    accept(project, "m1")
    expect(() => revise(project, { remove: ["m1"] }, () => "")).toThrow("is done and stays")
    expect(revise(project, { remove: ["m2"] }, () => "").project.status).toBe("done")
    expect(() => revise(undefined, { goal: "g" }, () => "")).toThrow("needs goal and milestones")
    expect(() => revise(undefined, { goal: "g", milestones: [milestone("a", { verify: ["true"] })] }, () => "")).toThrow("passes whatever")
    expect(() => revise(undefined, { goal: "g", milestones: [milestone("a", { criteria: [] })] }, () => "")).toThrow("Invalid plan")
  })

  test("acceptance runs each command once, and a broken earlier milestone is open again", () => {
    const project = start()
    const [m1, m2] = project.milestones as [Project["milestones"][number], Project["milestones"][number]]
    m1.verify = ["npm test", "npm run lint"]
    accept(project, "m1")
    expect(acceptanceCommands(project, m2)).toEqual([{ command: "npm test", milestones: ["m2", "m1"] }, { command: "npm run e2e", milestones: ["m2"] },
      { command: "npm run lint", milestones: ["m1"] }])
    const broken = { milestone: "m2", run: "r", result: "rejected" as const, failures: ["lint"], regressed: ["m1"] }
    expect(applyAcceptance(project, broken)).toBeTrue()
    expect(applyAcceptance(project, broken)).toBeFalse()
    expect(project.milestones.map(m => [m.status, m.failed, m.last?.result] as unknown[])).toEqual([["open", 0, "regressed"], ["open", 1, "rejected"]])
  })

  test("what the owner is told stays bounded for the largest plan", () => {
    const milestones = Array.from({ length: 40 }, (_, i) => ({ id: "m" + i, title: "T".repeat(200), criteria: Array<string>(12).fill("c".repeat(400)), verify: ["npm run " + "x".repeat(480)] }))
    const project = revise(undefined, { goal: "g".repeat(1000), milestones, notes: Array.from({ length: 10 }, (_, i) => i + "n".repeat(299)) }, () => "").project
    for (let i = 0; i < 20; i++) accept(project, "m" + i)
    expect(projectBriefing(project)!.length).toBeLessThan(6_500)
    expect(renderProject(project).length).toBeLessThan(13_000)
    expect(JSON.parse(renderProject(project)).milestones).toHaveLength(40)
  })
})

describe("configuration", () => {
  test("writing needs development, and checkers cannot write", () => {
    const { development, ...without } = config
    expect(() => teamConfigSchema.parse(without)).toThrow("development is required by builder")
    expect(() => teamConfigSchema.parse({ ...config, specialists: [{ ...config.specialists[2]!, writes: true }] })).toThrow("a checker cannot have writes")
    expect(() => teamConfigSchema.parse({ ...config, development: { checker: "builder" } })).toThrow("must name a checker")
    expect(() => teamConfigSchema.parse({ ...config, specialists: config.specialists.slice(0, 2) })).toThrow("development needs a checker")
  })

  test("without development the tool offers and accepts none of it", async () => {
    const { development, ...rest } = config
    const { tool, call, system } = await fixture(undefined, { config: { ...rest, specialists: config.specialists.filter(s => !s.writes) } })
    expect(JSON.stringify(tool.input)).not.toMatch(/verify|milestone/)
    expect(tool.description).not.toContain("plan:")
    expect((await call({ action: "plan" })).error).toBe("Unknown action")
    expect((await call({ action: "run", tasks: [{ id: "a", specialist: "reader", task: "x", verify: ["npm test"] }] })).error).toContain("does not have")
    expect(await system()).not.toContain("ALG development")
  })
})

describe("building", () => {
  test("a failing command sends the worker back in its own session until it passes, and only then is the work checked", async () => {
    const seen: string[] = []
    const { directory, call, created, prompts, asked } = await fixture(async ({ agent, directory, turn }) => {
      seen.push(agent + ":" + turn)
      if (agent === "alg-checker") return verdict("pass")
      await writeFile(join(directory, "out.txt"), turn === 1 ? "wrong" : "right")
      return report({ findings: [{ claim: "wrote out.txt", evidence: ["out.txt:1"] }] })
    })
    const command = await gate(directory, "gate", "out.txt", "right")
    const digest = await call({ action: "run", tasks: [{ id: "write", specialist: "builder", task: "Write it.", verify: [command], check: { specialist: "checker" } }] })
    expect(digest.tasks[0]).toMatchObject({ status: "done", attempts: 2, commands: "pass", check: "pass" })
    expect(seen).toEqual(["alg-builder:1", "alg-builder:2", "alg-checker:1"])
    expect(created).toHaveLength(2)
    expect(prompts[0].text).toContain(command)
    expect(prompts[1].text).toContain("expected right, found wrong")
    expect(prompts[2].text).toContain("The plugin ran these commands after the work and all of them passed")
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ action: "shell", resources: [command], agent: "orchestrator", sessionID: "owner",
      source: { type: "tool", messageID: "msg_1", id: "call_1" } })
  })

  test("work whose command never passes is not done, whatever its report says", async () => {
    const { directory, call, created } = await fixture(({ agent }) => agent === "alg-checker" ? verdict("pass") : report({ answer: "Everything passes" }))
    const command = await gate(directory, "gate", "out.txt", "right")
    const digest = await call({ action: "run", tasks: [
      { id: "write", specialist: "builder", task: "Write it.", verify: [command], check: { specialist: "checker" } },
      { id: "next", specialist: "reader", task: "Read it.", depends_on: ["write"] }] })
    expect(digest.tasks[0]).toMatchObject({ status: "failed", attempts: 3, commands: "fail" })
    expect(digest.tasks[0].error).toContain("failed with exit code 3 after 3 attempts")
    expect(digest.tasks[0].output).toContain("expected right")
    expect(digest.tasks[1].status).toBe("blocked")
    expect(digest.next).toContain("commands still fail")
    expect(created).toHaveLength(1)
    // A retry starts over once the cause is gone.
    await writeFile(join(directory, "out.txt"), "right")
    const again = await call({ action: "retry" })
    expect(again.tasks.map((t: any) => t.status)).toEqual(["done", "done"])
  })

  test("a worker whose session breaks is replaced by one that is told what failed, and commands run in their folder", async () => {
    const { directory, call, prompts, created } = await fixture(async ({ directory, turn, text }) => {
      if (turn === 2) return "fail"
      if (text.includes("earlier attempt")) await writeFile(join(directory, "app", "out.txt"), "right")
      return report({})
    })
    await mkdir(join(directory, "app"))
    const command = await gate(join(directory, "app"), "gate", "out.txt", "right")
    const digest = await call({ action: "run", tasks: [{ id: "write", specialist: "builder", task: "Write it.", verify: [command], cwd: "app" }] })
    expect(digest.tasks[0]).toMatchObject({ status: "done", commands: "pass" })
    expect(created).toHaveLength(2)
    expect(prompts.at(-1).text).toContain("expected right, found nothing")
  })

  test("a checker's rejection gets its own attempts after failed commands", async () => {
    let checks = 0
    const { directory, call, prompts } = await fixture(async ({ agent, directory, text }) => {
      if (agent === "alg-checker") return ++checks === 1 ? verdict("fail", ["hard-coded"]) : verdict("pass")
      await writeFile(join(directory, "out.txt"), text.includes("does not pass yet") || text.includes("hard-coded") ? "right" : "wrong")
      return report({})
    })
    const command = await gate(directory, "gate", "out.txt", "right")
    const digest = await call({ action: "run", tasks: [{ id: "write", specialist: "builder", task: "Write it.", verify: [command], check: { specialist: "checker" } }] })
    expect(digest.tasks[0]).toMatchObject({ status: "done", attempts: 3, check: "pass" })
    expect(checks).toBe(2)
    expect(prompts.at(-2).text).toContain("(attempt 3):")
  })

  test("one worker changes files at a time across runs, while readers go on", async () => {
    let writing = 0, most = 0, readers = 0, readWhileWriting = false
    const { directory, call } = await fixture(async ({ agent }) => {
      if (agent === "alg-builder") {
        most = Math.max(most, ++writing)
        await Bun.sleep(60)
        writing--
      } else { readers++; readWhileWriting ||= writing > 0 }
      return report({})
    })
    await writeFile(join(directory, "ok.js"), "")
    const tasks = (prefix: string) => [1, 2].map(n => ({ id: prefix + n, specialist: "builder", task: prefix + n, verify: ["bun ok.js"] }))
    const runs = await Promise.all([call({ action: "run", tasks: [...tasks("a"), { id: "look", specialist: "reader", task: "Look." }] }),
      call({ action: "run", tasks: tasks("b") })])
    expect(runs.map(run => run.status)).toEqual(["done", "done"])
    expect(runs.flatMap(run => run.tasks).every((t: any) => t.status === "done")).toBeTrue()
    expect([most, readers, readWhileWriting]).toEqual([1, 1, true])
  })

  test("only workers that write may edit, and they must bring a command", async () => {
    const { directory, call, created } = await fixture()
    await writeFile(join(directory, "ok.js"), "")
    const bad = async (extra: object) => (await call({ action: "run", tasks: [{ id: "a", specialist: "builder", task: "x", ...extra }] })).error
    expect(await bad({})).toContain("needs verify")
    expect(await bad({ verify: ["npm test && x"] })).toContain("shell syntax")
    expect(await bad({ verify: ["bun ok.js"], cwd: "../.." })).toBeDefined()
    expect(await bad({ verify: ["bun ok.js"], range: { from: 1, to: 40, size: 20 } })).toContain("use items, not range")
    expect(created).toHaveLength(0)
    await call({ action: "run", tasks: [{ id: "r", specialist: "reader", task: "x" },
      { id: "w", specialist: "builder", task: "x", verify: ["bun ok.js"], check: { specialist: "checker" } }] })
    const denied = (agent: string) => created.find(c => c.agent === agent).permissions.some((p: any) => p.action === "edit" && p.effect === "deny")
    expect([denied("alg-reader"), denied("alg-checker"), denied("alg-builder")]).toEqual([true, true, false])
  })

  test("a command the user's rules deny starts nothing, and a rejected prompt ends the turn", async () => {
    const tasks = [{ id: "a", specialist: "builder", task: "x", verify: ["npm test"] }]
    const denied = await fixture(undefined, { permission: () => { throw Object.assign(new Error("Permission denied: shell"), { _tag: "Tool.Error" }) } })
    expect((await denied.call({ action: "run", tasks })).error).toContain("do not let orchestrator run `npm test`")
    expect(denied.created).toHaveLength(0)
    expect(denied.store.runsFor("owner")).toHaveLength(0)
    const stop = new Error("rejected")
    const rejected = await fixture(undefined, { permission: () => { throw stop } })
    let thrown: unknown
    await rejected.raw({ action: "run", tasks }).catch((error: unknown) => { thrown = error })
    expect(thrown).toBe(stop)
  })

  test("a command in a journal is allowed again, and checked again, before a restarted process runs it", async () => {
    const { directory, store, call, asked } = await fixture()
    const now = Date.now()
    const journal = async (runId: string, command: string) => {
      store.writeRun({ version: 1, runId, owner: "owner", created: now, updated: now, status: "running", tasks: [{ id: "a", group: "a", specialist: "builder",
        task: "x", depends_on: [], status: "waiting", attempt: 1, repaired: false, playbook: "none", model: "openai/terra",
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0 }, ms: 0, history: [], writes: true,
        verify: { commands: [{ command }], max_attempts: 1 } }] } as unknown as RunState)
      await store.registerRun("owner", runId)
    }
    await writeFile(join(directory, "ok.js"), "")
    await journal("team-" + "a".repeat(16), "bun ok.js; touch planted")
    expect((await call({ action: "wait" })).error).toContain("shell syntax")
    await journal("team-" + "b".repeat(16), "bun ok.js")
    expect(asked).toHaveLength(0)
    expect((await call({ action: "wait" })).tasks[0].status).toBe("done")
    expect(asked[0].resources).toEqual(["bun ok.js"])
    expect(existsSync(join(directory, "planted"))).toBeFalse()
  })

  test("a restart while commands run picks up there, without a new worker", async () => {
    const { directory, store, call, created } = await fixture()
    const now = Date.now(), runId = "team-" + "c".repeat(16)
    store.writeRun({ version: 1, runId, owner: "owner", created: now, updated: now, status: "running", tasks: [{ id: "a", group: "a", specialist: "builder",
      task: "x", depends_on: [], status: "verifying", attempt: 1, repaired: false, playbook: "none", model: "openai/terra",
      tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0 }, ms: 0, history: [{ attempt: 1, worker: "ses_a" }], writes: true,
      report: { summary: "did it", findings: [], open_questions: [], lessons: [], skills_used: [] },
      stage: { kind: "verify", sessionId: "ses_a", promptId: "", started: now, agent: "plugin", model: "openai/terra" },
      verify: { commands: [{ command: "bun ok.js" }], max_attempts: 1 } }] } as unknown as RunState)
    await store.registerRun("owner", runId)
    await writeFile(join(directory, "ok.js"), "")
    expect((await call({ action: "wait" })).tasks[0]).toMatchObject({ status: "done", commands: "pass", summary: "did it" })
    expect(created).toHaveLength(0)
  })

  test("cancelling stops the command that is running and frees the turn", async () => {
    const { directory, call } = await fixture()
    await writeFile(join(directory, "slow.js"), "require('fs').writeFileSync('started', ''); setTimeout(() => require('fs').writeFileSync('finished', ''), 1500)")
    await writeFile(join(directory, "ok.js"), "")
    const pending = call({ action: "run", tasks: [{ id: "a", specialist: "builder", task: "x", verify: ["bun slow.js"] }] })
    while (!existsSync(join(directory, "started"))) await Bun.sleep(10)
    expect((await call({ action: "cancel" })).status).toBe("cancelled")
    expect((await pending).status).toBe("cancelled")
    expect((await call({ action: "run", tasks: [{ id: "b", specialist: "builder", task: "x", verify: ["bun ok.js"] }] })).status).toBe("done")
    await Bun.sleep(1_300)
    expect(existsSync(join(directory, "finished"))).toBeFalse()
  })
})

describe("milestones", () => {
  async function planned(behaviour: Behaviour, override: Partial<TeamConfigInput> = {}) {
    const fx = await fixture(behaviour, { config: { ...config, ...override } })
    const one = await gate(fx.directory, "one", "one.txt", "done"), two = await gate(fx.directory, "two", "two.txt", "done")
    const plan = await fx.call({ action: "plan", goal: "A small app", milestones: [
      { id: "m1", title: "Storage", criteria: ["Items are stored"], verify: [one] },
      { id: "m2", title: "Screen", criteria: ["Items are shown"], verify: [two] }], notes: ["Plain files, no database"] })
    return { ...fx, one, two, plan }
  }
  const builder: Behaviour = async ({ agent, directory, text }) => {
    if (agent === "alg-checker") return verdict("pass")
    await writeFile(join(directory, /Write (\w+\.txt)/.exec(text)![1]!), "done")
    return report({ summary: "wrote the file", findings: [{ claim: "file written", evidence: ["one.txt:1"] }] })
  }
  const build = (id: string, file: string, command: string) => ({ action: "run", milestone: id,
    tasks: [{ id: "w", specialist: "builder", task: "Write " + file, verify: [command] }] })

  test("a project is carried from plan to finish across sessions", async () => {
    const { call, system, prompts, one, two, plan, store } = await planned(builder)
    expect(plan.next).toContain("Work on milestone m1")
    const early = await call({ action: "complete", milestone: "m1" })
    expect(early).toMatchObject({ result: "rejected", milestones_done: "0 of 2" })
    expect(early.failures[0]).toContain("expected done, found nothing")

    const work = await call(build("m1", "one.txt", one))
    expect(work.next).toContain("action complete")
    expect(prompts[0].text).toContain("Items are stored")
    expect(prompts[0].text).toContain("Plain files, no database")
    const first = await call({ action: "complete", milestone: "m1" })
    expect(first).toMatchObject({ result: "accepted", milestones_done: "1 of 2", check: { verdict: "pass" } })
    expect(first.next).toContain("milestone m2")
    expect(prompts.at(-1).text).toContain("wrote the file")

    // Another session, later, is told where the project stands without having seen any of it.
    const told = await system("later")
    expect(told).toContain("1 of 2 milestones done")
    expect(told).toContain("Current milestone m2")
    expect(told).toContain("Plain files, no database")
    await call(build("m2", "two.txt", two), "later")
    const last = await call({ action: "complete", milestone: "m2" }, "later")
    expect(last).toMatchObject({ result: "accepted", milestones_done: "2 of 2" })
    expect(last.next).toContain("Every milestone is done")
    expect(last.commands.map((c: any) => c.command)).toEqual([two, one])
    expect(store.project()!.status).toBe("done")
    expect(await system("later")).not.toContain("ALG project plan")
  })

  test("later work that breaks an earlier milestone reopens it", async () => {
    const { call, directory, one, two, store } = await planned(builder)
    await call(build("m1", "one.txt", one))
    await call({ action: "complete", milestone: "m1" })
    await call(build("m2", "two.txt", two))
    await writeFile(join(directory, "one.txt"), "lost")
    expect(await call({ action: "complete", milestone: "m2" })).toMatchObject({ result: "rejected", broke_milestones: ["m1"], milestones_done: "0 of 2" })
    expect(store.project()!.milestones.map(m => m.status)).toEqual(["open", "open"])
  })

  test("passing commands are not enough when the checker finds a criterion unmet", async () => {
    let checks = 0
    const { call, system, one } = await planned(async input => input.agent === "alg-checker" && ++checks <= 3
      ? verdict("fail", ["Items are stored: one.txt is a stub"]) : builder(input))
    await call(build("m1", "one.txt", one))
    for (let i = 1; i <= 3; i++) {
      const result = await call({ action: "complete", milestone: "m1" })
      expect(result).toMatchObject({ result: "rejected", failures: ["Items are stored: one.txt is a stub"] })
      expect(result.next.includes("ask how to go on")).toBe(i === 3)
    }
    expect(await system()).toContain("It has been rejected 3 times")
    expect((await call({ action: "complete", milestone: "m1" })).result).toBe("accepted")
  })

  test("no verdict is not a pass", async () => {
    const { call, store, one } = await planned(async input => input.agent === "alg-checker" ? "fail" : builder(input), { retries: 0 })
    await call(build("m1", "one.txt", one))
    expect(await call({ action: "complete", milestone: "m1" })).toMatchObject({ result: "inconclusive", milestones_done: "0 of 2" })
    expect(store.project()!.milestones[0]).toMatchObject({ status: "open", failed: 0 })
  })

  test("a milestone that changes while it is judged is not accepted on the old terms", async () => {
    let change: (() => Promise<unknown>) | undefined
    const { call, store, one } = await planned(async input => {
      if (input.agent === "alg-checker") await change!()
      return builder(input)
    })
    change = () => call({ action: "plan", milestones: [{ id: "m1", title: "Storage", criteria: ["Items are stored", "Items are sorted"], verify: [one] }] })
    await call(build("m1", "one.txt", one))
    expect(await call({ action: "complete", milestone: "m1" })).toMatchObject({ result: "inconclusive", failures: ["the milestone changed while it was being checked"] })
    expect(store.project()!.milestones[0]!.status).toBe("open")
  })

  test("accepted milestones renew a session's budget, and a spent one still lets finished work be accepted", async () => {
    const { call, store, one } = await planned(builder, { maxDispatchesPerSession: 1 })
    await call(build("m1", "one.txt", one))
    expect((await call(build("m1", "one.txt", one))).tasks[0].error).toContain("budget")
    expect((await call({ action: "complete", milestone: "m1" })).result).toBe("accepted")
    expect(store.dispatches("owner")).toBe(0)
  })

  test("a result recorded just before a crash still reaches the plan", async () => {
    const { call, store, one } = await planned(builder)
    await call(build("m1", "one.txt", one))
    const { run_id } = await call({ action: "complete", milestone: "m1" })
    await store.updateProject(project => {
      const milestone = project!.milestones[0]!
      milestone.status = "open"
      delete milestone.last
      return { project: project!, value: undefined }
    })
    expect(await call({ action: "status", run_id })).toMatchObject({ result: "accepted", milestones_done: "1 of 2" })
  })

  test("a plan file that cannot be read is left alone", async () => {
    const { call, store } = await planned(builder)
    const path = (store as unknown as { path(name: string): string }).path("project.json")
    await writeFile(path, "{ damaged")
    expect((await call({ action: "plan", goal: "New", milestones: [{ id: "a", title: "t", criteria: ["c"], verify: ["npm test"] }] })).error).toContain("unreadable")
    expect(await readFile(path, "utf8")).toBe("{ damaged")
  })
})
