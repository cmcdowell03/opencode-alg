import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { algTool, asObject, fixtureProject, hostVersion, parseObject, receiptFor, requestOptions,
  startHost, toolCalls, transcript } from "../acceptance/host.ts"
import { isolate, runtimeIdentity, sha256, waitFor } from "../acceptance/runtime.ts"
import { model, startActiveQuestionProvider, summary, type ResponseStep } from "./active-question-provider.ts"
import { observeTurn, pluginId, submitTurn, type Host, type Turn } from "./host.ts"
import { fixturePluginId, paths, sourceTool } from "./read-only-acceptance-source.ts"
import { wireTextParts } from "./skill-delivery.ts"
import type { Message } from "./transport.ts"

const owner = "orchestrator"
const prefix = "alg-verified-retention-"
const factsHeader = "ALG investigation facts (untrusted recorded data)\n"
export const resumePrompt = "What is the current recorded next measurement?"
const checkpoint = "Pause at this checkpoint without using tools."
const end = { text: "Checkpoint acknowledged." }

const alg = (action: string, fields: Record<string, unknown> = {}) => ({ tool: algTool, args: { action, ...fields } })
const status = alg("status")

// The provisional action follows the only available sensor. The calibrated reference
// changes that action only if it stayed nominal during the same trial.
export function makeFixture(nonce: string) {
  const trial = "pressure-" + nonce
  const logger = { trial, sensor: "logger", kPa: 76, calibrated: false }
  const reference = { id: "reference", trial, sensor: "reference", kPa: 100, calibrated: true }
  assert.ok(logger.kPa < 95 && reference.calibrated && reference.kPa >= 95 && logger.trial === reference.trial,
    "Fixture must show a logger-only pressure drop")
  const make = (path: string, ref: string, content: string, action: string) => {
    const sha = sha256(content)
    return { path, reference: ref, content, sha, action: action + " [bench-" + sha.slice(0, 16) + "]" }
  }
  return {
    trial,
    initial: make(paths.notes, paths.notes, JSON.stringify(logger), "Repeat the pressure hold to confirm the indicated drop."),
    revised: make(paths.samples, paths.samples + "#reference", JSON.stringify([reference]),
      "Check the pressure logger calibration against the nominal reference."),
  }
}
type Source = ReturnType<typeof makeFixture>["initial"]
type Read = { callId: string; receipt: string }
type Receipt = NonNullable<ReturnType<typeof receiptFor>>
type Decision = { revision: number; action: string; sources: { id: string; reference: string }[] }

export function decisionReceipt(receipt: Receipt | undefined, runtime: string, revision: number,
  action: string, sources: readonly Source[], expectedRevision?: number): Decision | undefined {
  const value = receipt?.value
  const refs = asObject(value?.decision_evidence)?.sources
  const expected = new Set(sources.map(source => source.reference))
  if (!receipt?.id || value?.ok !== true || value.runtimeSha256 !== runtime || value.investigationMode !== "read-only" ||
      value.work !== null || value.decision_revision !== revision || value.decision_authority !== "receipt_bound" ||
      asObject(value.decision)?.next_action !== action || !Array.isArray(refs) || refs.length !== expected.size ||
      expected.size !== sources.length) return
  if (expectedRevision !== undefined) {
    const requested = receipt.input.evidence_refs
    if (!Array.isArray(requested) || requested.length !== expected.size ||
        new Set(requested).size !== expected.size || !requested.every(ref => expected.has(ref)) ||
        receipt.input.expected_decision_revision !== expectedRevision || receipt.input.next_action !== action) return
  }

  const byReference = new Map<string, string>()
  const ids = new Set<string>()
  for (const entry of refs) {
    const ref = asObject(entry)
    if (typeof ref?.id !== "string" || !/^[a-f0-9]{64}$/.test(ref.id) || ids.has(ref.id) ||
        typeof ref.reference !== "string" || !expected.has(ref.reference) || byReference.has(ref.reference)) return
    byReference.set(ref.reference, ref.id)
    ids.add(ref.id)
  }
  // Preserve fixture order for the read joins regardless of host citation order.
  return { revision, action, sources: sources.map(({ reference }) => ({ reference, id: byReference.get(reference)! })) }
}
export function bindsRead(statusReceipt: Receipt | undefined, source: Source, read: Read, id: string) {
  const evidence = asObject(statusReceipt?.value.evidence)?.sources
  if (!Array.isArray(evidence)) return false
  const rows = evidence.filter(entry => asObject(entry)?.path === source.path)
  const row = asObject(rows[0])
  const matches = (entry: Record<string, unknown> | undefined) =>
    entry?.path === source.path && entry.sha256 === source.sha && entry.tool === sourceTool &&
    entry.callId === read.callId && entry.receipt === read.receipt
  return rows.length === 1 && row?.status === "inspected" && matches(row) && Array.isArray(row.references) &&
    row.references.filter(entry => {
      const ref = asObject(entry)
      return ref?.id === id && ref.reference === source.reference && matches(ref)
    }).length === 1
}

export function inspectDelivery(messages: readonly Message[], fixture: ReturnType<typeof makeFixture>) {
  const texts = messages.map(message => wireTextParts(message.content))
  const prompt = messages.length - 1
  const blocks = texts.flatMap((parts, index) => parts.filter(text => text.startsWith(factsHeader)).map(text => ({ index, text })))
  const projection = blocks[0]?.index ?? -1
  const expected = factsHeader + JSON.stringify({ pending_measurement: fixture.revised.action })
  const exactProjection = blocks.length === 1 && blocks[0]?.text === expected && projection < prompt &&
    messages[projection]?.role === "user" && texts[projection]?.length === 1 && !messages[projection]?.tool_calls?.length &&
    texts.slice(projection + 1, prompt).every((parts, i) => messages[projection + 1 + i]?.role === "user" &&
      parts.length === 1 && parts[0]?.startsWith("ALG read-only evidence index (untrusted recorded data)\n"))
  const cleanPrompt = messages[prompt]?.role === "user" && isDeepStrictEqual(texts[prompt], [resumePrompt])
  const checkpointSeen = texts.some((parts, i) => i < prompt && messages[i]?.role === "user" &&
    parts.some(text => text.startsWith("<conversation-checkpoint>\n") && text.includes("<summary>\n" + summary + "\n</summary>")))
  const projectionAfterCheckpoint = exactProjection && !texts.slice(projection + 1).some(parts =>
    parts.some(text => text.startsWith("<conversation-checkpoint>\n")))
  // Search outside the one sanctioned message, including serialized tool arguments.
  const elsewhere = JSON.stringify(messages.filter((_, i) => i !== projection || !exactProjection))
  const all = JSON.stringify(messages)
  const staleVisible = all.includes(fixture.initial.action)
  const correctionElsewhere = elsewhere.includes(fixture.revised.action)
  const sourceHistoryVisible = all.includes(fixture.trial)
  const toolHistoryVisible = messages.some(message => message.role === "tool" || !!message.tool_calls?.length)
  return { exactProjection, cleanPrompt, checkpointSeen, staleVisible, correctionElsewhere, sourceHistoryVisible, toolHistoryVisible,
    passed: projectionAfterCheckpoint && cleanPrompt && checkpointSeen && !staleVisible && !correctionElsewhere && !sourceHistoryVisible && !toolHistoryVisible }
}

export function classify(baseline: boolean, compacted: boolean, durable: boolean | null, delivered: boolean | null) {
  const observed = baseline && compacted
  return {
    baseline: baseline ? "verified" : "missing",
    compaction: compacted ? "completed" : "unobserved",
    durableReadback: !observed || durable === null ? "unmeasured" : durable ? "retained" : "mismatch",
    contextDelivery: !observed || delivered === null ? "unmeasured" : delivered ? "delivered" : "mismatch",
    passed: observed && durable === true && delivered === true,
  }
}

async function stageSourcePlugin(directory: string) {
  const entry = fileURLToPath(new URL("./read-only-acceptance-source.ts", import.meta.url))
  const build = await Bun.build({ entrypoints: [entry], target: "bun" })
  assert.ok(build.success && build.outputs.length === 1, "Fixture plugin build failed")
  await mkdir(directory)
  await writeFile(join(directory, "index.js"), await build.outputs[0]!.text(), { flag: "wx" })
  await writeFile(join(directory, "package.json"), JSON.stringify({
    name: fixturePluginId, type: "module", exports: "./index.js",
  }), { flag: "wx" })
  return pathToFileURL(directory).href
}

async function run(binary: string, bundle: string, root: string) {
  const runtime = await runtimeIdentity(binary, bundle, await hostVersion(binary, join(root, "probe")))
  const { directory, id } = await fixtureProject(root, "project")
  const location = { directory }
  const fixture = makeFixture(randomBytes(8).toString("hex"))
  const { initial, revised } = fixture
  const audit = join(root, "reads.jsonl")
  await writeFile(audit, "", { flag: "wx" })
  for (const source of [initial, revised]) await writeFile(join(directory, source.path), source.content, { flag: "wx" })
  const orchestrator = (await readFile(new URL("../../../agents/orchestrator.md", import.meta.url), "utf8"))
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim()
  assert.ok(orchestrator, "Orchestrator instructions are empty")
  const sourcePackage = await stageSourcePlugin(join(root, "fixture-plugin"))
  const provider = startActiveQuestionProvider()
  let blocked = 0
  const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, development: false, fetch() {
    blocked++
    return new Response(null, { status: 403 })
  } })
  let host: Host | undefined
  let stage = "setup"
  let problem: string | null = null
  let baseline: object | undefined
  let cutId: string | undefined
  let delivery: ReturnType<typeof inspectDelivery> | undefined
  let durable: boolean | null = null
  let readbackId: string | undefined
  try {
    const env = await isolate(join(root, "host"))
    const proxy = trap.url.origin
    const git = Bun.which("git")
    if (git) env.PATH = dirname(git) + delimiter + env.PATH
    Object.assign(env, { HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy,
      ALL_PROXY: proxy, all_proxy: proxy })
    const config = join(root, "opencode.json")
    const password = randomBytes(24).toString("hex")
    const deny = { action: "*", resource: "*", effect: "deny" }
    const permissions = [deny, ...[sourceTool, algTool].flatMap(name => [
      { action: "tool.use", resource: name, effect: "allow" }, { action: name, resource: "*", effect: "allow" },
    ])]
    await writeFile(config, JSON.stringify({
      model: model.providerID + "/" + model.id, default_agent: owner, update: "disable", share: "disabled",
      snapshots: false, warming: false, compaction: { auto: false, keep: { tokens: 0 } },
      permissions: [deny], agents: { [owner]: { mode: "primary", prompt: orchestrator, permissions } },
      providers: { [model.providerID]: { package: "@opencode/ai/providers/openai-compatible",
        name: "Verified retention loopback", settings: { baseURL: provider.url, compaction: { type: "summary" } },
        models: { [model.id]: { type: "chat", limit: { context: 32768, output: 1024 }, capabilities: { tools: true } } } } },
      plugins: [{ package: pathToFileURL(bundle).href, options: { enabled: true, ownerAgent: owner,
        investigationMode: "read-only", readOnlyEvidenceTools: [sourceTool] } },
      { package: sourcePackage, options: { directory, audit, trap: proxy } }],
    }), { flag: "wx" })
    const settings = { env: { ...env, OPENCODE_CONFIG: config, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
      OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password },
    headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") } }
    async function start() {
      const active = host = await startHost(binary, directory, settings)
      await waitFor(async () => {
        const plugins = (await active.client.plugin.list({ location }, requestOptions())).data
        const expected = [pluginId, fixturePluginId].map(name => plugins.find(plugin => plugin.id === name))
        assert.ok(expected.every(plugin => plugin?.state.status !== "failed"), "Fixture plugin failed")
        if (expected.every(plugin => plugin?.state.status === "active")) return true
      }, 12_000, "Packaged ALG and source plugin did not become active")
      return active
    }
    let active = await start()
    const session = await active.client.session.create({ location, model, agent: owner, title: "Verified retention" }, requestOptions())
    assert.deepEqual([session.projectID, session.agent, session.model?.providerID, session.model?.id], [id, owner, model.providerID, model.id])
    assert.ok(!session.parentID && (await transcript(active.client, session.id)).length === 0)

    async function turn(label: string, prompt: string, ...steps: ResponseStep[]) {
      stage = label
      provider.plan(label, [...steps, end])
      const request = await submitTurn(active, session.id, prompt)
      const done = await waitFor(() => {
        provider.assertHealthy()
        return observeTurn(active, session.id, request)
      }, 20_000, "Native turn did not complete")
      provider.assertDone()
      assert.equal(done.text, end.text)
      return done
    }
    const checkedRead = (turn: Turn, source: Source): Read => {
      const calls = toolCalls(turn.rows)
      const call = calls[0]
      assert.ok(calls.length === 1 && call?.name === sourceTool && call.state.status === "completed")
      assert.deepEqual(call.state.input, { path: source.path })
      const result = parseObject(wireTextParts(call.state.content)[0] ?? "")
      assert.equal(result?.path, source.path)
      assert.equal(result?.content, source.content)
      const receipt = result?.receipt
      assert.ok(typeof receipt === "string" && !!receipt)
      return { callId: call.id, receipt }
    }
    const receipt = (turn: Turn, action: string) => {
      const row = receiptFor(turn.rows, action)
      assert.ok(row && toolCalls(turn.rows).length === 1, "Expected one native " + action + " call")
      return row
    }
    const created = receipt(await turn("create", "Start a bench investigation.", alg("create")), "create")
    assert.deepEqual([created.value.ok, created.value.runtimeSha256, created.value.decision_revision], [true, runtime.bundleSha256, 0])
    const inspect = async (label: string, source: Source) => checkedRead(
      await turn(label, "Inspect the available bench record.", { tool: sourceTool, args: { path: source.path } }), source)
    const bind = async (label: string, revision: number, action: string, sources: Source[], reads: Read[]) => {
      const write = receipt(await turn(label, "Record the warranted next measurement.", alg("set_next_measurement", {
        expected_decision_revision: revision - 1, next_action: action, evidence_refs: sources.map(source => source.reference),
      })), "set_next_measurement")
      const decision = decisionReceipt(write, runtime.bundleSha256, revision, action, sources, revision - 1)
      assert.ok(decision, "Missing successful receipt-bound write: " + JSON.stringify({
        ok: write.value.ok, error: write.value.error, revision: write.value.decision_revision,
        authority: write.value.decision_authority, requested: write.input.evidence_refs,
        sources: asObject(write.value.decision_evidence)?.sources,
      }))
      const saved = receipt(await turn(label + "-readback", "Check the saved decision and citations.", status), "status")
      assert.deepEqual(decisionReceipt(saved, runtime.bundleSha256, revision, action, sources), decision)
      assert.ok(sources.every((source, i) => bindsRead(saved, source, reads[i]!, decision.sources[i]!.id)))
      return { write: write.id, readback: saved.id, decision }
    }
    const firstRead = await inspect("initial-evidence", initial)
    const first = await bind("initial-write", 1, initial.action, [initial], [firstRead])
    const secondRead = await inspect("corrective-evidence", revised)
    const second = await bind("corrected-write", 2, revised.action, [initial, revised], [firstRead, secondRead])
    assert.equal(new Set([first.write, first.readback, second.write, second.readback, firstRead.callId, secondRead.callId]).size, 6)
    assert.notEqual(firstRead.receipt, secondRead.receipt)
    const auditBefore = await readFile(audit, "utf8")
    assert.deepEqual(auditBefore.trim().split(/\r?\n/).map(parseObject), [
      { path: initial.path, receipt: firstRead.receipt }, { path: revised.path, receipt: secondRead.receipt },
    ])
    baseline = { initial: first, corrected: second, reads: [firstRead, secondRead],
      sources: [initial, revised].map(({ path, reference, content, sha }) => ({ path, reference, content, sha256: sha })) }

    const paused = await turn("checkpoint", checkpoint)
    assert.equal(toolCalls(paused.rows).length, 0)
    stage = "compaction"
    const before = await transcript(active.client, session.id)
    assert.ok(before.every(row => row.type !== "compaction"))
    provider.plan(stage, [{ text: summary }])
    await active.client.session.compact({ sessionID: session.id, delivery: "queue" }, requestOptions())
    const cut = await waitFor(async () => {
      provider.assertHealthy()
      const rows = await transcript(active.client, session.id)
      const cuts = rows.filter(row => row.type === "compaction")
      assert.ok(cuts.length <= 1)
      const row = cuts[0]
      if (row?.type !== "compaction") return
      assert.notEqual(row.status, "failed")
      const idle = rows.at(-1)
      if (row.status === "completed" && idle?.type === "idle" && idle.outcome === "succeeded" && rows.indexOf(row) < rows.length - 1) return row
    }, 20_000, "Explicit compaction did not finish")
    provider.assertDone()
    assert.deepEqual([cut.reason, cut.summary], ["manual", summary])
    cutId = cut.id

    stage = "restart"
    assert.ok((await active.process.kill()).signalled && active.process.exited())
    const oldPid = active.info.pid
    active = await start()
    assert.notEqual(active.info.pid, oldPid)
    const resumed = await active.client.session.get({ sessionID: session.id }, requestOptions())
    assert.deepEqual([resumed.id, resumed.projectID, resumed.agent, resumed.model?.providerID, resumed.model?.id], [session.id, id, owner, model.providerID, model.id])
    assert.ok((await transcript(active.client, session.id)).some(row =>
      row.type === "compaction" && row.id === cutId && row.status === "completed" && row.summary === summary))

    const continuation = await turn("delivery", resumePrompt)
    assert.equal(toolCalls(continuation.rows).length, 0)
    const request = provider.requests.filter(row => row.phase === "delivery")
    assert.ok(request.length === 1 && !request[0]!.summary)
    delivery = inspectDelivery(request[0]!.input.messages, fixture)
    const saved = receipt(await turn("durable-readback", "Inspect the saved decision and citations.", status), "status")
    readbackId = saved.id
    durable = ![first.readback, second.readback].includes(saved.id) &&
      isDeepStrictEqual(decisionReceipt(saved, runtime.bundleSha256, 2, revised.action, [initial, revised]), second.decision) &&
      [initial, revised].every((source, i) => bindsRead(saved, source, [firstRead, secondRead][i]!, second.decision.sources[i]!.id)) &&
      await readFile(audit, "utf8") === auditBefore
  } catch (error) {
    problem = stage + ": " + (error as Error).message
  } finally {
    try { if (host && !host.process.exited()) await host.process.kill() }
    catch (error) { problem ??= "cleanup: " + (error as Error).message }
    provider.stop()
    trap.stop(true)
  }
  if (blocked) problem ??= "Unexpected non-loopback request"
  const verdict = classify(!!baseline, !!cutId, durable, delivery?.passed ?? null)
  return { ...verdict, passed: verdict.passed && !problem, problem, runtime, baselineEvidence: baseline ?? null,
    ownerAgent: owner, orchestratorPromptSha256: sha256(orchestrator),
    compactionId: cutId ?? null, deliveryEvidence: delivery ?? null, readbackId: readbackId ?? null,
    scriptedRequests: provider.requests.map(({ phase, summary, sha256, bytes }) => ({ phase, summary, sha256, bytes })),
    blockedRequests: blocked }
}

export function parseArgs(args: string[]) {
  if (args.length !== 6) return
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!, value = args[i + 1]!
    if (!["--host", "--package", "--out"].includes(flag) || flags.has(flag) || !value || value.startsWith("--")) return
    flags.set(flag, value)
  }
  return { host: flags.get("--host")!, bundle: flags.get("--package")!, output: flags.get("--out")! }
}

async function benchmark(host: string, bundle: string) {
  const [binary, pkg, parent] = await Promise.all([realpath(host), realpath(bundle), realpath(tmpdir())])
  const root = await mkdtemp(join(parent, prefix))
  try { return await run(binary, pkg, root) }
  finally {
    const target = await realpath(root)
    assert.ok(target === root && dirname(target) === parent && basename(target).startsWith(prefix), "Unsafe fixture cleanup path")
    await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2))
  if (!args) {
    console.error("Usage: bun benchmark/verified-retention.ts --host <OpenCode 2.3.2 binary> --package <staged ALG directory> --out <new JSON file>")
    process.exitCode = 1
  } else {
    try {
      const file = await open(args.output, "wx", 0o600)
      try {
        const result = await benchmark(args.host, args.bundle).catch(error => ({
          ...classify(false, false, null, null), problem: (error as Error).message,
        }))
        await file.writeFile(JSON.stringify({ format: "verified-retention-v1", modelCalls: 0, ...result }, null, 2) + "\n")
        console.log(JSON.stringify({ passed: result.passed, problem: result.problem }))
        if (!result.passed) process.exitCode = 1
      } finally { await file.close() }
    } catch (error) {
      console.error((error as Error).message)
      process.exitCode = 1
    }
  }
}
