import { mkdtemp, open, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { algTool, asObject, hostVersion, parseObject } from "../acceptance/host.ts"
import { runtimeIdentity, sha256 } from "../acceptance/runtime.ts"
import { scopedTools } from "./discovery-tools.ts"
import { diagnosticLearningSource as fixture } from "./learned-transfer-cases.ts"
import { runLearnedTransferHost, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { fixtureProject } from "./turn-routing-host.ts"

type Respond = NonNullable<NonNullable<LearnedTransferHostOptions["scripted"]>["respond"]>
type Delivery = Awaited<ReturnType<typeof runLearnedTransferHost>>["learningDelivery"]
type Result = Record<string, unknown>
const readTool = scopedTools("root").read
const done = "The requested records and investigation status were inspected."
const readCalls = fixture.sources.map(({ path }) => ({ tool: readTool, args: { path } }))
const steps = [
  [{ tool: algTool, args: { action: "create" } }],
  readCalls,
  [{ tool: algTool, args: { action: "status", detail: true } }],
  ...fixture.sources.map(({ path }) => [{ tool: algTool, args: { action: "status", source_path: path } }]),
]
const payloadSteps = steps.flat()

export function postReadScript(runtime: string) {
  const requests: { hint: boolean; precedingCallIds: string[] }[] = []
  const payloads: Result[] = []
  let problem: string | null = null
  const fail = (code: string) => {
    problem ??= code
    return { text: "The scripted acceptance stopped." }
  }

  const respond: Respond = input => {
    const index = requests.length
    const preceding = steps[index - 1] ?? []
    const tools = input.messages.filter(message => message.role === "tool")
    if (input.summary || input.phase !== "final" || index > steps.length) return fail("UNEXPECTED_REQUEST")
    const priorIds = new Set(requests.flatMap(request => request.precedingCallIds))
    const newResults = tools.filter(message => !priorIds.has(message.tool_call_id ?? ""))
    if (tools.length !== priorIds.size + preceding.length || newResults.length !== preceding.length)
      return fail("MISSING_WIRE_RESULT")
    const precedingCallIds: string[] = []
    requests.push({ hint: input.investigationSchema?.postReadFindingHint === true, precedingCallIds })

    if (preceding.length) {
      const calls = input.messages.filter(message => message.role === "assistant" && message.tool_calls?.length).at(-1)?.tool_calls
      if (calls?.length !== preceding.length) return fail("WIRE_TOOL_BATCH_MISMATCH")
      for (const [i, expected] of preceding.entries()) {
        const call = calls.find(candidate => {
          const args = asObject(candidate.function)?.arguments
          return candidate.function?.name === expected.tool && typeof args === "string" &&
            isDeepStrictEqual(parseObject(args), expected.args)
        })
        const callId = asObject(call)?.id
        const result = newResults.find(message => message.tool_call_id === callId)
        const texts = wireTextParts(result?.content)
        const payload = texts.length === 1 ? parseObject(texts[0]!) : undefined
        if (typeof callId !== "string" || !callId || precedingCallIds.includes(callId) || !payload)
          return fail("WIRE_TOOL_ARGUMENTS_OR_RESULT_MISMATCH")
        precedingCallIds.push(callId)
        if (expected.tool === readTool) {
          const source = fixture.sources[i]!
          if (payload.path !== source.path || payload.content !== source.content ||
              typeof payload.receipt !== "string" || !payload.receipt) return fail("UNVERIFIED_WIRE_READ")
        } else if (payload.ok !== true || payload.runtimeSha256 !== runtime || payload.decision_revision !== 0) {
          return fail("UNVERIFIED_WIRE_INVESTIGATION_RESULT")
        }
        payloads.push(payload)
      }
    }

    const [next, ...parallel] = steps[index] ?? []
    if (!next) return { text: done }
    if ("action" in next.args && !input.actions.includes(next.args.action!)) return fail("ACTION_UNAVAILABLE")
    return parallel.length ? { ...next, parallel } : next
  }
  return { respond, requests, payloads, problem: () => problem }
}

type ObservedRead = { path: string; callId: string; messageId: string; receipt: string; sha256: string }

// The wire source IDs are scoped to the verified read and the evidence-reference ID
// is scoped to the session. Validate their bindings before comparing stable content.
export function normalizedWirePayloads(payloads: readonly Result[], reads: readonly ObservedRead[]) {
  const referenceIds = new Map<string, string>()
  const anchor = (entry: Result, read: ObservedRead) => {
    if (entry.path !== read.path || entry.sha256 !== read.sha256 || entry.tool !== readTool ||
        entry.receipt !== read.receipt || entry.messageId !== read.messageId || entry.callId !== read.callId)
      throw new Error("STATUS_SOURCE_NOT_BOUND_TO_VERIFIED_READ")
    const { receipt, messageId, callId, ...stable } = entry
    return stable
  }
  return payloads.map((payload, index) => {
    const read = reads[index - 1]
    if (payloadSteps[index]?.tool === readTool) {
      if (!read || payload.path !== read.path || payload.receipt !== read.receipt ||
          typeof payload.content !== "string" || sha256(payload.content) !== read.sha256)
        throw new Error("WIRE_READ_NOT_BOUND_TO_VERIFIED_READ")
      const { receipt, ...stable } = payload
      return stable
    }

    const { runtimeSha256, ...stable } = payload
    if (index === 0) return stable
    const evidence = asObject(stable.evidence)
    const expected = index === 3 ? reads : [reads[index - 4]!]
    if (!Array.isArray(evidence?.sources) || evidence.sources.length !== expected.length ||
        (index === 3 && !isDeepStrictEqual(evidence.findings, [])))
      throw new Error("STATUS_EVIDENCE_MISSING")
    return { ...stable, evidence: { ...evidence, sources: evidence.sources.map((value, i) => {
      const source = asObject(value)
      const read = expected[i]
      if (!source || !read || source.status !== "inspected" || !Array.isArray(source.references) ||
          source.references.length !== 1) throw new Error("STATUS_SOURCE_UNUSABLE")
      const ref = asObject(source.references[0])
      const id = ref?.id
      if (!ref || ref.reference !== read.path || typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) ||
          (referenceIds.has(read.path) ? referenceIds.get(read.path) !== id : [...referenceIds.values()].includes(id)))
        throw new Error("STATUS_REFERENCE_UNUSABLE")
      referenceIds.set(read.path, id)
      const { id: _id, ...reference } = anchor(ref, read)
      return { ...anchor(source, read), references: [reference] }
    }) } }
  })
}

export function matchingDelivery(delivery: Pick<Delivery,
  "wireObserved" | "receipts" | "wireRequests" | "firstRequestId" | "requestOffers">,
  expected: { requestId: number; readCallIds: readonly string[] } | null) {
  const offer = delivery.requestOffers[0]
  return delivery.wireObserved && delivery.receipts === 0 &&
    delivery.wireRequests === (expected ? 1 : 0) &&
    delivery.firstRequestId === (expected?.requestId ?? null) &&
    (expected ? delivery.requestOffers.length === 1 && offer?.requestId === expected.requestId &&
      typeof offer.readCallId === "string" && expected.readCallIds.includes(offer.readCallId) :
      delivery.requestOffers.length === 0)
}

async function runArm(binary: string, bundle: string, digest: string, root: string, treatment: boolean) {
  const project = await fixtureProject(root)
  const script = postReadScript(digest)
  const run = await runLearnedTransferHost({ binary, bundle, project, root: join(root, "run"),
    arm: "source", fixture, scripted: { respond: script.respond } })

  const requests = run.requests.map(({ id, phase, role, kind, status, finishedAtMs }, i) => ({
    id, phase, role, kind, status, completed: finishedAtMs !== null, ...script.requests[i],
  }))
  const hintRequestIds = requests.filter(row => row.hint).map(row => row.id)
  const readCallIds = requests[2]?.precedingCallIds ?? []
  const reads = readCallIds.flatMap(id => run.reads.find(read => read.callId === id) ?? [])
  const readMessageId = reads[0]?.messageId
  const readsMatched = run.reads.length === fixture.sources.length && reads.length === fixture.sources.length &&
    new Set(readCallIds).size === fixture.sources.length && !!readMessageId && fixture.sources.every((source, i) => {
      const read = reads[i]
      return read?.path === source.path && read.sha256 === sha256(source.content) && read.messageId === readMessageId
    })
  const firstEligibleRequestId = readsMatched ? requests[2]?.id ?? null : null
  const firstStatusRequestId = requests[2]?.id ?? null
  const firstStatusResultRequestId = requests[3]?.id ?? null
  const hintMatched = treatment
    ? firstEligibleRequestId !== null && firstStatusResultRequestId !== null && firstEligibleRequestId < firstStatusResultRequestId &&
      isDeepStrictEqual(hintRequestIds, [firstEligibleRequestId])
    : hintRequestIds.length === 0
  const { wireObserved, receipts, wireRequests, firstRequestId, requestOffers } = run.learningDelivery
  const learningDelivery = { wireObserved, receipts, wireRequests, firstRequestId, requestOffers }
  const deliveryMatched = treatment
    ? firstEligibleRequestId !== null && matchingDelivery(learningDelivery, { requestId: firstEligibleRequestId, readCallIds })
    : matchingDelivery(learningDelivery, null)
  const expected = steps.flatMap(([call], i) =>
    call && "action" in call.args ? [{ action: call.args.action, callId: requests[i + 1]?.precedingCallIds?.[0] }] : [])
  const callsMatched = run.actions.length === expected.length && run.actions.every((row, i) =>
    row.action === expected[i]!.action && row.callId === expected[i]!.callId &&
    row.status === "completed" && row.acknowledged && row.accepted)
  const transcriptMatched = readsMatched && callsMatched && run.saves.length === 0 && run.answer === done &&
    requests.length === steps.length + 1 && requests.every((row, i) => row.id === i + 1 && row.phase === "final" &&
      row.role === "root" && row.kind === "ordinary" && row.status === 200 && row.completed)
  let normalized: Result[] | null = null
  let payloadProblem: string | null = null
  if (transcriptMatched && script.payloads.length === payloadSteps.length) {
    try { normalized = normalizedWirePayloads(script.payloads, reads) }
    catch (error) { payloadProblem = (error as Error).message }
  }
  return {
    normalized, receipt: {
      passed: !run.native && !run.problem && !script.problem() && transcriptMatched && normalized !== null &&
        hintMatched && deliveryMatched,
      problem: script.problem() ?? run.problem ?? payloadProblem, requests, hintRequestIds, firstEligibleRequestId,
      firstStatusRequestId, firstStatusResultRequestId, hintMatched, learningDelivery, deliveryMatched,
      transcriptMatched, readsMatched, callsMatched,
      reads: run.reads.map(({ path, sha256, callId, messageId }) => ({ path, sha256, callId, messageId })),
      actions: run.actions.map(({ action, accepted }) => ({ action, accepted })),
    },
  }
}

async function identify(binary: string, bundle: string, host: string) {
  const { host: { platform, arch }, ...runtime } = await runtimeIdentity(binary, bundle, host)
  const pkg = parseObject(await readFile(join(bundle, "package.json"), "utf8"))
  const version = pkg?.version
  if (pkg?.name !== "opencode-alg-v2-preview" || asObject(pkg.engines)?.opencode !== host ||
      asObject(pkg.exports)?.["."] !== "./dist/index.js" || typeof version !== "string")
    throw new Error("INVALID_PREVIEW_PACKAGE")
  return { ...runtime, packageName: pkg.name, packageVersion: version, platform, arch }
}

async function run(exe: string, previousPath: string, currentPath: string) {
  const [binary, previous, current] = await Promise.all([realpath(exe), realpath(previousPath), realpath(currentPath)])
  const parent = await realpath(tmpdir())
  const prefix = "alg-post-read-opportunity-"
  const scratch = await mkdtemp(join(parent, prefix))
  try {
    const host = await hostVersion(binary, join(scratch, "version"))
    const identities = () => Promise.all([identify(binary, previous, host), identify(binary, current, host)])
    const initial = await identities()
    const [before, after] = initial
    if (before.packageVersion !== "0.1.0-preview.17" || after.packageVersion !== "0.1.0-preview.18" ||
        before.bundleSha256 === after.bundleSha256)
      return { passed: false, problem: "INVALID_COMPARISON_BUNDLES", previous: before, current: after }
    const control = await runArm(binary, previous, before.bundleSha256, join(scratch, "previous"), false)
    const treatment = await runArm(binary, current, after.bundleSha256, join(scratch, "current"), true)
    const inputsUnchanged = isDeepStrictEqual(initial, await identities())
    const wirePayloadParity = control.normalized && treatment.normalized ? payloadSteps.map(({ tool, args }, i) => ({
      tool, args, matched: isDeepStrictEqual(control.normalized![i], treatment.normalized![i]),
    })) : null
    return { passed: inputsUnchanged && control.receipt.passed && treatment.receipt.passed &&
        wirePayloadParity?.every(row => row.matched) === true,
      inputsUnchanged, wirePayloadParity, previous: { ...before, ...control.receipt }, current: { ...after, ...treatment.receipt } }
  } finally {
    const target = await realpath(scratch)
    if (target !== scratch || dirname(target) !== parent || !basename(target).startsWith(prefix))
      throw new Error("FIXTURE_CLEANUP_PATH_MISMATCH")
    await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
}

if (import.meta.main) {
  const [host, previous, current, flag, output, ...extra] = process.argv.slice(2)
  if (!host || !previous || !current || flag !== "--out" || !output || extra.length) {
    console.error("Usage: bun post-read-opportunity-acceptance.ts <host> <preview.17 bundle> <preview.18 bundle> --out <new JSON>")
    process.exitCode = 1
  } else {
    try {
      const file = await open(output, "wx", 0o600)
      try {
        const result = await run(host, previous, current).catch(error => ({
          passed: false, problem: "BENCHMARK_SETUP_OR_EXECUTION_FAILED", detail: (error as Error).message,
        }))
        await file.writeFile(JSON.stringify({ format: "post-read-opportunity-acceptance-v1", modelCalls: 0, ...result }, null, 2) + "\n")
        console.log(JSON.stringify({ passed: result.passed }))
        if (!result.passed) process.exitCode = 1
      } finally {
        await file.close()
      }
    } catch (error) {
      console.error((error as Error).message)
      process.exitCode = 1
    }
  }
}
