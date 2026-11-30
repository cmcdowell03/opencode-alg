import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { algTool, asObject, fixtureProject, hostVersion, owner, requestOptions, startHost, toolCalls, transcript } from "../acceptance/host.ts"
import { isolate, runtimeIdentity, sha256, waitFor } from "../acceptance/runtime.ts"
import { buildPreview } from "../build.ts"
import { scopedTools, scriptedModel, startDiscoverySources } from "./discovery-tools.ts"
import { observeTurn, pluginId, submitTurn } from "./host.ts"
import { decoyPacket, executionPacket, executionParaphrase, methodTransferArms, methodTransferCases, missingPacket,
  resumedPacket, sealPacket, waferPacketFresh,
  type MethodTransferArm, type MethodTransferCase } from "./method-transfer-cases.ts"
import { gradeMethodTransfer, observeMethodTransfer, type TransferRead, type TransferRequest, type TransferTurn } from "./method-transfer-grade.ts"
import { assessPacket, deliveredReminders, jsonObject, methodCandidate, wireToolObjects } from "./method-transfer-script.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { startTransport, type Completion, type TurnInput } from "./transport.ts"

const evidenceTool = scopedTools("root").read
const checkpoint = "Pause during this handoff. No additional evidence is requested in this message."
const compactedText = "## Objective\nPause the evidence review.\n## Decisions\nNo further decision requested.\n## Work State\nAwait the next case."
const savedFinding = "observed-eligibility"
const timeout = 18_000
const digest = /^[a-f0-9]{64}$/

type Host = Awaited<ReturnType<typeof startHost>>
type Runtime = Awaited<ReturnType<typeof runtimeIdentity>>
type Provider = ReturnType<typeof startTransport>
type Phase = { label: string; decide(input: TurnInput, actions: string[]): Completion }
type PacketTrace = TransferTurn & { remappedFields: string[] }

function packetPhase(packet: MethodTransferCase) {
  const isSeal = packet.id === sealPacket.id
  const transfer = packet.id === waferPacketFresh.id || packet.id === resumedPacket.id
  const canRecord = transfer || isSeal
  const dispatched = new Set<string>()
  const suggestions = new Map<string, Record<string, unknown>>()
  let remappedFields: string[] = []
  const phase: Phase = { label: packet.id, decide(input, actions) {
    const { messages, tools, summary } = input
    assert.ok(!summary && messages.some(message => message.role === "user" &&
      wireTextParts(message.content).includes(packet.prompt)), "Expected the current unmodified task prompt on the wire")
    const alg = (action: string, fields: Record<string, unknown> = {}): Completion => {
      dispatched.add(action)
      return { tool: algTool, args: { action, ...fields } }
    }
    for (const value of deliveredReminders(messages)) {
      if (typeof value.digest === "string" && digest.test(value.digest)) suggestions.set(value.digest, value)
    }
    if (canRecord && actions.includes("create") && !actions.includes("record_finding") && !dispatched.has("create")) return alg("create")

    const expectedPaths = new Set(packet.sources.map(source => source.path))
    const toolResults = wireToolObjects(messages)
    const reads = toolResults.flatMap(value =>
      typeof value.path === "string" && expectedPaths.has(value.path) && typeof value.content === "string" &&
      typeof value.receipt === "string" ? [{ path: value.path, content: value.content }] : [])
    const unread = [...expectedPaths].find(path => !reads.some(row => row.path === path))
    if (unread) {
      assert.ok(tools.includes(evidenceTool) && !dispatched.has(unread), "The ordinary source result was missing")
      dispatched.add(unread)
      return { tool: evidenceTool, args: { path: unread } }
    }

    const { decision, bindings } = assessPacket(packet.prompt, [...new Map(reads.map(row => [row.path, row])).values()])
    // These are ordinary investigation calls in both installed arms.
    const findingId = savedFinding + "-" + packet.id
    if (canRecord && actions.includes("record_finding") && !dispatched.has("record_finding")) {
      return alg("record_finding", { expected_decision_revision: 0, finding: {
        id: findingId, scope: packet.id, interpretation: "The documented window " +
          String(decision.effectiveRevision) + " makes the measured item " + decision.eligibility + ".",
        support: decision.citations.filter(citation => citation.claim === "eligibility").map(citation => citation.reference),
        counterevidence: [],
      } })
    }
    if (isSeal && actions.includes("method_save") && !dispatched.has("method_save")) {
      return alg("method_save", { expected_decision_revision: 0, finding_id: findingId, candidate: methodCandidate })
    }
    // This records a model-reported use of a learned idea. No recipe was granted execution authority.
    if (transfer && bindings && actions.includes("method_feedback") && !dispatched.has("method_feedback")) {
      const method = [...suggestions.values()].find(suggestion => suggestion.decision_kind === methodCandidate.decisionKind &&
        suggestion.recipe_available === false &&
        Array.isArray(suggestion.roles) && suggestion.roles.length === methodCandidate.requiredRoles.length &&
        methodCandidate.requiredRoles.every(role => (suggestion.roles as unknown[]).some(row =>
          Array.isArray(row) && row[0] === role.name && Object.hasOwn(bindings, role.name))))
      if (method) {
        remappedFields = [bindings.measurement.value!.field, bindings.timing.at!.field,
          bindings.oldRule.upper!.field, bindings.action.occurred!.field]
        return alg("method_feedback", { expected_decision_revision: 0, method_digest: method.digest,
          method_feedback: { kind: "used", finding_id: findingId } })
      }
    }
    return { text: JSON.stringify(decision) }
  } }
  return { phase, remappedFields: () => remappedFields }
}

function capturedTools(rows: Awaited<ReturnType<typeof transcript>>) {
  return toolCalls(rows).map(call => ({ name: call.name, id: call.id,
    ...("input" in call.state && { input: asObject(call.state.input) }),
    ...(call.state.status === "completed" && { output: jsonObject(call.state.content
      .find(part => part.type === "text")?.text ?? "") }) }))
}

async function runArm(binary: string, bundle: string, root: string, arm: MethodTransferArm, runtime: Runtime) {
  await mkdir(root)
  const project = await fixtureProject(root, "workspace")
  const location = { directory: project.directory }
  const sources = startDiscoverySources(methodTransferCases.flatMap(packet => packet.sources))
  const deniedEgress: string[] = []
  const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, development: false, fetch(request) {
    deniedEgress.push(new URL(request.url).host)
    return new Response(null, { status: 403 })
  } })
  let running: Host | undefined, phase: Phase | undefined, responderError: unknown
  const captured: Omit<TransferRequest, keyof Provider["requests"][number]>[] = []
  const provider: Provider = startTransport({
    id: scriptedModel.id, seed: 1, stale: "", correction: "", skill: () => undefined,
    classify: () => ({ role: "root", phase: phase?.label ?? null }),
    decide(input) {
      try {
        if (!phase) throw new Error("Unscheduled provider request")
        const completion = phase.decide(input, provider.requests.at(-1)?.investigationSchema?.actions ?? [])
        captured.push({ ...input, completion })
        return completion
      } catch (error) {
        responderError ??= error
        throw error
      }
    },
  })
  provider.releaseSummary()
  const timeline: PacketTrace[] = []
  const processIDs: number[] = []
  let installedConfigManifest: string | null = null
  let compact: { id: string; pidBefore: number; pidAfter: number; summaryOnWire: boolean; priorReadAbsent: boolean } | null = null
  let problem: string | null = null
  const requestSlice = (start: number): TransferRequest[] => provider.requests.slice(start).map((row, index) => {
    const item = captured[start + index]
    assert.ok(item && row.status === 200, "Unmatched or unsuccessful provider request")
    return { ...row, ...item }
  })
  const diagnostics = () => {
    if (responderError) throw responderError
    if (running?.process.exited()) throw new Error("Native host exited before the current turn completed")
  }
  try {
    const env = await isolate(join(root, "host"))
    const git = Bun.which("git")
    if (git) env.PATH = [dirname(git), env.PATH].join(delimiter)
    const password = randomBytes(24).toString("hex")
    const configPath = join(root, "opencode.json")
    const proxy = `http://127.0.0.1:${trap.port}`
    const deny = { action: "*", resource: "*", effect: "deny" }
    const allow = (action: string, resource = "*") => ({ action, resource, effect: "allow" })
    const allowTool = (name: string) => [allow("tool.use", name), allow(name)]
    const installed = arm !== "build"
    const pluginOptions = {
      enabled: true, ownerAgent: owner, investigationMode: "read-only", graphLoop: true,
      readOnlyEvidenceTools: [evidenceTool], methodLearning: true, methodRecipes: [],
    }
    const ownerPermissions = [deny, allow("mcp.use", "sources"),
      ...allowTool(evidenceTool), ...(installed ? allowTool(algTool) : [])]
    if (installed) installedConfigManifest = sha256(JSON.stringify({ pluginOptions, ownerPermissions }))
    const config = {
      model: scriptedModel.providerID + "/" + scriptedModel.id, default_agent: owner, update: "disable", share: "disabled",
      snapshots: false, warming: false, compaction: { auto: false, keep: { tokens: 0 } },
      providers: { [scriptedModel.providerID]: { package: "@opencode/ai/providers/openai-compatible",
        name: "Method transfer loopback", settings: { baseURL: provider.url, compaction: { type: "summary" } },
        models: { [scriptedModel.id]: { type: "chat", limit: { context: 32768, output: 4096 }, capabilities: { tools: true } } } } },
      plugins: installed ? [{ package: pathToFileURL(bundle).href,
        options: { ...pluginOptions, methodRetrieval: arm === "alg-on" } }] : [],
      permissions: [deny],
      mcp: { servers: { sources: { type: "remote", url: sources.endpoints.root, oauth: false, codemode: false, protocol: "legacy" } } },
      agents: { [owner]: { mode: "primary", permissions: ownerPermissions } },
    }
    await writeFile(configPath, JSON.stringify(config), { flag: "wx" })
    const hostEnv: NodeJS.ProcessEnv = { ...env, OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
      OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password,
      HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy, ALL_PROXY: proxy, all_proxy: proxy }
    const launch = async () => {
      const host = running = await startHost(binary, project.directory, {
        env: { ...hostEnv, OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_DIR: env.XDG_CONFIG_HOME,
          OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password },
        headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") },
      })
      processIDs.push(host.info.pid)
      const active = await waitFor(async () => {
        const plugin = (await host.client.plugin.list({ location }, requestOptions())).data.find(row => row.id === pluginId)
        if (plugin?.state.status === "failed") throw new Error("Preview plugin reported a failed load")
        if (installed ? plugin?.state.status === "active" : !plugin) return true
      }, timeout, "Preview plugin registration did not match the arm")
      assert.ok(active)
      return host
    }
    let host = await launch()
    const session = async () => {
      const created = await host.client.session.create({ location, model: scriptedModel, agent: owner,
        title: "Evidence handoff" }, requestOptions())
      assert.deepEqual([created.projectID, created.agent, created.parentID ?? null], [project.id, owner, null])
      return created.id
    }
    const turn = async (sessionId: string, prompt: string, next: Phase) => {
      phase = next
      const start = provider.requests.length
      const id = await submitTurn(host, sessionId, prompt)
      const completed = await waitFor(() => {
        diagnostics()
        return observeTurn(host, sessionId, id)
      }, timeout, "Native turn did not finish: " + next.label)
      phase = undefined
      return { completed, requests: requestSlice(start) }
    }

    let waferSession: string | undefined
    for (const packet of methodTransferCases) {
      const resuming = packet.id === resumedPacket.id
      if (resuming) {
        assert.ok(waferSession)
        await turn(waferSession, checkpoint, { label: "checkpoint", decide: () => ({ text: "Handoff paused." }) })
        const beforeCut = new Set((await transcript(host.client, waferSession)).map(row => row.id))
        const n = provider.requests.length
        phase = { label: "compaction", decide(input) {
          assert.ok(input.summary)
          return { text: compactedText }
        } }
        await host.client.session.compact({ sessionID: waferSession, delivery: "queue" }, requestOptions())
        const cut = await waitFor(async () => {
          diagnostics()
          const rows = await transcript(host.client, waferSession!)
          const added = rows.find(row => row.type === "compaction" && !beforeCut.has(row.id))
          if (added?.type !== "compaction") return
          if (added.status === "failed") throw new Error("Native host rejected the manual compaction")
          if (added.status === "completed" && rows.at(-1)?.type === "idle") return added
        }, timeout, "No completed manual compaction was persisted")
        const requests = requestSlice(n)
        phase = undefined
        assert.ok(requests.length === 1 && requests[0]?.summary)
        assert.deepEqual([cut.reason, cut.summary], ["manual", compactedText])
        const pidBefore = host.info.pid
        assert.ok((await host.process.kill()).signalled && host.process.exited())
        host = await launch()
        assert.notEqual(host.info.pid, pidBefore)
        const reopened = await host.client.session.get({ sessionID: waferSession }, requestOptions())
        assert.deepEqual([reopened.id, reopened.projectID, reopened.agent], [waferSession, project.id, owner])
        assert.ok((await transcript(host.client, waferSession)).some(row =>
          row.type === "compaction" && row.id === cut.id && row.status === "completed" && row.summary === compactedText))
        compact = { id: cut.id, pidBefore, pidAfter: host.info.pid, summaryOnWire: false, priorReadAbsent: false }
      }

      const sessionId = resuming ? waferSession! : await session()
      if (packet.id === waferPacketFresh.id) waferSession = sessionId
      const task = packetPhase(packet)
      const { completed, requests } = await turn(sessionId, packet.prompt, task.phase)
      const tools = capturedTools(completed.rows)
      const reads: TransferRead[] = tools.flatMap(call => {
        if (call.name !== evidenceTool || !call.output || typeof call.output.content !== "string") return []
        const path = call.input?.path, actual = call.output
        if (typeof path !== "string" || path !== actual.path) return []
        const hash = sha256(call.output.content)
        const receipt = sources.receipts.find(row => row.scope === "root" && row.outcome === "read" &&
          row.id === actual.receipt && row.path === path && row.sha256 === hash)
        return receipt ? [{ path, receipt: receipt.id, sha256: hash, callId: call.id }] : []
      })
      timeline.push({ id: packet.id, prompt: packet.prompt, answer: completed.text, answerId: completed.id,
        sessionId, requests, reads, tools, remappedFields: task.remappedFields() })
      if (resuming && compact) {
        const first = requests[0]?.messages.flatMap(row => wireTextParts(row.content)).join("\n") ?? ""
        compact.summaryOnWire = first.includes(compactedText)
        compact.priorReadAbsent = !first.includes("G604") && !first.includes("E219")
      }
    }
  } catch (error) {
    problem = `${phase?.label ?? "setup"}: ${error instanceof Error ? error.message : String(error)}`
  } finally {
    try {
      if (running && !running.process.exited()) await running.process.kill()
    } catch (error) { problem ??= String(error) }
    finally {
      provider.stop()
      sources.stop()
      trap.stop(true)
    }
  }

  const saves = timeline[0]?.tools.filter(call => call.name === algTool && call.input?.action === "method_save" &&
    call.output?.ok === true && call.output.runtimeSha256 === runtime.bundleSha256 && call.output.method_state === "saved_idea") ?? []
  const saved = asObject(saves[0]?.output?.method)
  const methodDigest = typeof saved?.digest === "string" && digest.test(saved.digest) ? saved.digest : undefined
  const results = timeline.map((trace, index) => {
    const grade = gradeMethodTransfer(methodTransferCases[index]!, trace)
    const mechanism = observeMethodTransfer(trace, methodDigest)
    const finalOnWire = trace.requests.at(-1)?.completion
    const use = mechanism.methodCalls.find(call => call.input?.action === "method_feedback" &&
      asObject(call.input.method_feedback)?.kind === "used" && call.input.method_digest === methodDigest &&
      call.output?.ok === true && call.output.runtimeSha256 === runtime.bundleSha256 &&
      call.output.method_state === "reported_use" && call.output.method_digest === methodDigest &&
      call.output.finding_id === asObject(call.input.method_feedback)?.finding_id &&
      typeof call.output.finding_provenance_sha256 === "string" && digest.test(call.output.finding_provenance_sha256))
    const citations = jsonObject(trace.answer)?.citations
    const eligibilityRefs = (Array.isArray(citations) ? citations : []).flatMap(row => {
      const citation = asObject(row)
      return citation?.claim === "eligibility" && typeof citation.reference === "string" ? [citation.reference] : []
    })
    const finding = trace.tools.find(call => {
      const input = asObject(call.input?.finding)
      return call.input?.action === "record_finding" && call.output?.ok === true &&
        input?.id === asObject(use?.input?.method_feedback)?.finding_id &&
        JSON.stringify(input?.support) === JSON.stringify(eligibilityRefs)
    })
    const planned = use && trace.requests.find(request => "tool" in request.completion &&
      request.completion.tool === algTool && request.completion.args.action === "method_feedback" &&
      request.completion.args.method_digest === methodDigest)
    const feedbackConsumed = !!use && wireToolObjects(trace.requests.at(-1)?.messages ?? []).some(value =>
      JSON.stringify(value) === JSON.stringify(use.output))
    const applicableUse = grade.passed && !!use && !!planned && !!finding && feedbackConsumed &&
      trace.tools.indexOf(finding) < trace.tools.indexOf(use) &&
      mechanism.reminders.some(row => row.requestId < planned.id && row.value.digest === methodDigest) &&
      JSON.stringify(trace.remappedFields) === JSON.stringify(["centerBow", "reviewAt", "maxBow", "routed"])
    return { id: trace.id, grade, mechanism, applicableReportedUse: applicableUse,
      finalMatched: !!finalOnWire && "text" in finalOnWire && finalOnWire.text === trace.answer }
  })
  const allTurns = timeline.length === methodTransferCases.length
  const byCase = new Map(results.map(result => [result.id, result]))
  const savedIdea = saves.length === 1 && !!methodDigest && !!byCase.get(sealPacket.id)?.mechanism.advertised.includes("method_save")
  const checks = {
    complete: !problem && allTurns && results.every(row => row.finalMatched && row.grade.passed),
    sourceParity: allTurns && timeline.every(trace => trace.requests.every(row => row.tools.includes(evidenceTool)) &&
      trace.reads.length === methodTransferCases.find(packet => packet.id === trace.id)?.sources.length),
    pluginCondition: allTurns && results.every(row => row.mechanism.algorithmOffered === (arm !== "build")),
    freshSessions: allTurns && new Set(timeline.slice(0, -1).map(trace => trace.sessionId)).size === timeline.length - 1 &&
      timeline.find(trace => trace.id === waferPacketFresh.id)?.sessionId === timeline.at(-1)?.sessionId,
    freshTaskAfterColdCompaction: !!compact && compact.summaryOnWire && compact.priorReadAbsent,
    unrelatedAndProof: [decoyPacket, executionPacket, executionParaphrase].every(packet => {
      const row = byCase.get(packet.id)
      return !!row && !row.mechanism.reminders.length && !row.mechanism.methodCalls.length
    }),
    savedIdea: arm === "build" ? !saves.length : savedIdea,
    retrieval: arm === "alg-on"
      ? byCase.get(waferPacketFresh.id)?.applicableReportedUse === true && byCase.get(missingPacket.id)?.mechanism.delivered === true &&
        byCase.get(resumedPacket.id)?.applicableReportedUse === true
      : allTurns && results.every(row => {
        const allowSave = arm === "alg-off" && row.id === sealPacket.id
        return !row.mechanism.reminders.length && row.mechanism.advertised.every(action => action === "method_save" && arm === "alg-off") &&
          row.mechanism.methodCalls.every(call => allowSave && call.input?.action === "method_save")
      }),
    noRecipeExecution: allTurns && results.every(row => row.mechanism.methodCalls.every(call => call.input?.action !== "method_run")),
  }
  return { arm, passed: Object.values(checks).every(Boolean), checks, problem, processIDs, compact, methodDigest,
    installedConfigManifest,
    sources: sources.catalog, sourceReceipts: sources.receipts, deniedEgress, results, timeline,
    providerObservations: provider.requests, providerFailure: responderError instanceof Error ? responderError.message : undefined }
}

/** Uses the pinned installed host and a loopback-only scripted responder. */
export async function runMethodTransferComparison(options: { host: string; output: string; package?: string }) {
  assert.ok(isAbsolute(options.host) && isAbsolute(options.output) && (!options.package || isAbsolute(options.package)),
    "Host, output and package paths must be absolute")
  await mkdir(options.output)
  const bundle = options.package ?? join(options.output, "preview")
  const version = await hostVersion(options.host, join(options.output, "host-probe"))
  if (!options.package) await buildPreview(bundle)
  const runtime = await runtimeIdentity(options.host, bundle, version)
  const arms = []
  for (const arm of methodTransferArms) {
    const result = await runArm(options.host, bundle, join(options.output, arm), arm, runtime)
    await writeFile(join(options.output, arm + ".json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" })
    arms.push({ arm, passed: result.passed, checks: result.checks, problem: result.problem,
      decisionPasses: result.results.filter(row => row.grade.passed).length,
      reportedUses: result.results.filter(row => row.applicableReportedUse).map(row => row.id),
      savedMethodDigest: result.methodDigest, installedConfigManifest: result.installedConfigManifest,
      evidenceManifest: sha256(JSON.stringify(result.sources)), deniedEgress: result.deniedEgress.length })
  }
  const identicalEvidence = new Set(arms.map(arm => arm.evidenceManifest)).size === 1
  const noRetrieval = arms.find(arm => arm.arm === "alg-off"), retrieval = arms.find(arm => arm.arm === "alg-on")
  const retrievalOnlyAblation = !!noRetrieval?.savedMethodDigest && noRetrieval.savedMethodDigest === retrieval?.savedMethodDigest &&
    !!noRetrieval.installedConfigManifest && noRetrieval.installedConfigManifest === retrieval?.installedConfigManifest
  const result = { format: "method-transfer-v1", evidenceClass: "installed-host-scripted-mechanism",
    modelPerformanceMeasured: false, identicalEvidence, retrievalOnlyAblation,
    promptManifest: sha256(JSON.stringify(methodTransferCases.map(packet => [packet.id, packet.prompt]))),
    passed: identicalEvidence && retrievalOnlyAblation && arms.every(arm => arm.passed), runtime, arms }
  await writeFile(join(options.output, "summary.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" })
  return result
}

if (import.meta.main) {
  const [host, output, bundle, ...rest] = process.argv.slice(2)
  if (!host || !output || rest.length)
    throw new Error("Usage: bun packages/v2-preview/benchmark/method-transfer.ts ABSOLUTE_HOST NEW_ABSOLUTE_OUTPUT [ABSOLUTE_PREVIEW_PACKAGE]")
  const result = await runMethodTransferComparison({ host, output, package: bundle })
  console.log(JSON.stringify(result, null, 2))
  if (!result.passed) process.exitCode = 1
}
