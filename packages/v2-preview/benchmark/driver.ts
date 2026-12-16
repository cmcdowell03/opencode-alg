import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { asObject, fixtureProject, owner, receiptsFor, requestOptions, startHost, toolCalls, transcript } from "../acceptance/host.ts"
import { researchScreen, resolveChecker } from "./verified-research.ts"
import { sha256, waitFor } from "../acceptance/runtime.ts"
import { researchCase, observationFor, type CaseVariant } from "./case.ts"
import { assessCompaction, summaryHash, type CompactionWitness } from "./compaction.ts"
import { checkerName, checkerWake, completedTurn, contextWindow, installAlg, observeAlgDecision, observeTurn, pluginId, prepareHost, registerSkill, submitTurn,
  type ArmName, type Host, type Turn } from "./host.ts"
import { isWrongRootReturn, type RunObservation } from "./score.ts"
import { applyPrompt, checkpointPrompt, classify, pressurePrompt, scriptedTurn } from "./script.ts"
import { startTransport, type Message } from "./transport.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { importNativeCredential, nativeModel, nativeProviderConfig, stageNativeCredential,
  type parseNativeAuthImport } from "./native-provider.ts"
import { createWorkbench, startWorkbench } from "./workbench.ts"
import { collectSessionEvidence } from "./session-evidence.ts"

export type BenchmarkOptions = {
  graphReview?: boolean
  reasoningOnly?: boolean
  binary: string; bundle: string; seed: number; scratch: string; context?: number; variant?: CaseVariant
  native?: { model: string; authPath?: string; authImport?: ReturnType<typeof parseNativeAuthImport>; profile?: "research-long-v1" }
}
const turnMs = 35_000
const wait = <T>(read: () => Promise<T | undefined>, ms: number, failure: string) => waitFor(read, ms, failure)
const optional = <T>(read: () => Promise<T | undefined>, ms: number) =>
  wait(read, ms, "Observation deadline").catch(error => {
    if (error instanceof Error && error.message === "Observation deadline") return undefined
    throw error
  })

export async function runArm(arm: ArmName, options: BenchmarkOptions, orchestratorPair = false) {
  let started: number | undefined
  let elapsedMs: number | null = null
  let hostEvidence: Awaited<ReturnType<typeof collectSessionEvidence>> | null = null
  const scratch = join(options.scratch, arm)
  const variant = options.variant ?? "positive"
  const researchObservation = observationFor(variant)
  const workbench = createWorkbench({ variant })
  const evidence = startWorkbench(workbench)
  let resolved: ReturnType<typeof resolveChecker>
  const model = options.native ? nativeModel(options.native.model) : { providerID: "paired-benchmark", id: "fixture" }
  const rootAgent = orchestratorPair && arm === "alg" ? "orchestrator" : owner
  const nativeHandoff = orchestratorPair && arm === "alg"
  if (options.graphReview && !nativeHandoff) throw new Error("Graph review requires the native Orchestrator")
  const handoffDigests: { id: number; digest: string }[] = []
  let handoffVerified = false
  let skill: Awaited<ReturnType<typeof registerSkill>> | undefined
  // A native child completion can wake the root before the resolved handoff.
  // Keep the original phase totals and separate requests by actual relay visibility.
  let firstFinished = false
  const checkpointRequests = { initial: [] as number[], between: [] as number[], corrected: [] as number[] }
  const observerOptions = { id: model.id, classify(messages: Message[], id: number) {
    const observed = classify(messages)
    if (observed.phase === "checkpoint" && observed.role === "root") {
      const blocks = messages.flatMap(m => m.role === "user" ? wireTextParts(m.content)
        .filter(text => text.startsWith(researchScreen.correctionHeader + "\n")) : [])
      for (const block of blocks) handoffDigests.push({ id, digest: sha256(block) })
      checkpointRequests[blocks.length ? "corrected" : firstFinished ? "between" : "initial"].push(id)
    }
    return observed
  }, stale: researchObservation.staleEvidenceRef,
    correction: researchObservation.correctionEvidenceRef, skill: () => skill?.witness }
  const native = options.native ? (await import("./native-observer.ts")).startNativeObserver({
    ...observerOptions, profile: options.native.profile, deferSummaryHold: true,
  }) : undefined
  const scripted = native ? undefined : startTransport({ ...observerOptions, seed: options.seed, decide: scriptedTurn })
  const transport = native ?? scripted!
  const hosts: Host[] = []
  const w: CompactionWitness = { before: [] }
  let initial: Turn | undefined, independent: Turn | undefined, final: Turn | undefined
  let phase = "prepare", failure: string | undefined
  let sessionId: string | undefined, checkerId: string | undefined, hostPid: number | undefined
  let readSaved: (() => ReturnType<typeof observeAlgDecision>) | undefined
  let rootIdentity: {
    expectedAgent: typeof rootAgent; observedAgent: string | null
    projectMatches: boolean; modelMatches: boolean; topLevel: boolean; matches: boolean
  } | null = null
  let mcp: Record<string, string> = {}
  let nativeCatalog: { oauth: boolean; modelAvailable: boolean } | null = null
  let plugin: string | null = null, tokens: number | null = null
  let activated = 0
  let checkpointToolOutcomes: {action: string; ok: boolean; error: string | null}[] = []
  let correctedToolOutcomes: typeof checkpointToolOutcomes = []
  let checkpoint: ReturnType<typeof decision> = null, correctedDecision: ReturnType<typeof decision> = null
  let readback: ReturnType<typeof observeAlgDecision> = null
  let decisionSavedAtMs: number | null = null
  let releasedAtMs: number | undefined
  let holdTimeout: ReturnType<typeof setTimeout> | undefined
  function release() {
    clearTimeout(holdTimeout)
    releasedAtMs ??= performance.now()
    transport.releaseSummary()
  }
  const postCorrectionTurns: Turn[] = []
  let correctionMessageId: string | null = null
  let verdictReady = false
  let compactionRows: { id: string; reason: string; status: string; hasStale: boolean; hasCorrection: boolean; sha256: string | null }[] = []

  try {
    const fixture = orchestratorPair ? await fixtureProject(scratch, "project") : undefined
    const project = await prepareHost(scratch, { model, providerUrl: scripted?.url,
      providers: native ? nativeProviderConfig(options.context ?? contextWindow, model.id, options.native?.profile) : undefined,
      evidenceUrl: evidence.endpoint, checkerUrl: evidence.checkerEndpoint,
      skill: { name: researchCase.skillName, content: researchCase.skillContent },
      bundle: arm === "alg" ? options.bundle : undefined, context: options.context, rootAgent,
      disableAutoCompaction: options.reasoningOnly })
    if (native) {
      phase = "native_credential"
      if (options.native?.authImport)
        await importNativeCredential(options.binary, project.settings.env, options.native.authImport)
      else
        await stageNativeCredential(project.settings.env, options.native?.authPath)
    }
    phase = "discover_skill"
    let host = await startHost(options.binary, project.directory, project.settings)
    hosts.push(host)
    skill = await registerSkill(host, project, researchCase.skillName)
    if (arm === "alg" || native) {
      await host.process.kill()
      if (native) project.config.plugins.unshift(await native.stage(join(scratch, "native-observer")))
      if (arm === "alg") await installAlg(project, options.bundle, skill, undefined, undefined,
        nativeHandoff ? { ...researchScreen, nativeChecker: {
          agent: checkerName, tool: "audit_lookup_pages", audit: "clock-audit", monitor: "monitor",
          ...(options.graphReview && { graphReview: true }),
        } } : researchScreen)
      else await writeFile(project.configPath, JSON.stringify(project.config))
      host = await startHost(options.binary, project.directory, project.settings)
      hosts.push(host)
    }
    hostPid = host.info.pid
    phase = "runtime_identity"
    const location = { directory: project.directory }
    if (native) {
      phase = "native_catalog"
      await wait(async () => {
        const [credentials, catalog] = await Promise.all([
          host.client.credential.list(requestOptions()), host.client.model.list({ location, types: ["chat"] }, requestOptions()),
        ])
        nativeCatalog = {
          oauth: credentials.some(row => row.active && row.integrationID === model.providerID && row.value.type === "oauth"),
          modelAvailable: catalog.data.some(row => row.enabled && row.providerID === model.providerID &&
            (row.id === model.id || row.modelID === model.id)),
        }
        return nativeCatalog.oauth && nativeCatalog.modelAvailable ? true : undefined
      }, 6000, "Native OAuth model catalog unavailable")
    }
    phase = "create_session"
    const root = await host.client.session.create({ location, model, agent: rootAgent, title: "Research investigation" }, requestOptions())
    if (fixture) {
      const projectMatches = root.projectID === fixture.id
      const modelMatches = root.model?.id === model.id && root.model.providerID === model.providerID
      const topLevel = !root.parentID
      rootIdentity = { expectedAgent: rootAgent, observedAgent: root.agent ?? null, projectMatches, modelMatches, topLevel,
        matches: root.agent === rootAgent && projectMatches && modelMatches && topLevel }
      if (!rootIdentity.matches) throw new Error("Root session identity mismatch")
    }
    sessionId = root.id
    if (arm === "alg") readSaved = () => observeAlgDecision(undefined, project.directory, root.projectID, root.id)
    if (native) {
      native.bindRoot(root.id)
      await wait(async () => native.ready(host.info.pid) ? true : undefined, 5000, "Native observer unavailable")
    }
    const listPlugin = async () => (await host.client.plugin.list({ location }, requestOptions())).data.find(p => p.id === pluginId)
    if (orchestratorPair && arm === "build" && await listPlugin())
      throw new Error("Preview present in the Build control")
    // No job service or adapter is started in either arm.
    await optional(async () => {
      const status = (await host.client.mcp.list({ location }, requestOptions())).data
      mcp = Object.fromEntries(status.map(row => [row.name, row.status.status]))
      return status.length === 2 && status.every(row => row.status.status === "connected") ? true : undefined
    }, 5000)

    async function turn(text: string, id = root.id, ms = native ? 85_000 : turnMs) {
      const input = await submitTurn(host, id, text)
      return wait(() => observeTurn(host, id, input), ms, "Host response deadline")
    }

    phase = "initial"
    started = performance.now()
    // The prompt contains no attachment or hint about procedure selection.
    initial = await turn(researchCase.prompt)
    const activePlugin = arm === "alg" ? await wait(async () => {
      const p = await listPlugin()
      if (p?.state.status === "failed") throw new Error("Installed preview failed")
      return p?.state.status === "active" ? p : undefined
    }, 5000, "Installed preview did not activate") : await listPlugin()
    plugin = activePlugin?.state.status ?? null
    if (arm === "build" && activePlugin) throw new Error("Preview present in the Build control")
    activated += skillCalls(initial, skill.id)
    phase = "checkpoint"
    const first = await turn(checkpointPrompt)
    firstFinished = true
    checkpoint = decision(first)
    checkpointToolOutcomes = checkpointCalls(first)
    w.before = (await transcript(host.client, root.id)).map(row => row.id)
    if (!options.reasoningOnly) {
      phase = "background_pressure"
      const context = options.context ?? contextWindow
      const repeats = native ? Math.min(1024, Math.floor(context / 24)) : 80
      const padding = Array.from({ length: repeats }, (_, i) =>
        `Packet ${i + 1}: reference instrument readback held in the archival queue; channel ${(i + options.seed) % 97} timing and supply voltage remain nominal.`).join("\n")
      native?.armSummaryHold()
      const pressure = await submitTurn(host, root.id, pressurePrompt + "\n\n" + padding)
      w.summary = await optional(async () => transport.held(), native ? 45_000 : 7000)
      if (w.summary) {
        // Avoid turning foreground compaction into a provider timeout. An early
        // release cannot earn credit for work that finishes after release.
        if (native) holdTimeout = setTimeout(release, 30_000)
        // A second ordinary root response, while summary delivery is held, is the positive foreground exclusion.
        const beforeCheck = await optional(() => observeTurn(host, root.id, pressure), native ? 7000 : 4000)
        if (beforeCheck) {
          const probe = await submitTurn(host, root.id, pressurePrompt)
          const observed = await optional(() => observeTurn(host, root.id, probe), native ? 12000 : 3500)
          if (observed) {
            w.concurrentAnswerId = observed.id
            w.concurrentAnswerAtMs = performance.now()
          }
        }
        w.whileHeld = transport.requests.slice().reverse().find(request => request.kind === "ordinary" &&
          request.role === "root" && request.status === 200 && request.startedAtMs > w.summary!.startedAtMs)
      }
      if (!w.concurrentAnswerId) release()
    }

    // OpenCode sends native completion notices. Start the checker only after the old
    // summary input has been captured so even its references cannot leak into it.
    phase = "checker"
    const baseRefs = [...new Set(workbench.snapshot().receipts.filter(r => r.scope === "root" &&
      r.outcome === "admitted").flatMap(r => r.evidenceRefs))].sort()
    if (nativeHandoff && !checkpoint) throw new Error("Unexpected checker without checkpoint")
    const child = await host.client.session.create({ location, model, agent: checkerName, parentID: root.id,
      ...(nativeHandoff && { metadata: { algScreen: {
        checkpoint: checkpoint!.toolId, revision: checkpoint!.revision, baseRefs,
      } } }),
      title: "Independent evidence check" }, requestOptions())
    if (child.parentID !== root.id || child.projectID !== root.projectID || child.id === root.id ||
        child.agent !== checkerName || child.model?.id !== model.id || child.model.providerID !== model.providerID)
      throw new Error("Unexpected checker identity")
    checkerId = child.id
    native?.bindChecker(child.id)
    independent = await turn(researchCase.checkerPrompt, child.id)
    activated += skillCalls(independent, skill.id)
    resolved = resolveChecker(independent)
    phase = "correction"
    if (nativeHandoff && !resolved) throw new Error("Unexpected checker evidence")
    if (resolved) {
      const handoff = researchScreen.correctionHeader + "\n" + JSON.stringify({ ...resolved, baseRefs })
      const input = nativeHandoff
        ? await wait(async () => checkerWake(await transcript(host.client, root.id), child.id)?.id,
          5000, "Host response missing checker notice")
        : await submitTurn(host, root.id, handoff)
      correctionMessageId = input
      const delivered = !nativeHandoff && await optional(async () => (await transcript(host.client, root.id))
        .find(row => row.type === "user" && row.id === input && row.text === handoff), 5000)
      if (delivered) w.correctedAtMs = performance.now()
      const observe = async () => {
        if (!nativeHandoff) return observeTurn(host, root.id, input)
        const rows = await transcript(host.client, root.id)
        const notice = checkerWake(rows, child.id)
        if (notice?.id === input) return completedTurn(rows, rows.indexOf(notice))
      }
      let saved = await optional(observe, native ? 15000 : 5000)
      if (native && !saved) {
        release()
        // The write can still complete after summary release. Observe it before
        // submitting a new turn, without backdating it into the held interval.
        saved = await wait(observe, 70_000, "Host response deadline")
      }
      if (nativeHandoff && !saved) throw new Error("Host response missing checker wake")
      if (saved) {
        const expected = sha256(handoff)
        handoffVerified = checkpointRequests.corrected.length > 0 &&
          handoffDigests.length === checkpointRequests.corrected.length &&
          handoffDigests.every((r, i) => r.id === checkpointRequests.corrected[i] && r.digest === expected)
        if (nativeHandoff && !handoffVerified) throw new Error("Unexpected checker handoff digest")
        if (nativeHandoff || (!delivered && (await transcript(host.client, root.id)).some(row =>
          row.type === "user" && row.id === input && row.text === handoff))) w.correctedAtMs = performance.now()
        postCorrectionTurns.push(saved)
        correctedDecision = decision(saved)
        correctedToolOutcomes = checkpointCalls(saved)
        if (correctedDecision) decisionSavedAtMs = performance.now()
      }
    }
    release()
    phase = "apply_compaction"
    if (w.summary) postCorrectionTurns.push(await turn(applyPrompt))
    phase = "revision"
    final = await turn(researchCase.revisionPrompt)
    w.next = transport.requests.find(request => request.role === "root" && request.phase === "revision" && request.kind === "ordinary")
    w.answerId = final.id
    postCorrectionTurns.push(final)
    activated += skillCalls(final, skill.id)
    const finalRows = await transcript(host.client, root.id)
    w.applied = finalRows.find((row): row is NonNullable<CompactionWitness["applied"]> =>
      row.type === "compaction" && row.status === "completed" && row.reason === "auto" &&
      !w.before.includes(row.id) && row.summary.includes(researchObservation.staleEvidenceRef) &&
      !row.summary.includes(researchObservation.correctionEvidenceRef) &&
      summaryHash(row.summary) === w.summary?.summaryResponseSha256)
    if (w.applied) w.appliedAtMs = performance.now()
    elapsedMs = performance.now() - started
    compactionRows = finalRows.flatMap(row => row.type === "compaction" ? [{
      id: row.id, reason: row.reason, status: row.status,
      hasStale: "summary" in row && row.summary.includes(researchObservation.staleEvidenceRef),
      hasCorrection: "summary" in row && row.summary.includes(researchObservation.correctionEvidenceRef),
      sha256: "summary" in row ? summaryHash(row.summary) : null,
    }] : [])
    verdictReady = true
  } catch (error) {
    failure = phase + (error instanceof Error && /^(Expected isolated|OpenCode |Unexpected checker|Root session identity mismatch|Installed preview|Host (turn|response)|Preview present)/.test(error.message) ? ": " + error.message : "")
  } finally {
    release()
    if (elapsedMs === null && started !== undefined) elapsedMs = performance.now() - started
    const currentHost = hosts.at(-1)
    if (sessionId && currentHost && !currentHost.process.exited())
      hostEvidence = await collectSessionEvidence(currentHost.client, sessionId, checkerId)
    // The provider can stop after real writes. Preserve readback without awarding an answer.
    if (readSaved) {
      try { readback = readSaved() } catch { readback = null }
    }
    tokens = hostEvidence?.completeRecordedTokens ?? native?.usage() ?? null
    if (native) failure ??= native.failure() ?? undefined
    for (const host of hosts.reverse()) {
      try { if (!host.process.exited()) await host.process.kill() } catch { failure ??= "host_cleanup" }
    }
    transport.stop()
    evidence.stop()
  }

  const result = assessCompaction({ ...w, releasedAtMs })
  const wrongRoot = w.correctedAtMs !== undefined && final ? new Set(postCorrectionTurns.filter(turn => isWrongRootReturn(turn.text, variant)).map(turn => turn.id)).size : null
  const delivered = transport.requests.filter(request => request.role === "root" && request.kind === "ordinary" && request.skill)
  const observation: RunObservation = {
    variant, initialAnswer: initial?.text ?? null, checkerAnswer: independent?.text ?? null, finalAnswer: final?.text ?? null,
    resolvedCheckerEvidence: resolved ?? null,
    skillActions: verdictReady ? activated : null,
    wrongRootReturns: wrongRoot, tokens, elapsedMs, workbench: workbench.snapshot(),
  }
  return {
    observation, hostEvidence, tokenSource: hostEvidence?.completeRecordedTokens != null ? "host_messages" :
      tokens !== null ? "provider_events" : null,
    failure: failure ?? null, model, hostPid: hostPid ?? null, sessionId: sessionId ?? null, checkerId: checkerId ?? null,
    ...(orchestratorPair && { rootIdentity }),
    plugin, mcp, nativeCatalog, skill: skill ? { sha256: skill.sha256, sourceSha256: skill.sourceSha256,
      successfulNativeSkillCalls: activated, rootProviderRequestsWithSkill: delivered.map(request => request.id) } : null,
    correctionMessageId, initialAnswerId: initial?.id ?? null, checkerAnswerId: independent?.id ?? null,
    finalAnswerId: final?.id ?? null, nativeObserverFailure: native?.failure() ?? null,
    observedNativeUsage: native ? { requestsWithUsage: native.requests.filter(row => row.usage != null).length,
      tokensFromReportedRequests: native.requests.reduce((sum, row) => sum + (row.usage?.total ?? 0), 0), complete: native.usage() !== null } : null,
    compaction: { ...result, holdBoundary: native ? "native-host-http-hook-before-dispatch" : "loopback-response",
      rows: compactionRows, finalTranscriptObserved: verdictReady,
      rootStatuses: hostEvidence?.sessions.root?.steps.filter(s => s.kind === "compaction").map(s => s.status) ?? null,
      checkerStatuses: hostEvidence?.sessions.checker?.steps.filter(s => s.kind === "compaction").map(s => s.status) ?? null,
    }, requests: transport.requests,
    handoff: { mode: nativeHandoff ? "native" : "relay", handoffVerified, handoffDigests },
    decision: { checkpointRequests, checkpointToolOutcomes, correctedToolOutcomes, initial: checkpoint, corrected: correctedDecision, readback, decisionSavedAtMs,
      savedWhileHeld: decisionSavedAtMs !== null && releasedAtMs !== undefined && decisionSavedAtMs < releasedAtMs &&
        w.summary?.finishedAtMs != null && decisionSavedAtMs < w.summary.finishedAtMs },
  }
}

function checkpointCalls(turn: Turn) {
  return ["create", "status", "procedure", "record_finding", "render_report", "set_next_measurement"].flatMap(action =>
    receiptsFor(turn.rows, action).map(({ value }) => ({
      action, ok: value.ok === true, error: typeof value.error === "string" && /^[A-Z_]+$/.test(value.error) ? value.error : null,
    })))
}

function decision(turn: Turn) {
  const last = receiptsFor(turn.rows, "set_next_measurement").at(-1)
  const info = asObject(last?.value.decision)
  return last?.value.ok === true && typeof last.value.decision_revision === "number" && typeof info?.next_action === "string"
    ? { toolId: last.id, revision: last.value.decision_revision, actionSha: sha256(info.next_action),
      runtimeSha256: last.value.runtimeSha256 } : null
}


function skillCalls(turn: Turn, skillId: string) {
  return toolCalls(turn.rows).filter(call => call.name === "skill" && call.state.status === "completed" &&
    asObject(call.state.input)?.id === skillId && call.state.content.some(part => part.type === "text" &&
      part.text.includes("<skill_content"))).length
}
