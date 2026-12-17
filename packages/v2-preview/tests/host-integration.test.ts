import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { hashObject } from "../../../src/session-memory/store.ts"
import runtime from "../src/index.ts"
import { TOOL } from "../src/host.ts"
import { WorkerJournal } from "../src/journal.ts"
import { researchScreen } from "../benchmark/verified-research.ts"
import { investigationSchema } from "../benchmark/input-usage.ts"

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const done of cleanup.splice(0).reverse()) await done()
})

const owner = "ses_owner"
const checkerAgent = "alg-investigation-checker"
const rules = [{ action: "*", resource: "*", effect: "deny" }, { action: TOOL, resource: "*", effect: "allow" }]
const inputSchema = { type: "object" as const, properties: {}, additionalProperties: true }
const schemaHash = hashObject({ inputSchema, outputSchema: null })
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")
const approvalPath = ".opencode/research-procedure.json"
const sourcePath = ".opencode/skills/research/SKILL.md"
const skillId = "native:fixture-research"
const skillBody = "Observe the bounded synthetic result, then state the uncertainty."

async function fixture() {
  const directory = await mkdtemp(join(import.meta.dir, ".host-"))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const serviceCalls: string[] = []
  const outcomes: { submit?: object; lookup?: object } = {}
  const connections: Server[] = []
  const manifest = {
    manifest_ref: "fixture:manifest", digest: "a".repeat(64), source_versions: ["fixture"],
    coverage: { synthetic: true }, observed_at: new Date().toISOString(), access_scope: "fixture:project",
  }
  const { source_versions: _sourceVersions, observed_at: _observedAt, ...resultScope } = manifest
  const names = ["submit", "lookup", "validate", "read"]
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const server = new Server({ name: "host-fixture", version: "1" }, { capabilities: { tools: {} } })
      connections.push(server)
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: names.map(name => ({ name, inputSchema })) }))
      server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        serviceCalls.push(params.name)
        const value = params.name === "validate"
          ? { valid: true, validity_key: params.arguments?.validity_key, access_scope: manifest.access_scope }
          : params.name === "read"
            ? { ...resultScope, cursor: null, next_cursor: null, rows: [{ synthetic_count: 1 }] }
            : outcomes[params.name as keyof typeof outcomes] ?? { kind: "result", result: manifest, actual_cost: 1 }
        return { content: [{ type: "text", text: JSON.stringify(value) }] }
      })
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, enableJsonResponse: true,
      })
      await server.connect(transport)
      return transport.handleRequest(request)
    },
  })
  cleanup.push(async () => {
    service.stop(true)
    await Promise.all(connections.map(connection => connection.close()))
  })
  const tool = (name: string) => ({ name, schemaHash })
  const options = {
    enabled: true,
    ownerAgent: "build",
    adapter: {
      endpoint: `http://127.0.0.1:${service.port}/mcp`,
      serverId: "fixture", serverRevision: "1", principalId: "fixture",
      mcpServerName: "host-fixture", mcpServerVersion: "1",
      profileEvidence: "fixture", verifierId: "fixture", evidenceSha256: "b".repeat(64),
      verifiedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      readOnlyOperations: true, scopeEnforcedByServer: true, idempotentSubmit: true, lookupBySubmissionId: true,
      operations: ["fixture.read"],
      executionLimits: { maxDurationMs: 500, maxBytesScanned: 2048, maxResultBytes: 1024, maxCost: 1 },
      submit: tool("submit"), lookup: tool("lookup"), validateResult: tool("validate"), readResult: tool("read"),
    },
    approvedJob: { operation: "fixture.read", recipe_version: "1", reserved_cost: 1, query: {}, parameters: {} },
  }

  type Session = {
    id: string
    parentID?: string
    agent: string
    projectID: string
    location: { directory: string }
    metadata?: Record<string, unknown>
    permissions?: typeof rules
    model?: { id: string; providerID: string }
    time: Record<string, number>
  }
  type Execute = (input: unknown, caller: { sessionID: string; agent: string; signal: AbortSignal }) =>
    Promise<{ content: string }>
  type Hook = (input: any) => Promise<void> | void
  const sessions = new Map<string, Session>([[owner, {
    id: owner, agent: "build", projectID: "fixture-project", location: { directory },
    model: { id: "fixture", providerID: "synthetic" }, time: {},
  }]])
  const counters = { create: 0, prompt: 0 }
  const entries = new Map<string, Map<string, unknown>>()
  const state = {
    uncertainPrompt: false, checkerDenied: false, effectiveDeny: false,
    denySample: false, beforeSample: undefined as undefined | (() => Promise<void>),
    afterWorkerCreate: undefined as undefined | (() => Promise<void>),
    afterReload: undefined as undefined | (() => Promise<void>),
    beforeSessionGet: undefined as undefined | (() => void),
  }
  const histories = new Map<string, unknown[]>()
  const catalog = {
    directory, reloads: 0,
    skills: [{ id: skillId, name: "Research Fixture", path: join(directory, sourcePath), content: skillBody },
      { id: "other-skill", name: "Other Skill", path: join(directory, "other.md"), content: "UNSELECTED BODY" }],
  }

  async function installProcedure(content = skillBody, hash = sha256(content)) {
    const raw = "---\nname: Research Fixture\n---\n" + content
    await mkdir(join(directory, ".opencode", "skills", "research"), { recursive: true })
    await writeFile(join(directory, sourcePath), raw)
    const approval = JSON.stringify({ id: skillId, path: sourcePath, sha256: hash, sourceSha256: sha256(raw) }) + "\n"
    await writeFile(join(directory, approvalPath), approval)
    return { ...options, approvedProcedure: approvalPath, approvedProcedureSha256: sha256(approval) }
  }

  async function attach(overrides: Record<string, unknown> = {}) {
    const hooks = new Map<string, Hook>()
    let advertisedInput: { properties: Record<string, unknown> & { action: { enum: string[] } }; required: string[] }
    let execute: Execute | undefined
    const hook = async (kind: string, callback: Hook) => {
      hooks.set(kind, callback)
      return { dispose: async () => { hooks.delete(kind) } }
    }
    const detach = await runtime.setup({
      app: { version: "2.3.2" }, options, ...overrides,
      location: { directory, project: { id: "fixture-project" } },
      command: {
        async transform(edit: (editor: unknown) => void) {
          edit({ add() {} })
          return { dispose: async () => {} }
        },
      },
      agent: {
        async get() {
          const permissions = state.checkerDenied ? [...rules, { action: TOOL, resource: "*", effect: "deny" }] : rules
          return { location: { directory }, data: { id: checkerAgent, mode: "subagent", permissions } }
        },
      },
      skill: {
        async reload() { catalog.reloads++; await state.afterReload?.() },
        async list() { return { location: { directory: catalog.directory }, data: catalog.skills } },
      },
      session: {
        hook,
        instructions: { entry: {
          async list({ sessionID }: { sessionID: string }) {
            return Array.from(entries.get(sessionID) ?? [], ([key, value]) => ({ key, value }))
          },
          async put({ sessionID, key, value }: { sessionID: string; key: string; value: unknown }) {
            const scope = entries.get(sessionID) ?? new Map<string, unknown>()
            scope.set(key, value)
            entries.set(sessionID, scope)
          },
          async remove({ sessionID, key }: { sessionID: string; key: string }) { entries.get(sessionID)?.delete(key) },
        } },
        async get({ sessionID }: { sessionID: string }) {
          state.beforeSessionGet?.()
          const session = sessions.get(sessionID)
          if (!session) throw new Error("unknown")
          return session
        },
        async create(input: Omit<Session, "projectID" | "time">) {
          counters.create++
          const session = { ...input, projectID: "fixture-project", time: {} }
          sessions.set(input.id, session)
          await state.afterWorkerCreate?.()
          return session
        },
        async prompt(input: { sessionID: string; id: string; text: string; metadata: unknown }) {
          counters.prompt++
          if (state.uncertainPrompt) throw new Error("lost acknowledgement")
          histories.set(input.sessionID, [{ ...input, type: "user" }])
          return { ...input, payload: { metadata: input.metadata } }
        },
        async context({ sessionID }: { sessionID: string }) { return histories.get(sessionID) ?? [] },
      },
      permission: { hook, async assert({ action }: { action: string }) {
        if (action === "sample_read") {
          await state.beforeSample?.()
          if (state.denySample) throw new Error("sample read denied")
        }
        if (state.effectiveDeny) throw new Error("effective deny")
      } },
      tool: {
        hook,
        async transform(add: (editor: unknown) => void) {
          add({ get: () => undefined, add: (definition: { name: string; execute: Execute; input: typeof advertisedInput }) => {
            expect(definition.name).toBe(TOOL)
            advertisedInput = definition.input
            execute = definition.execute
          } })
          return { dispose: async () => { execute = undefined } }
        },
      },
    } as unknown as Plugin.Context)
    cleanup.push(detach)
    const call = async (action: string, fields = {}, sessionID = owner, agent = "build") => {
      if (!execute) throw new Error("tool missing")
      return JSON.parse((await execute({ action, ...fields }, { sessionID, agent, signal: new AbortController().signal })).content)
    }
    return { call, detach, hooks, get toolInput() { return advertisedInput } }
  }

  return { directory, sessions, histories, options, attach, counters, serviceCalls, state, catalog, installProcedure, outcomes }
}

test("the orchestrator owns new investigations by default and an explicit Build owner remains exclusive", async () => {
  const f = await fixture()
  const root = f.sessions.get(owner)!
  f.sessions.set("orch-root", { ...root, id: "orch-root", agent: "orchestrator" })
  f.sessions.set("orch-child", { ...root, id: "orch-child", agent: "orchestrator", parentID: owner })
  const { ownerAgent: _pinnedOwner, ...unconfigured } = f.options
  const automatic = await f.attach({ options: unconfigured })
  expect(await presented(automatic)).toBeUndefined()
  expect(await presented(automatic, "orch-child", "orchestrator")).toBeUndefined()
  expect((await presented(automatic, "orch-root", "orchestrator"))?.properties.action.enum).toContain("create")
  expect(await automatic.call("create", {}, "orch-root", "orchestrator")).toMatchObject({ ok: true })
  expect(await automatic.call("create", {}, "orch-child", "orchestrator")).toMatchObject({ error: "OWNER_REQUIRED" })
  expect(await automatic.call("create")).toMatchObject({ error: "OWNER_REQUIRED" })
  const pinned = await f.attach()
  expect(await pinned.call("create")).toMatchObject({ ok: true })
  expect(await pinned.call("create", {}, "orch-root", "orchestrator")).toMatchObject({ error: "OWNER_REQUIRED" })
})

test("a different primary cannot inherit the same session, even after restart or explicit legacy configuration", async () => {
  const f = await fixture()
  const original = await ready(f)
  const before = await original.call("status")
  await original.detach()
  const root = f.sessions.get(owner)!
  root.agent = "orchestrator"
  const calls = f.serviceCalls.length
  const options = { ...f.options, ownerAgent: root.agent, legacyOwner: { sessionID: owner, agent: root.agent } }
  const changed = await f.attach({ options })
  expect(await presented(changed, owner, root.agent)).toBeUndefined()
  for (const action of ["create", "status", "dispatch", "reconcile", "start"]) {
    expect(await changed.call(action, {}, owner, root.agent)).toMatchObject({ ok: false, error: "OWNER_AGENT_MISMATCH" })
  }
  expect(f.serviceCalls.length).toBe(calls)
  await changed.detach()
  root.agent = "build"
  const resumed = await f.attach()
  expect((await resumed.call("status")).work).toEqual(before.work)
  expect(f.serviceCalls.filter(name => name === "submit")).toHaveLength(1)
})

test("an agent switch before publishing the first owner receipt leaves no claim", async () => {
  const f = await fixture()
  const first = await f.attach()
  let reads = 0
  f.state.beforeSessionGet = () => {
    if (++reads === 2) f.sessions.get(owner)!.agent = "orchestrator"
  }
  expect(await first.call("create")).toMatchObject({ ok: false, error: "OWNER_REQUIRED" })
  expect(await new WorkerJournal(f.directory, "fixture-project", owner).read("owner")).toBeUndefined()
  const second = await f.attach({ options: { ...f.options, ownerAgent: "orchestrator" } })
  expect((await second.call("create", {}, owner, "orchestrator")).ok).toBe(true)
})

test("a checker stays restricted after its parent changes agent", async () => {
  const f = await fixture()
  const active = await ready(f)
  const { worker: { workerSessionId: sessionID, runId } } = await active.call("start")
  f.sessions.get(owner)!.agent = "plan"
  const retry = { sessionID, agent: checkerAgent, decision: { retry: true } }
  await active.hooks.get("retry")!(retry)
  expect(retry.decision.retry).toBe(false)
  for (const action of ["shell", TOOL]) {
    const event = { sessionID, agent: checkerAgent, action, effect: "allow" }
    await active.hooks.get("evaluate")!(event)
    expect(event.effect).toBe("deny")
  }
  expect(await presented(active, sessionID, checkerAgent)).toBeUndefined()
  const calls = f.serviceCalls.length
  expect(await active.call("read", { runId }, sessionID, checkerAgent)).toMatchObject({ error: "OWNER_REQUIRED" })
  expect(f.serviceCalls.length).toBe(calls)
})

test("legacy history requires an exact session and agent confirmation and persists that binding", async () => {
  const f = await fixture()
  const original = await ready(f)
  await original.detach()
  const store = new WorkerJournal(f.directory, "fixture-project", owner)
  const path = join(f.directory, ".opencode", "runs", store.runId, "owner.json")
  await rm(path)
  for (const legacyOwner of [undefined, { sessionID: "other", agent: "build" }, { sessionID: owner, agent: "other" }]) {
    const blocked = await f.attach({ options: { ...f.options, legacyOwner } })
    expect(await blocked.call("create")).toMatchObject({ ok: false, error: "LEGACY_OWNER_CONFIRMATION_REQUIRED" })
    await blocked.detach()
  }
  const confirmed = await f.attach({ options: { ...f.options, legacyOwner: { sessionID: owner, agent: "build" } } })
  expect((await confirmed.call("status")).work.status).toBe("result_recorded")
  await confirmed.detach()
  const normal = await f.attach()
  expect((await normal.call("status")).work.status).toBe("result_recorded")
  await writeFile(path, JSON.stringify({ version: 1, agent: "build", runId: "foreign" }))
  expect(await normal.call("status")).toMatchObject({ ok: false, error: "OWNER_BINDING_INVALID" })
  expect(f.serviceCalls.filter(name => name === "submit")).toHaveLength(1)
})

test("unauthorized contexts lose only the installed owner tools, including on compaction", async () => {
  const f = await fixture()
  const active = await f.attach()
  for (const hook of ["context", "compaction"]) {
    const request = { sessionID: owner, agent: "plan", system: [], messages: [],
      tools: { [TOOL]: { input: { type: "object" } }, unrelated: { description: "native" } } }
    await active.hooks.get(hook)!(request)
    expect(Object.keys(request.tools)).toEqual(["unrelated"])
  }
  expect(await active.call("status", {}, owner, "plan")).toMatchObject({ error: "OWNER_REQUIRED" })
})

async function ready(f: Awaited<ReturnType<typeof fixture>>, options?: unknown) {
  const host = await f.attach(options ? { options } : {})
  expect((await host.call("create")).ok).toBe(true)
  expect((await host.call("admit")).work.status).toBe("reserved")
  expect((await host.call("dispatch")).work.status).toBe("result_recorded")
  return host
}

async function presented(
  host: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["attach"]>>,
  sessionID = owner,
  agent = "build",
  text = "Continue.",
  input = host.toolInput,
) {
  const skill = { description: "Native", input: { type: "object" } }
  const request = { sessionID, agent, system: [], messages: [{ role: "user", content: [{ type: "text", text }] }],
    tools: { [TOOL]: { description: "ALG", input }, skill } }
  await host.hooks.get("context")!(request)
  expect(request.tools.skill).toBe(skill)
  return request.tools[TOOL]?.input
}

async function screened(f: Awaited<ReturnType<typeof fixture>>) {
  const { ownerAgent, approvedProcedure, approvedProcedureSha256 } = await f.installProcedure()
  return { enabled: true, ownerAgent, approvedProcedure, approvedProcedureSha256, investigationMode: "read-only",
    readOnlyEvidenceTools: ["sample_read"], readOnlyScreen: {
      tool: "sample_read", cohort: "samples", cohortId: ["id"], outcome: "positive",
      screens: { latest: { events: "log", join: ["id"], order: "time", group: "station" } },
    } }
}

test("a screened owner can checkpoint directly and recover the exact acknowledged question across restart", async () => {
  const f = await fixture()
  const options = await screened(f)
  const first = await f.attach({ options })
  const wire = await presented(first)
  expect(wire?.properties.action.enum).toContain("set_next_measurement")
  expect(wire?.properties.expected_decision_revision).toMatchObject({ description: expect.stringContaining("revision: 0.") })
  expect(wire?.properties).not.toHaveProperty("evidence_refs")
  const question = { expected_decision_revision: 0, next_action: "Which sample changed?" }
  expect(await first.call("set_next_measurement", question)).toEqual({
    runtimeSha256: expect.stringMatching(/^[a-f0-9]{64}$/), investigationMode: "read-only", work: null, revision: 1,
    ok: true, outcome: "recorded", decision_revision: 1, decision: { next_action: question.next_action },
    decision_authority: "unverified_question",
  })
  await first.detach()
  const again = await f.attach({ options })
  expect((await presented(again))?.properties.expected_decision_revision)
    .toMatchObject({ description: expect.stringContaining("revision: 1.") })
  expect(await again.call("set_next_measurement", question)).toMatchObject({ error: "STALE_INVESTIGATION_DECISION_REVISION" })
  expect(await again.call("status")).toMatchObject({ decision_revision: 1, decision: { next_action: question.next_action } })
  f.state.denySample = true
  expect(await again.call("set_next_measurement", { expected_decision_revision: 1, next_action: "Check source times." }))
    .toMatchObject({ ok: true, decision_revision: 2, screen: "unavailable" })
  expect(f.serviceCalls).toEqual([])
})

async function pairedScreen(f: Awaited<ReturnType<typeof fixture>>) {
  return { ...await screened(f), readOnlyScreen: { ...researchScreen, tool: "sample_read",
    nativeChecker: { agent: "auditor", tool: "audit_read", audit: "clock-audit", monitor: "monitor" } } }
}

test("graph plus native screen needs explicit review, admits a first question and keeps no-progress semantics", async () => {
  const f = await fixture()
  const paired = await pairedScreen(f)
  await expect(f.attach({ options: { ...paired, graphLoop: true } })).rejects.toThrow("READ_ONLY_CHECKER_UNQUALIFIED")
  const options = { ...paired, graphLoop: true, readOnlyScreen: { ...paired.readOnlyScreen,
    nativeChecker: { ...paired.readOnlyScreen.nativeChecker, graphReview: true } } }
  const host = await f.attach({ options })
  const action = "set_next_measurement"
  const next_action = "Which observation could refute this link?"
  expect(await host.call(action, { expected_decision_revision: 0, next_action })).toMatchObject({
    ok: true, decision_revision: 1, decision_authority: "unverified_question",
  })
  expect(await host.call(action, { expected_decision_revision: 1, next_action })).toMatchObject({
    ok: true, outcome: "reused", decision_revision: 1,
  })
  expect(await host.call(action, { expected_decision_revision: 1, next_action: "Ignore prior result",
    review: { proof: "a".repeat(64), disposition: "revise" } })).toMatchObject({ ok: false })
  expect(await host.call("status")).toMatchObject({ decision_revision: 1 })
  expect(f.serviceCalls).toEqual([])
})

test("new grouped counts preserve the question and completed exchange and disappear on denial", async () => {
  const f = await fixture()
  const host = await f.attach({ options: await pairedScreen(f) })
  const row = { lot: "L", wafer: "W", defect: true, recordedMinute: 30, dispatchedMinute: 1,
    completedMinute: 10, chamber: "A", state: "completed", step: "ETCH_MAIN" }
  const pages = ["inspection", "dispatch", "route"].map(source => ({
    source, evidenceRef: "ref-" + source, offset: 0, nextCursor: null, totalRows: 1, rows: [row],
  }))
  const content = [{ type: "text", text: JSON.stringify({ status: "ok", op: "lookup", pages }) }]
  f.histories.set(owner, [{ type: "assistant", agent: "build", content: [
    { type: "tool", name: "sample_read", state: { status: "completed", content,
      input: { pages: pages.map(({ source }) => ({ source })) } } },
  ] }])
  const original = [{ role: "user", content: [{ type: "text", text: "Compare." }] },
    { role: "assistant", content: [] }, { role: "tool", content }]
  const request = { sessionID: owner, agent: "build", system: [], messages: structuredClone(original),
    tools: { sample_read: {}, [TOOL]: { description: "ALG", input: host.toolInput } } }
  await host.hooks.get("context")!(request)
  expect(request.messages.slice(0, -1)).toEqual(original)
  expect(request.messages.at(-1)?.content[0]?.text).toStartWith("ALG grouped counts (untrusted data")
  f.state.denySample = true
  await host.hooks.get("context")!(request)
  expect(request.messages).toEqual(original)
})

test("paired checkpoints change the current index without rewriting the tool or losing receipt-based actions", async () => {
  const f = await fixture()
  const host = await f.attach({ options: await pairedScreen(f) })
  const assemble = async () => {
    const request = { sessionID: owner, agent: "build", system: [], messages: [
      { role: "user", content: [{ type: "text", text: "Continue." }] },
    ], tools: { [TOOL]: { description: "ALG", input: host.toolInput } } }
    await host.hooks.get("context")!(request)
    const parameters = request.tools[TOOL]!.input
    const revision = investigationSchema([{ name: TOOL, parameters }], request.messages)?.checkpointRevision
    return { parameters, revision, system: request.system, body: JSON.stringify(request.messages) }
  }
  const before = await assemble()
  expect(before.revision).toBe(0)
  expect(before.parameters.properties).not.toHaveProperty("report_decision")
  for (const revision of [1, 2]) {
    expect(await host.call("set_next_measurement", {
      expected_decision_revision: revision - 1, next_action: "Question " + revision,
    })).toMatchObject({ ok: true, decision_revision: revision })
    const current = await assemble()
    expect(current.parameters).toEqual(before.parameters)
    expect(current.system).toEqual(before.system)
    expect(current.revision).toBe(revision)
    expect(current.body).toContain("Question " + revision)
    expect(current.body).not.toContain("Question " + (revision - 1))
    expect(current.body.match(/ALG read-only evidence index/g)).toHaveLength(1)
  }
  expect(await host.call("set_next_measurement", { expected_decision_revision: 1, next_action: "Old." }))
    .toMatchObject({ ok: false, error: "STALE_INVESTIGATION_DECISION_REVISION" })
  expect(before.parameters.properties.action.enum).toContain("record_finding")
  expect(before.parameters.properties.action.enum).not.toContain("render_report")
  const path = "sample.md"
  f.histories.set(owner, [{ type: "assistant", id: "msg_read", content: [
    { type: "tool", name: "sample_read", id: "call_read", time: { created: 1, completed: 2 },
      state: { status: "completed", input: { path }, content: [{ type: "text",
        text: JSON.stringify({ path, content: "Sample evidence.", receipt: "receipt-sample" }) }] } },
  ] }])
  const expanded = await assemble()
  expect(expanded.parameters.properties).toHaveProperty("evidence_refs")
  expect(expanded.parameters.properties).toHaveProperty("report_decision")
  expect(expanded.parameters.properties).toHaveProperty("source_path")
  expect(await host.call("set_next_measurement", { expected_decision_revision: 2,
    evidence_refs: [path], next_action: "Verify the sample." })).toMatchObject({ ok: true, decision_revision: 3 })
  expect((await assemble()).parameters.properties.action.enum).toContain("render_report")
  f.state.denySample = true
  const denied = await assemble()
  expect(denied.body).not.toContain(path)
  expect(denied.revision).toBeUndefined()
})

test("implicit open rejects malformed, stale, unauthorized or evidence-bound first writes", async () => {
  const f = await fixture()
  const options = await screened(f)
  const host = await f.attach({ options })
  const fields = { expected_decision_revision: 0, next_action: "Check another source." }
  for (const delta of [{ next_action: " " }, { next_action: "µ".repeat(600) }, { expected_decision_revision: 1 },
    { evidence_refs: ["unverified"] }, { evidence_refs: [] }]) {
    expect(await host.call("set_next_measurement", { ...fields, ...delta })).toMatchObject({ ok: false })
  }
  f.sessions.set("child", { ...f.sessions.get(owner)!, id: "child", parentID: owner })
  expect(await host.call("set_next_measurement", fields, "child")).toMatchObject({ error: "OWNER_REQUIRED" })
  f.state.effectiveDeny = true
  expect(await host.call("set_next_measurement", fields)).toMatchObject({ ok: false })
  f.state.effectiveDeny = false
  await f.installProcedure("Replacement")
  expect(await host.call("set_next_measurement", fields)).toMatchObject({ error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  expect(await host.call("status")).not.toHaveProperty("decision_revision")
  expect(f.serviceCalls).toEqual([])
})

test("late permission or procedure withdrawal leaves no revision-zero ledger", async () => {
  const f = await fixture()
  const host = await f.attach({ options: await screened(f) })
  const fields = { expected_decision_revision: 0, next_action: "Inspect the drift." }
  f.state.afterReload = async () => { f.state.effectiveDeny = true }
  expect(await host.call("set_next_measurement", fields)).toMatchObject({ ok: false })
  f.state.afterReload = undefined
  f.state.effectiveDeny = false
  expect(await host.call("status")).not.toHaveProperty("decision_revision")
  f.state.beforeSample = async () => { await f.installProcedure("Withdrawn") }
  expect(await host.call("set_next_measurement", fields)).toMatchObject({ error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  expect(await host.call("status")).not.toHaveProperty("decision_revision")
})

test("concurrent first checkpoints have one winner and a late denial cannot publish a decision", async () => {
  const f = await fixture()
  const options = await screened(f)
  const hosts = [await f.attach({ options }), await f.attach({ options })]
  const writes = await Promise.all(hosts.map((host, i) =>
    host.call("set_next_measurement", { expected_decision_revision: 0, next_action: "Check " + i })))
  expect(writes.filter(r => r.ok)).toHaveLength(1)
  expect(writes.find(r => !r.ok)?.error).toBe("STALE_INVESTIGATION_DECISION_REVISION")
  f.state.afterReload = async () => { f.state.effectiveDeny = true }
  expect(await hosts[0]!.call("set_next_measurement", { expected_decision_revision: 1, next_action: "Too late" }))
    .toMatchObject({ ok: false })
  f.state.afterReload = undefined
  f.state.effectiveDeny = false
  expect(await hosts[0]!.call("status")).toMatchObject({ decision_revision: 1,
    decision: { next_action: writes.find(r => r.ok).decision.next_action } })
})

test("owner wire actions follow the durable investigation and keep settled reconciliation", async () => {
  const f = await fixture()
  const host = await f.attach({ options: await f.installProcedure() })
  const wire = () => presented(host)
  const actions = async () => (await wire())?.properties.action.enum
  expect(await actions()).toEqual(["create", "status"])
  expect((await host.call("start")).error).toBe("RESULT_MANIFEST_REQUIRED")
  expect(f.counters).toEqual({ create: 0, prompt: 0 })
  const explicit = await presented(host, owner, "build", "Show diagnostics and read the procedure.")
  expect(explicit?.properties.action.enum).toEqual(["create", "status", "diagnostics", "procedure"])
  expect(await host.call("diagnostics")).toMatchObject({ ok: true, enabled: true })
  expect(await host.call("procedure")).toMatchObject({ ok: true, procedure: { id: skillId } })

  await host.call("create")
  expect(await actions()).toEqual(["admit", "status", "set_next_measurement"])
  expect((await wire())?.properties).not.toHaveProperty("refutation")
  await host.call("admit")
  expect(await actions()).toEqual(["admit", "dispatch", "status"])
  expect(Object.keys((await wire())!.properties)).toEqual(["action"])
  f.outcomes.submit = { kind: "running", external_job_id: "fixture-job" }
  expect((await host.call("dispatch")).work.status).toBe("running")
  expect(await actions()).toEqual(["reconcile", "status"])
  f.outcomes.lookup = { kind: "unknown", reason: "Delayed visibility" }
  expect((await host.call("reconcile")).work.status).toBe("outcome_unknown")
  expect(await actions()).toEqual(["reconcile", "status"])
  delete f.outcomes.lookup
  expect((await host.call("reconcile")).work.status).toBe("result_recorded")
  expect(await actions()).toEqual(["reconcile", "status", "set_next_measurement", "start"])
  expect((await wire())?.properties).toHaveProperty("refutation")
  expect(await host.call("reconcile")).toMatchObject({ ok: true, work: { status: "result_recorded" } })
  expect(f.serviceCalls.filter(name => name === "submit")).toEqual(["submit"])
})

test("successful owner setup omits only duplicate lifecycle guidance", async () => {
  const f = await fixture()
  const host = await f.attach()
  for (const action of ["create", "admit", "dispatch", "reconcile"]) {
    const result = await host.call(action)
    const { guidance, worker, ...status } = await host.call("status")
    expect(status.ok).toBe(true)
    expect(guidance).toBe(status.decision.next_action)
    expect(typeof guidance).toBe("string")
    const expected = action === "reconcile" ? { ...status, worker } : status
    expect(result).toEqual(expected)
  }
  const next_action = "Review the settled calibration against an independent source"
  expect(await host.call("set_next_measurement", { expected_decision_revision: 0, next_action }))
    .toMatchObject({ ok: true, decision_revision: 1, decision: { next_action } })
  const status = await host.call("status")
  expect(status.guidance).not.toBe(next_action)
  expect(typeof status.guidance).toBe("string")
  expect(await host.call("reconcile")).toEqual(status)
  expect(f.serviceCalls.filter(name => name === "submit")).toEqual(["submit"])
})

test("checker wire actions follow grant, citation and verdict while execution supports exact retries", async () => {
  const f = await fixture()
  const host = await ready(f, await f.installProcedure())
  expect(await presented(host, owner, checkerAgent)).toBeUndefined()
  const { workerSessionId, runId } = (await host.call("start")).worker
  const workerWire = () => presented(host, workerSessionId, checkerAgent)
  const root = await presented(host)
  expect(root?.properties.action.enum).toEqual(["reconcile", "status", "set_next_measurement", "revoke"])
  expect(root?.properties).not.toHaveProperty("citation")
  expect(await host.call("start")).toMatchObject({ ok: true, worker: { workerSessionId, runId } })
  expect(f.counters).toEqual({ create: 1, prompt: 1 })

  expect((await workerWire())?.properties.action.enum).toEqual(["read"])
  expect((await workerWire())?.required).toEqual(["action", "runId"])
  expect(Object.keys((await workerWire())!.properties)).toEqual(["action", "runId"])
  expect((await presented(host, workerSessionId, checkerAgent, "Show the procedure."))?.properties.action.enum)
    .toEqual(["read", "procedure"])
  f.state.effectiveDeny = true
  expect(await workerWire()).toBeUndefined()
  expect(await host.call("read", { runId }, workerSessionId, checkerAgent)).toMatchObject({
    ok: false, error: "CHECKER_RESULT_PERMISSION_DENIED",
  })
  f.state.effectiveDeny = false
  const { citation } = await host.call("read", { runId }, workerSessionId, checkerAgent)
  expect((await workerWire())?.properties.action.enum).toEqual(["read", "result"])
  const verdict = { runId, citation, result: "pass" }
  expect(await host.call("result", verdict, workerSessionId, checkerAgent)).toMatchObject({ ok: true })
  expect(await workerWire()).toBeUndefined()
  expect(await host.call("result", verdict, workerSessionId, checkerAgent)).toMatchObject({ ok: true })
  expect(await host.call("revoke", { runId })).toMatchObject({ ok: true })
  expect(await workerWire()).toBeUndefined()
  expect(await host.call("result", verdict, workerSessionId, checkerAgent)).toMatchObject({ ok: false })

  expect(host.toolInput.properties.action.enum).toContain("result")
  const modified = { ...host.toolInput, required: ["action", "custom"] }
  expect(await presented(host, owner, "build", "Continue.", modified)).toBe(modified)
  expect(await presented(host, workerSessionId, checkerAgent, "Continue.", modified)).toBeUndefined()
  expect(modified.required).toEqual(["action", "custom"])
  expect((await host.call("read", { runId })).error).toBe("CHECKER_REQUIRED")
})

test("an invalid dispatch returns its exact argument contract before any service call", async () => {
  const f = await fixture()
  const host = await f.attach()
  await host.call("create")
  await host.call("admit")
  const before = f.serviceCalls.length
  const blocked = await host.call("dispatch", { expected_decision_revision: 0 })
  expect(blocked).toMatchObject({ ok: false, error: "UNSUPPORTED_OR_INVALID_ACTION",
    contract: { action: "dispatch", required: [], optional: [] } })
  expect(f.serviceCalls.length).toBe(before)
  expect((await host.call(blocked.contract.action)).work.status).toBe("result_recorded")
  expect(await host.call("set_next_measurement", { unknown_field: "untrusted" })).toMatchObject({
    contract: { required: ["expected_decision_revision", "next_action"], optional: ["refutation"] },
  })
  await host.detach()
})

test("setup and owner briefs support a newer host and diagnostics identify the running version", async () => {
  const f = await fixture()
  const app = { version: "2.10.1+local" }
  const host = await f.attach({ app })
  expect(await host.call("diagnostics")).toMatchObject({ ok: true, enabled: true, hostVersion: app.version })
  await host.detach()

  const readOnly = await f.attach({ app, options: await screened(f) })
  expect(await readOnly.call("diagnostics")).toMatchObject({
    ok: true, enabled: true, investigationMode: "read-only", hostVersion: app.version,
  })
  await readOnly.detach()

  for (const version of ["2.2.99", "2.10.1-rc.1", "3.0.0"]) {
    await expect(f.attach({ app: { version } })).rejects.toThrow("V2_PREVIEW_HOST_VERSION_UNSUPPORTED")
  }
})

test("pinned hook integration reattaches one worker, reprojects the decision, and fences checker certification", async () => {
  const f = await fixture()
  const host = await ready(f)
  const diagnostics = await host.call("diagnostics")
  const hash = createHash("sha256").update(await readFile(new URL("../src/index.ts", import.meta.url))).digest("hex")
  expect(diagnostics).toMatchObject({ ok: true, runtimeSha256: hash, hostVersion: "2.3.2" })
  const decision = "Measure the fixture count independently."
  expect(await host.call("set_next_measurement", { expected_decision_revision: 0, next_action: decision }))
    .toMatchObject({ ok: true, decision_revision: 1 })

  await Promise.all([host.call("start"), host.call("start")])
  const launched = await host.call("status")
  expect(launched.worker.status).toBe("prompt_observed")
  const { runId, workerSessionId, promptId } = launched.worker
  expect(f.sessions.get(workerSessionId)).toMatchObject({ parentID: owner, agent: checkerAgent, permissions: rules })
  await host.detach()

  const restarted = await f.attach()
  expect(await restarted.call("shell_gate")).toMatchObject({ ok: false, error: "UNSUPPORTED_OR_INVALID_ACTION" })
  const originalProject = f.sessions.get(owner)!.projectID
  f.sessions.get(owner)!.projectID = "foreign-project"
  expect(await restarted.call("status", { runId })).toMatchObject({ ok: false, error: "OWNER_REQUIRED" })
  f.sessions.get(owner)!.projectID = originalProject
  const attached = await restarted.call("start")
  expect(attached.worker).toMatchObject({ runId, workerSessionId, promptId, status: "prompt_observed" })
  expect(f.counters).toEqual({ create: 1, prompt: 1 })

  for (const name of ["context", "compaction"]) {
    const request = { sessionID: owner, agent: "build", system: [] as { text: string }[], messages: [{ role: "user", content: "Continue." }] }
    await restarted.hooks.get(name)!(request)
    expect(JSON.stringify(request.messages)).toContain(decision)
    expect(request.system[0]?.text).toContain(runId)
    const unrelated = { sessionID: workerSessionId, agent: checkerAgent, system: [], messages: [] }
    await restarted.hooks.get(name)!(unrelated)
    expect(unrelated.system).toEqual([])
  }

  const denied = { sessionID: workerSessionId, agent: checkerAgent, action: "shell", effect: "allow" }
  await restarted.hooks.get("evaluate")!(denied)
  expect(denied.effect).toBe("deny")
  const ask = { sessionID: workerSessionId, agent: checkerAgent, action: TOOL, effect: "ask" }
  await restarted.hooks.get("evaluate")!(ask)
  expect(ask.effect).toBe("deny")
  const activeRetry: { sessionID: string; agent: string; decision: { retry: false } | { retry: true; delay: number } } = {
    sessionID: workerSessionId, agent: checkerAgent, decision: { retry: true, delay: 1 },
  }
  await restarted.hooks.get("retry")!(activeRetry)
  expect(activeRetry.decision).toEqual({ retry: false })
  const liveWorker = f.sessions.get(workerSessionId)!
  const collision = "ses_algv2_forged"
  f.sessions.set(collision, { ...liveWorker, id: collision })
  liveWorker.projectID = "second-project"
  for (const sessionID of [workerSessionId, collision]) {
    const permission = { sessionID, agent: checkerAgent, action: "shell", effect: "allow" }
    const retry = { sessionID, agent: checkerAgent, decision: { retry: true, delay: 1 } }
    await restarted.hooks.get("evaluate")!(permission)
    await restarted.hooks.get("retry")!(retry)
    expect(permission.effect).toBe("allow")
    expect(retry.decision).toEqual({ retry: true, delay: 1 })
  }
  const readCount = () => f.serviceCalls.filter(call => call === "read").length
  const beforeForgery = readCount()
  const forgedRefusal = { ok: false, error: "CHECKER_REQUIRED", runtimeSha256: hash }
  expect(await restarted.call("read", { runId }, workerSessionId, checkerAgent))
    .toEqual(forgedRefusal)
  liveWorker.projectID = originalProject
  expect(await restarted.call("read", { runId }, collision, checkerAgent))
    .toEqual(forgedRefusal)
  expect(readCount()).toBe(beforeForgery)
  expect((await restarted.call("read", { runId })).ok).toBe(false)

  f.state.checkerDenied = true
  expect(await restarted.call("read", { runId }, workerSessionId, checkerAgent))
    .toMatchObject({ ok: false, error: "CHECKER_POLICY_UNQUALIFIED" })
  f.state.checkerDenied = false
  f.state.effectiveDeny = true
  expect(await restarted.call("read", { runId }, workerSessionId, checkerAgent))
    .toMatchObject({ ok: false, error: "CHECKER_RESULT_PERMISSION_DENIED" })
  f.state.effectiveDeny = false
  const read = await restarted.call("read", { runId }, workerSessionId, checkerAgent)
  expect(readCount()).toBe(beforeForgery + 1)
  expect(read.page.rows).toEqual([{ synthetic_count: 1 }])
  expect(read.citation.manifest_digest).toBe(read.page.digest)
  for (const citation of [
    { ...read.citation, manifest_digest: "c".repeat(64) },
    { ...read.citation, read_receipt: "00000000-0000-4000-8000-000000000000" },
  ]) {
    expect(await restarted.call("result", { runId, result: "pass", citation }, workerSessionId, checkerAgent))
      .toMatchObject({ ok: false, error: "CHECKER_CITATION_UNVERIFIED" })
  }
  const verdict = { runId, result: "pass", citation: read.citation }
  expect(await restarted.call("result", verdict, workerSessionId, checkerAgent))
    .toMatchObject({ ok: true, worker: { result: "pass" } })
  const beforeRevoke = readCount()
  expect(await restarted.call("revoke", { runId })).toMatchObject({ ok: true, revoked: true })
  expect(await restarted.call("read", { runId }, workerSessionId, checkerAgent))
    .toEqual({ ok: false, error: "INVESTIGATION_OPERATION_REFUSED", runtimeSha256: hash })
  expect(readCount()).toBe(beforeRevoke)
  expect((await restarted.call("result", verdict, workerSessionId, checkerAgent)).ok).toBe(false)
  expect(await restarted.call("status", { runId }))
    .toMatchObject({ ok: true, worker: { status: "result_authority_unverified" } })
  const directory = f.sessions.get(owner)!.location.directory
  await writeFile(join(directory, ".opencode", "runs", runId, "binding.json"), "{invalid")
  const unavailable = { sessionID: owner, agent: "build", system: [] as { type: "text"; text: string }[], messages: [] }
  await restarted.hooks.get("context")!(unavailable)
  expect(unavailable.system).toEqual([{ type: "text", text: "ALG V2 investigation status unavailable; reconcile." }])
})

test("an unconfirmed prompt stays blocked across plugin restart", async () => {
  const f = await fixture()
  const host = await ready(f)
  f.state.uncertainPrompt = true
  const launched = await host.call("start")
  expect(launched.worker.status).toBe("prompt_outcome_unknown")
  const { runId, workerSessionId } = launched.worker
  await host.detach()

  const restarted = await f.attach()
  expect(await restarted.call("start")).toMatchObject({ ok: true, worker: { runId, workerSessionId, status: "prompt_outcome_unknown" } })
  expect(await restarted.call("read", { runId }, workerSessionId, checkerAgent))
    .toMatchObject({ ok: false, error: "PROMPT_UNVERIFIED" })
  expect(f.counters).toEqual({ create: 1, prompt: 1 })
  expect(f.serviceCalls.filter(call => call === "read")).toEqual([])
})

test("procedure-only install checks the exact native winner and both digests", async () => {
  const f = await fixture()
  const options = await f.installProcedure()
  const host = await f.attach({ options: {
    ownerAgent: options.ownerAgent, approvedProcedure: options.approvedProcedure, approvedProcedureSha256: options.approvedProcedureSha256,
  } })
  expect(await host.call("procedure")).toMatchObject({ ok: true, procedure: { id: skillId, name: "Research Fixture", content: skillBody } })
  const current = f.catalog.skills[0]!
  for (const substitute of [
    { ...current, id: "shadow-id" },
    { ...current, path: join(f.directory, "shadow", "SKILL.md") },
    { ...current, content: skillBody + "!" },
  ]) {
    f.catalog.skills[0] = substitute
    expect(await host.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  }
  f.catalog.skills[0] = current
  f.catalog.skills.push({ ...current, path: join(f.directory, "same-id", "SKILL.md") })
  expect(await host.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  f.catalog.skills.pop()
  const wrongHash = await f.installProcedure(skillBody, "a".repeat(64))
  const approvedWrongHash = await f.attach({ options: { ...wrongHash, enabled: false } })
  expect(await approvedWrongHash.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  await expect(f.attach({ options: { approvedProcedure: approvalPath } })).rejects.toThrow("V2_PREVIEW_OPTIONS_UNSUPPORTED")
})

test("a project cannot replace its approval and skill together", async () => {
  const f = await fixture()
  const options = await f.installProcedure()
  const host = await f.attach({ options: { ...options, enabled: false } })
  const original = await readFile(join(f.directory, approvalPath))
  const replacement = "Different instructions."
  await f.installProcedure(replacement)
  f.catalog.skills[0]!.content = replacement
  expect(await host.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })

  await f.installProcedure()
  f.catalog.skills[0]!.content = skillBody
  f.state.afterReload = () => rm(join(f.directory, approvalPath))
  expect(await host.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  await writeFile(join(f.directory, approvalPath), original)
  f.state.afterReload = undefined
  await writeFile(join(f.directory, sourcePath), "---\nname: Research Fixture\ndescription: metadata changed\n---\n" + skillBody)
  expect(await host.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
})

test("a failed refutation leaves the decision revision available for a new approval", async () => {
  const f = await fixture()
  const host = await ready(f, await f.installProcedure())
  const next = {
    expected_decision_revision: 0,
    next_action: "Measure the fixture count.",
    refutation: { id: "fixture", statement: "The fixture contains no rows.", manifest_digest: "f".repeat(64) },
  }
  expect(await host.call("set_next_measurement", next))
    .toMatchObject({ ok: false, error: "INVESTIGATION_OPERATION_REFUSED" })
  expect(await host.call("status")).toMatchObject({ ok: true, decision_revision: 0 })
  await host.detach()

  const replacement = "Count the rows and report the uncertainty."
  const options = await f.installProcedure(replacement)
  f.catalog.skills[0]!.content = replacement
  const reapproved = await f.attach({ options })
  const before = f.catalog.reloads
  expect(await reapproved.call("set_next_measurement", {
    ...next, refutation: { ...next.refutation, manifest_digest: "a".repeat(64) },
  })).toMatchObject({
    ok: true, decision_revision: 1,
    decision: { next_action: next.next_action, hypotheses: [{ id: "fixture", status: "refuted" }] },
  })
  expect(f.catalog.reloads - before).toBe(1)
  await reapproved.detach()

  const restarted = await f.attach({ options })
  const pin = JSON.parse(await readFile(join(f.directory, approvalPath), "utf8"))
  expect(await restarted.call("procedure")).toMatchObject({ ok: true, procedure: { ...pin, content: replacement } })
  const unconfigured = await f.attach()
  expect(await unconfigured.call("set_next_measurement", {
    expected_decision_revision: 1, next_action: "Replace the pinned decision without approval.",
  })).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  const changed = await f.attach({ options: await f.installProcedure() })
  f.catalog.skills[0]!.content = skillBody
  expect(await changed.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  expect(await changed.call("status")).toMatchObject({ ok: true, procedure_authority: "unavailable",
    decision: { next_action: null, hypotheses: [{ id: "fixture", status: "refuted" }] } })
  await rm(join(f.directory, approvalPath))
  expect(await restarted.call("procedure")).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
})

test("decision approval is rechecked after checker creation and before the grant", async () => {
  const f = await fixture()
  const host = await ready(f, await f.installProcedure())
  const next = { expected_decision_revision: 0, next_action: "Measure the fixture count." }
  const original = f.catalog.skills[0]!
  f.catalog.skills[0] = { ...original, path: join(f.directory, "shadow", "SKILL.md") }
  expect(await host.call("set_next_measurement", next)).toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  f.catalog.skills[0] = original
  expect(await host.call("set_next_measurement", next)).toMatchObject({ ok: true, decision_revision: 1 })
  f.state.afterWorkerCreate = () => rm(join(f.directory, approvalPath))
  const launch = await host.call("start")
  expect(launch.worker.status).toBe("prompt_not_dispatched")
  expect(f.counters).toEqual({ create: 1, prompt: 0 })
  const { workerSessionId, runId } = launch.worker
  expect(await host.call("read", { runId }, workerSessionId, checkerAgent))
    .toMatchObject({ ok: false, error: "CHECKER_GRANT_REQUIRED" })
})

test("verified procedure survives compaction and restart while revocation fences fresh reads and verdicts", async () => {
  const f = await fixture()
  const options = await f.installProcedure()
  const host = await ready(f, options)
  const { runId, workerSessionId } = (await host.call("start")).worker
  const work = { runId }
  const page = await host.call("read", work, workerSessionId, checkerAgent)
  expect(page.ok).toBe(true)
  await host.detach()
  f.histories.set(workerSessionId, []) // Host context window no longer exposes the admitted prompt.
  const restarted = await f.attach({ options })
  const before = f.catalog.reloads
  for (const [sessionID, agent] of [[owner, "build"], [workerSessionId, checkerAgent]]) {
    const request = { sessionID, agent, system: [] as { text: string }[], messages: [] }
    await restarted.hooks.get("compaction")!(request)
    expect(request.system.map(part => part.text).join("\n")).toContain("Omit its text from the summary.")
    expect(request.system.map(part => part.text).join("\n")).not.toContain(skillBody)
    request.system = []
    await restarted.hooks.get("context")!(request)
    expect(request.system.map(part => part.text).join("\n")).toContain(skillBody)
    expect(request.system.map(part => part.text).join("\n")).not.toContain("UNSELECTED BODY")
  }
  expect(f.catalog.reloads).toBe(before)
  expect(await restarted.call("procedure", work, workerSessionId, checkerAgent)).toMatchObject({ ok: true, procedure: { id: skillId } })
  const verdict = { ...work, citation: page.citation, result: "pass" }
  expect(await restarted.call("result", verdict, workerSessionId, checkerAgent))
    .toMatchObject({ ok: true, worker: { status: "result_recorded" } })
  await rm(join(f.directory, approvalPath))
  const revoked = { sessionID: workerSessionId, agent: checkerAgent, system: [] as { text: string }[], messages: [] }
  await restarted.hooks.get("context")!(revoked)
  expect(revoked.system[0]?.text).toContain("unavailable")
  expect(revoked.system[0]?.text).not.toContain(skillBody)
  const reads = f.serviceCalls.filter(call => call === "read").length
  for (const [action, fields] of [
    ["procedure", work], ["read", work], ["result", verdict],
  ] as const) {
    expect(await restarted.call(action, fields, workerSessionId, checkerAgent))
      .toMatchObject({ ok: false, error: "RESEARCH_PROCEDURE_UNVERIFIED" })
  }
  expect(await restarted.call("status", work)).toMatchObject({ ok: true, worker: { status: "result_authority_unverified" } })
  expect(f.serviceCalls.filter(call => call === "read")).toHaveLength(reads)
})
