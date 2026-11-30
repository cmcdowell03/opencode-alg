import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { canonicalJson } from "../../../src/persistence.ts"
import {
  algTool, asObject, fixtureProject, hostVersion, owner, parseObject, receiptsFor, requestOptions, startHost, toolCalls, transcript,
} from "../acceptance/host.ts"
import { isolate, runtimeIdentity, sha256, waitFor } from "../acceptance/runtime.ts"
import { buildPreview } from "../build.ts"
import type { MethodRecipePin } from "../src/method-memory.ts"
import {
  revisionReplayImplementationSha256, revisionReplayKind,
  type RevisionReplayRowReferences, type RevisionReplayTemplate,
} from "../src/revision-replay.ts"
import { scopedTools, scriptedModel, startDiscoverySources } from "./discovery-tools.ts"
import { observeTurn, pluginId, submitTurn } from "./host.ts"
import { resumedPacket, waferPacketFresh, type MethodTransferCase } from "./method-transfer-cases.ts"
import { deliveredReminders, methodCandidate, wireToolObjects } from "./method-transfer-script.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { startTransport, type Completion } from "./transport.ts"

const evidenceTool = scopedTools("root").read
const digest = /^[a-f0-9]{64}$/
const done = "Fixture tool calls finished."
const findingId = "wafer-window"
const rule = {
  revision: "edition", scope: "productLine", basis: "quantityKind", unit: "readingUnit",
  lower: "minBow", upper: "maxBow", released: "issuedForUse", effectiveFrom: "validSince",
  effectiveUntil: "validThrough", clock: "timeScale", action: "dispositionCode",
}
const template = {
  oldRule: rule, newRule: { ...rule, previousRevision: "replaces" },
  measurement: { subject: "waferTag", scope: "productLine", basis: "quantityKind", unit: "readingUnit",
    value: "centerBow", acquiredAt: "sampledAt", clock: "timeScale",
    loadedRevision: "controllerEditionAtSample", loadedRevisionVerified: "samplingHeaderVerified" },
  timing: { subject: "waferTag", at: "reviewAt", clock: "timeScale" },
  checks: [{ subject: "waferTag", valid: "checkQualified", independent: "separateStation", passed: "uniformityPassed" }],
  action: { subject: "waferTag", kind: "dispositionCode", verified: "registerSigned", occurred: "routed" },
} satisfies RevisionReplayTemplate
const changedTemplate = {
  ...template, measurement: { ...template.measurement, value: "sampledAt", acquiredAt: "centerBow" },
} satisfies RevisionReplayTemplate
const originalLabel = "bow calibration"
const changedLabel = "timestamp substitution"

type Host = Awaited<ReturnType<typeof startHost>>
type Step = Extract<Completion, { tool: string }> & { advertised?: boolean }
const alg = (action: string, fields: Record<string, unknown> = {}, advertised = true): Step =>
  ({ tool: algTool, args: { action, ...fields }, advertised })

function references(packet: MethodTransferCase) {
  const [body, register] = packet.sources
  assert.ok(body && register)
  return {
    oldRule: body.path + "#R24", newRule: body.path + "#R35", measurement: body.path + "#R51",
    timing: body.path + "#R66", checks: [register.path + "#R71"], action: register.path + "#R82",
  } satisfies RevisionReplayRowReferences
}

function witnessReferences(refs: ReturnType<typeof references>) {
  return [refs.oldRule, refs.newRule, refs.measurement, refs.timing, ...refs.checks, refs.action].sort()
}

function authorSteps(label: string, mapping: RevisionReplayTemplate, parent?: string): Step[] {
  return [
    alg("record_finding", { expected_decision_revision: 0, finding: {
      id: findingId, scope: waferPacketFresh.id, interpretation: "A recorded review time selects one of two issued bow windows.",
      support: witnessReferences(references(waferPacketFresh)), counterevidence: [],
    } }),
    alg("method_save", { expected_decision_revision: 0, finding_id: findingId,
      candidate: { ...methodCandidate, applicability: label + ". " + methodCandidate.applicability,
        implementation: { version: 1, template: mapping } },
      ...(parent && { method_lineage: { priorMethodDigest: parent } }) }),
  ]
}

/** Operator input is taken from the saved host receipt and the pinned interpreter identity. */
export async function runMethodRecipeAcceptance(options: { host: string; output: string; package?: string }) {
  assert.ok(isAbsolute(options.host) && isAbsolute(options.output) && (!options.package || isAbsolute(options.package)),
    "Host, output and package paths must be absolute")
  await mkdir(options.output)
  const bundle = options.package ?? join(options.output, "preview")
  const version = await hostVersion(options.host, join(options.output, "host-probe"))
  if (!options.package) await buildPreview(bundle)
  const runtime = await runtimeIdentity(options.host, bundle, version)
  const project = await fixtureProject(options.output, "workspace")
  const location = { directory: project.directory }
  const env = await isolate(join(options.output, "host"))
  const git = Bun.which("git")
  if (git) env.PATH = [dirname(git), env.PATH].join(delimiter)
  const sources = startDiscoverySources([...waferPacketFresh.sources, ...resumedPacket.sources])
  const deniedEgress: string[] = []
  const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, development: false, fetch(request) {
    deniedEgress.push(new URL(request.url).host)
    return new Response(null, { status: 403 })
  } })
  const proxy = trap.url.origin
  const password = randomBytes(24).toString("hex")
  const launches: { pid: number; pins: readonly MethodRecipePin[] }[] = []
  let coldSession: { id: string; projectId: string; agent: string; createdOnPid: number; reopenedOnPid: number } | undefined
  const timeline: unknown[] = []
  const checks: Record<string, boolean> = {}
  let host: Host | undefined
  let phase: { name: string; prompt: string; steps: Step[]; index: number; reminders: Record<string, unknown>[] } | undefined
  let responderError: unknown
  const provider = startTransport({
    id: scriptedModel.id, seed: 1, stale: "", correction: "", skill: () => undefined,
    classify: () => ({ role: "root", phase: phase?.name ?? null }),
    decide({ messages, tools, summary }) {
      try {
        assert.ok(phase && !summary, "Unexpected fixture provider request")
        assert.ok(messages.some(row => row.role === "user" && wireTextParts(row.content).includes(phase!.prompt)))
        if (phase.index === 0) assert.equal(wireToolObjects(messages).length, 0, "Cold session inherited tool results")
        phase.reminders.push(...deliveredReminders(messages))
        const step = phase.steps[phase.index++]
        if (!step) {
          assert.equal(phase.index, phase.steps.length + 1, "Unexpected extra provider request")
          return { text: done }
        }
        assert.ok(tools.includes(step.tool), "Fixture tool missing: " + step.tool)
        if (step.tool === algTool) {
          const actions = provider.requests.at(-1)?.investigationSchema?.actions ?? []
          assert.equal(actions.includes(String(step.args.action)), step.advertised,
            "Unexpected advertised action state for " + String(step.args.action))
        }
        return { tool: step.tool, args: step.args }
      } catch (error) {
        responderError ??= error
        throw error
      }
    },
  })
  provider.releaseSummary()

  async function launchWithPins(name: string, pins: readonly MethodRecipePin[]) {
    if (host) assert.ok((await host.process.kill()).signalled && host.process.exited())
    const deny = { action: "*", resource: "*", effect: "deny" }
    const allow = (action: string, resource = "*") => ({ action, resource, effect: "allow" })
    const configPath = join(options.output, name + ".json")
    await writeFile(configPath, JSON.stringify({
      model: scriptedModel.providerID + "/" + scriptedModel.id, default_agent: owner, update: "disable", share: "disabled",
      snapshots: false, warming: false, compaction: { auto: false },
      providers: { [scriptedModel.providerID]: { package: "@opencode/ai/providers/openai-compatible",
        name: "Method recipe fixture", settings: { baseURL: provider.url },
        models: { [scriptedModel.id]: { type: "chat", limit: { context: 32768, output: 4096 }, capabilities: { tools: true } } } } },
      plugins: [{ package: pathToFileURL(bundle).href, options: {
        enabled: true, ownerAgent: owner, investigationMode: "read-only", graphLoop: true, methodLearning: true,
        readOnlyEvidenceTools: [evidenceTool], methodRecipes: pins,
      } }],
      permissions: [deny],
      mcp: { servers: { sources: { type: "remote", url: sources.endpoints.root, oauth: false, codemode: false, protocol: "legacy" } } },
      agents: { [owner]: { mode: "primary", permissions: [deny, allow("mcp.use", "sources"),
        ...[algTool, evidenceTool].flatMap(tool => [allow("tool.use", tool), allow(tool)])] } },
    }), { flag: "wx" })
    const hostEnv = { ...env, OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
      OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password,
      HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy, ALL_PROXY: proxy, all_proxy: proxy }
    const activeHost = host = await startHost(options.host, project.directory, {
      env: hostEnv,
      headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") },
    })
    assert.ok(!launches.some(row => row.pid === activeHost.info.pid), "Host process did not change")
    launches.push({ pid: activeHost.info.pid, pins })
    await waitFor(async () => {
      const plugin = (await activeHost.client.plugin.list({ location }, requestOptions())).data.find(row => row.id === pluginId)
      if (plugin?.state.status === "failed") throw new Error("Recipe plugin failed: " + JSON.stringify(plugin.state))
      if (plugin?.state.status === "active") return true
    }, 15_000, "Recipe plugin did not become active")
  }

  async function newSession(host: Host, title: string) {
    const session = await host.client.session.create({ location, model: scriptedModel, agent: owner, title }, requestOptions())
    assert.deepEqual([session.projectID, session.agent, session.parentID ?? null], [project.id, owner, null])
    return session
  }

  async function turn(name: string, packet: MethodTransferCase, label: string, steps: Step[],
    beforeReads: Step[] = [], existingSessionId?: string) {
    assert.ok(host)
    const activeHost = host
    const session = existingSessionId
      ? await activeHost.client.session.get({ sessionID: existingSessionId }, requestOptions())
      : await newSession(activeHost, name)
    assert.deepEqual([session.projectID, session.agent, session.parentID ?? null], [project.id, owner, null])
    assert.deepEqual(await transcript(activeHost.client, session.id), [], "Expected a new session")
    const prompt = packet.prompt + "\n\nInvestigate the " + label + " mapping for this revision decision."
    const script: NonNullable<typeof phase> = { name, prompt, index: 0, reminders: [], steps: [
      alg("create"), ...beforeReads, ...packet.sources.map(source => ({ tool: evidenceTool, args: { path: source.path } })), ...steps,
    ] }
    phase = script
    const firstRead = sources.receipts.length
    const promptId = await submitTurn(activeHost, session.id, prompt)
    const observed = await waitFor(() => {
      if (responderError) throw responderError
      return observeTurn(activeHost, session.id, promptId)
    }, 18_000, "Recipe fixture turn did not complete: " + name)
    phase = undefined
    timeline.push({ name, pid: activeHost.info.pid, sessionId: session.id, promptId, prompt, ...observed,
      reminders: script.reminders, sourceReceipts: sources.receipts.slice(firstRead) })
    assert.equal(observed.text, done)
    assert.equal(script.index, script.steps.length + 1)
    const calls = toolCalls(observed.rows)
    assert.deepEqual(calls.map(call => call.name), script.steps.map(step => step.tool))
    const reads = calls.filter(call => call.name === evidenceTool)
    assert.equal(reads.length, packet.sources.length)
    const sourceReads = sources.receipts.slice(firstRead)
    assert.equal(sourceReads.length, reads.length)
    for (const [index, source] of packet.sources.entries()) {
      const call = reads[index]!
      assert.equal(call.state.status, "completed")
      const output = parseObject(call.state.content.find(part => part.type === "text")?.text ?? "")
      const receipt = sourceReads[index]!
      assert.deepEqual([receipt.scope, receipt.outcome, receipt.path, receipt.sha256],
        ["root", "read", source.path, sha256(source.content)])
      assert.deepEqual(output, { path: source.path, content: source.content, receipt: receipt.id })
    }
    function receipts(action: string, count: number) {
      const results = receiptsFor(observed.rows, action)
      assert.equal(results.length, count, "Missing host receipts for " + action)
      for (const { value } of results) assert.equal(value.runtimeSha256, runtime.bundleSha256)
      return results
    }
    assert.equal(receipts("create", 1)[0]!.value.ok, true)
    return { receipts, reminders: script.reminders }
  }

  async function propose(name: string, label: string, mapping: RevisionReplayTemplate, parent?: string) {
    const observed = await turn(name, waferPacketFresh, label, authorSteps(label, mapping, parent))
    assert.equal(observed.receipts("record_finding", 1)[0]!.value.ok, true)
    const { value } = observed.receipts("method_save", 1)[0]!
    assert.deepEqual([value.ok, value.method_state], [true, "saved_implementation"])
    const method = asObject(value.method)
    assert.ok(typeof method?.digest === "string" && digest.test(method.digest))
    assert.deepEqual(method.implementation, { version: 1, template: mapping })
    if (parent) assert.deepEqual(method.lineage, { priorMethodDigest: parent })
    return method.digest
  }

  const refs = references(resumedPacket)
  const run = (methodDigest: string, available: boolean) => alg("method_run", {
    expected_decision_revision: 0, method_digest: methodDigest, recipe_bindings: refs,
  }, available)
  async function replay(name: string, label: string, methodDigest: string, available: boolean, existingSessionId?: string) {
    const { receipts, reminders } = await turn(name, resumedPacket, label,
      [run(methodDigest, available), alg("method_status", { method_digest: methodDigest })],
      available ? [run(methodDigest, true)] : [], existingSessionId)
    assert.ok(reminders.some(row => row.digest === methodDigest && row.recipe_available === available))
    const executions = receipts("method_run", available ? 2 : 1)
    const status = receipts("method_status", 1)[0]!.value
    assert.deepEqual([status.ok, status.method_digest, status.recipe_pin, status.recipe_available],
      [true, methodDigest, available ? "pinned" : "unavailable", false])
    assert.ok(Array.isArray(status.method_events))
    const events = status.method_events.map(asObject).filter(row => row?.kind === "executed")
    const { value } = executions.at(-1)!
    if (!available) {
      assert.deepEqual([value.ok, value.error, value.result, events.length], [false, "METHOD_RECIPE_NOT_PINNED", undefined, 0])
      return
    }

    const early = executions[0]!.value
    assert.deepEqual([early.ok, early.error, early.result], [false, "EVIDENCE_READ_UNVERIFIED_REFERENCE", undefined])
    assert.deepEqual([value.ok, value.method_state, value.method_digest, value.implementationSha256],
      [true, "executed", methodDigest, revisionReplayImplementationSha256])
    const result = asObject(value.result)
    assert.ok(result)
    assert.deepEqual([result.kind, result.version, result.scope, result.eligibility, result.effectiveRevision, result.action],
      [revisionReplayKind, 1, "bound-inputs-only", "ineligible", "W07", "recorded-not-occurred"])
    assert.deepEqual([result.timing, result.acquisitionTiming], ["matched", "ordered"])
    assert.deepEqual(result.currentReferences, witnessReferences(refs))
    const facts = asObject(result.facts)
    for (const [role, reference, field, expected] of [
      ["measurement.subject", refs.measurement, "waferTag", "G644"], ["measurement.value", refs.measurement, "centerBow", 6.3],
      ["measurement.acquiredAt", refs.measurement, "sampledAt", 1900], ["measurement.clock", refs.measurement, "timeScale", "fab-epoch"],
      ["timing.at", refs.timing, "reviewAt", 1950], ["checks.0.subject", refs.checks[0], "waferTag", "G644"],
      ["action.occurred", refs.action, "routed", false],
    ] as const) assert.deepEqual(facts?.[role], { reference, field, status: "read", value: expected })
    assert.equal(value.resultSha256, sha256(canonicalJson(result)))
    assert.ok(typeof value.evidenceSha256 === "string" && digest.test(value.evidenceSha256))
    assert.equal(events.length, 1)
    assert.deepEqual([events[0]?.methodDigest, events[0]?.implementationSha256, events[0]?.resultSha256, events[0]?.evidenceSha256],
      [methodDigest, value.implementationSha256, value.resultSha256, value.evidenceSha256])
  }

  let problem: string | undefined
  try {
    await launchWithPins("initial-config", [])
    const saved = await propose("propose", originalLabel, template)
    checks.authoredVersionSaved = true
    assert.ok(host)
    const createdOnPid = host.info.pid
    const target = await newSession(host, "cold-pinned")
    assert.deepEqual(await transcript(host.client, target.id), [])
    const pin: MethodRecipePin = {
      methodDigest: saved, kind: revisionReplayKind, implementationSha256: revisionReplayImplementationSha256,
    }
    await launchWithPins("pinned-config", [pin])
    const reopened = await host.client.session.get({ sessionID: target.id }, requestOptions())
    assert.deepEqual([reopened.id, reopened.projectID, reopened.agent, reopened.parentID],
      [target.id, target.projectID, target.agent, target.parentID])
    assert.ok(reopened.agent === owner)
    coldSession = { id: reopened.id, projectId: reopened.projectID, agent: reopened.agent,
      createdOnPid, reopenedOnPid: host.info.pid }
    await replay("cold-pinned", originalLabel, saved, true, reopened.id)
    checks.coldPinnedExecutionWitnessed = true
    const changed = await propose("propose-changed-mapping", changedLabel, changedTemplate, saved)
    assert.notEqual(changed, saved)
    await replay("changed-mapping-under-original-pin", changedLabel, changed, false)
    checks.changedMappingRejected = true
    await launchWithPins("revoked-config", [])
    await replay("revoked", originalLabel, saved, false)
    checks.revocationRejected = true
    assert.equal(deniedEgress.length, 0)
    checks.loopbackOnly = true
  } catch (error) {
    problem = (error instanceof Error ? error.stack ?? error.message : String(error))
  } finally {
    try {
      if (host && !host.process.exited()) await host.process.kill()
    } catch (error) { problem ??= String(error) }
    finally {
      provider.stop()
      sources.stop()
      trap.stop(true)
    }
  }
  const summary = { format: "method-recipe-acceptance-v1", evidenceClass: "installed-host-scripted-mechanism",
    passed: problem === undefined, runtime, checks, launches, coldSession, problem, deniedEgress }
  await writeFile(join(options.output, "trace.json"), JSON.stringify({ timeline, provider: provider.requests }, null, 2) + "\n", { flag: "wx" })
  await writeFile(join(options.output, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx" })
  return summary
}

if (import.meta.main) {
  const [host, output, bundle, ...rest] = process.argv.slice(2)
  if (!host || !output || rest.length)
    throw new Error("Usage: bun packages/v2-preview/benchmark/method-recipe-acceptance.ts ABSOLUTE_HOST NEW_ABSOLUTE_OUTPUT [ABSOLUTE_PREVIEW_PACKAGE]")
  const result = await runMethodRecipeAcceptance({ host, output, package: bundle })
  console.log(JSON.stringify(result, null, 2))
  if (!result.passed) process.exitCode = 1
}
