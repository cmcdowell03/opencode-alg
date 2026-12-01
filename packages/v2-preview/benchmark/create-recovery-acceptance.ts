import { mkdtemp, open, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { algTool, asObject, hostVersion, parseObject } from "../acceptance/host.ts"
import { runtimeIdentity } from "../acceptance/runtime.ts"
import { runLearnedTransferHost, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { wireTextParts } from "./skill-delivery.ts"
import { fixtureProject } from "./turn-routing-host.ts"

type Arm = "previous" | "current"
type Respond = NonNullable<NonNullable<LearnedTransferHostOptions["scripted"]>["respond"]>
type Schema = {
  createShape: "action_only" | "shared_fields" | null
  createExample: boolean | null
  statusSourcePath: boolean | null
  statusDetail: boolean | null
}
const fixture = {
  id: "create-recovery",
  prompt: "Begin an investigation and inspect its detailed status.",
  sources: [{ path: "fixture.md", content: "Synthetic investigation fixture." }],
}
const bare = { action: "create" }
const refusalCode = "UNSUPPORTED_OR_INVALID_ACTION"
const done = "The investigation is open and its detailed status is available."
const stopped = "The investigation recovery check stopped."

function schemaOf(value: unknown): Schema {
  const schema = asObject(value)
  const bool = (value: unknown) => typeof value === "boolean" ? value : null
  const shape = schema?.createShape
  return {
    createShape: shape === "action_only" || shape === "shared_fields" ? shape : null,
    createExample: bool(schema?.createExample),
    statusSourcePath: bool(schema?.statusSourcePath),
    statusDetail: bool(schema?.statusDetail),
  }
}

export function createRecoveryScript(arm: Arm, runtime: string) {
  const observation = {
    initial: null as Schema | null,
    postCreate: null as Schema | null,
    refusalObserved: false,
    previousContract: false,
    topLevelBareOffer: false,
    retrySource: null as "refusal" | "manual_control" | null,
    statusUsable: false,
    failure: null as string | null,
  }
  const steps = ["invalid_create", "bare_create", "detailed_status"] as const
  const receiptIds: string[] = []
  let sent = 0
  let revision: unknown
  const fail = (code: string) => {
    observation.failure ??= code
    return { text: stopped }
  }
  const respond: Respond = input => {
    if (input.summary || input.phase !== "final") return
    if (observation.failure) return { text: stopped }
    const { actions, messages } = input
    const schema = schemaOf(input.investigationSchema)
    const tool = (args: Record<string, unknown>) => {
      sent++
      return { tool: algTool, args }
    }
    if (!sent) {
      observation.initial = schema
      if (!actions.includes("create")) return fail("INITIAL_CREATE_UNAVAILABLE")
      // Exercise the invalid call even if the schema projection is wrong.
      return tool({ ...bare, detail: true })
    }
    if (receiptIds.length === steps.length) return fail("EXTRA_PROVIDER_CONTINUATION")
    const step = steps[sent - 1]!
    const last = messages.slice().reverse().find(message => message.role === "tool")
    const id = last?.tool_call_id
    const texts = id ? wireTextParts(last?.content) : []
    const receipt = texts.length === 1 ? parseObject(texts[0]!) : undefined
    if (!id || receiptIds.includes(id) || !runtime || receipt?.runtimeSha256 !== runtime)
      return fail(`UNVERIFIED_TOOL_RECEIPT_${step.toUpperCase()}`)
    receiptIds.push(id)

    if (step === "invalid_create") {
      observation.refusalObserved = receipt.ok === false
      if (!observation.refusalObserved || receipt.error !== refusalCode) return fail("INVALID_CREATE_NOT_REFUSED")
      const offer = asObject(receipt.retry_arguments)
      observation.topLevelBareOffer = offer?.action === "create" && Object.keys(offer).length === 1
      if (!actions.includes("create")) return fail("RETRY_CREATE_UNAVAILABLE")
      if (arm === "current") {
        if (!offer || !observation.topLevelBareOffer) return fail("BARE_RETRY_NOT_OFFERED")
        observation.retrySource = "refusal"
        return tool(offer)
      }
      const contract = asObject(receipt.contract)
      observation.previousContract = contract?.action === "create" &&
        Array.isArray(contract.required) && contract.required.length === 0 &&
        Array.isArray(contract.optional) && contract.optional.length === 0 &&
        !Object.hasOwn(receipt, "retry_arguments")
      if (!observation.previousContract) return fail("PREVIOUS_CONTRACT_MISMATCH")
      observation.retrySource = "manual_control"
      return tool(bare)
    }
    if (step === "bare_create") {
      revision = receipt.revision
      observation.postCreate = schema
      if (receipt.ok !== true || receipt.decision_revision !== 0 || !Number.isSafeInteger(revision))
        return fail("BARE_CREATE_NOT_ACCEPTED")
      if (!actions.includes("status")) return fail("POST_CREATE_STATUS_UNAVAILABLE")
      if (schema.statusDetail !== true) return fail("POST_CREATE_DETAIL_NOT_ADVERTISED")
      return tool({ action: "status", detail: true })
    }
    const evidence = asObject(receipt.evidence)
    observation.statusUsable = receipt.ok === true && receipt.revision === revision && receipt.decision_revision === 0 &&
      Array.isArray(evidence?.sources) && Array.isArray(evidence?.findings)
    return observation.statusUsable ? { text: done } : fail("DETAILED_STATUS_UNUSABLE")
  }
  return { respond, observation, receiptIds, sent: () => sent }
}

async function runArm(arm: Arm, binary: string, bundle: string, digest: string, root: string) {
  const project = await fixtureProject(root)
  const script = createRecoveryScript(arm, digest)
  // The installed source arm starts the final turn without intake or pressure turns.
  const result = await runLearnedTransferHost({ binary, bundle, project, root: join(root, "run"),
    arm: "source", fixture, scripted: { respond: script.respond } })
  const { observation } = script
  const calls = result.actions.map(({ action, status, acknowledged, accepted }) => ({ action, status, acknowledged, accepted }))
  const expected = [["create", false], ["create", true], ["status", true]]
  const transcriptMatched = calls.length === expected.length && script.receiptIds.length === expected.length &&
    calls.every((call, i) => call.status === "completed" && call.acknowledged &&
      call.action === expected[i]![0] && call.accepted === expected[i]![1] &&
      result.actions[i]?.callId === script.receiptIds[i])
  const first = calls[0]
  const initialDisposition = first?.action === "create" && first.acknowledged
    ? first.accepted ? "accepted_invalid" : "plugin_refusal"
    : first ? "unacknowledged_host_result" : script.sent() ? "no_transcript_receipt" : "not_dispatched"
  const initialSchemaMatched = observation.initial?.createShape === (arm === "current" ? "action_only" : "shared_fields") &&
    observation.initial?.createExample === (arm === "current")
  const statusSelectorObserved = observation.postCreate?.statusSourcePath === true
  const statusDetailAdvertised = observation.postCreate?.statusDetail === true
  const rejection = result.actions[0]?.algCreateRejection ?? null
  const diagnosticMatched = arm === "previous" ? rejection === null :
    rejection?.knownExtraFields.length === 1 && rejection.knownExtraFields[0] === "detail" && rejection.unknownExtraFieldCount === 0
  const passed = !result.problem && !result.native && !observation.failure && transcriptMatched &&
    diagnosticMatched && initialSchemaMatched && statusSelectorObserved && statusDetailAdvertised &&
    observation.statusUsable && result.answer === done
  return { arm, passed, ...observation, initialSchemaMatched, statusSelectorObserved, statusDetailAdvertised,
    initialDisposition, transcriptMatched,
    rejection, diagnosticMatched,
    calls, acceptedCreates: calls.filter(call => call.action === "create" && call.accepted).length,
    providerRequests: result.metrics.calls, problem: result.problem }
}

async function run(exe: string, previousPath: string, currentPath: string) {
  const [binary, previous, current] = await Promise.all([realpath(exe), realpath(previousPath), realpath(currentPath)])
  const parent = await realpath(tmpdir())
  const prefix = "alg-create-recovery-"
  const scratch = await mkdtemp(join(parent, prefix))
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const identify = async (bundle: string) => {
      const { host: { platform, arch }, ...identity } = await runtimeIdentity(binary, bundle, version)
      return { ...identity, platform, arch }
    }
    const [before, after] = await Promise.all([identify(previous), identify(current)])
    const baseline = parseObject(await readFile(join(previous, "package.json"), "utf8"))
    if (baseline?.version !== "0.1.0-preview.16" || before.bundleSha256 === after.bundleSha256)
      return { passed: false, problem: "INVALID_COMPARISON_BUNDLES", previous: before, current: after }
    const arms = [
      await runArm("previous", binary, previous, before.bundleSha256, join(scratch, "previous")),
      await runArm("current", binary, current, after.bundleSha256, join(scratch, "current")),
    ]
    const [previousEnd, currentEnd] = await Promise.all([identify(previous), identify(current)])
    const inputsUnchanged = JSON.stringify(before) === JSON.stringify(previousEnd) &&
      JSON.stringify(after) === JSON.stringify(currentEnd)
    return { passed: inputsUnchanged && arms.every(arm => arm.passed), inputsUnchanged,
      previous: before, current: after, arms }
  } finally {
    const target = await realpath(scratch)
    if (target !== scratch || dirname(target) !== parent || !basename(target).startsWith(prefix))
      throw new Error("FIXTURE_CLEANUP_PATH_MISMATCH")
    await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
}

if (import.meta.main) {
  const [binary, previous, current, flag, output, ...extra] = process.argv.slice(2)
  if (!binary || !previous || !current || flag !== "--out" || !output || extra.length) {
    console.error("Usage: bun packages/v2-preview/benchmark/create-recovery-acceptance.ts <binary> <preview.16 bundle> <current bundle> --out <new JSON file>")
    process.exitCode = 1
  } else {
    try {
      const file = await open(output, "wx", 0o600)
      try {
        const result = await run(binary, previous, current).catch(() => ({ passed: false, problem: "BENCHMARK_SETUP_OR_EXECUTION_FAILED" }))
        await file.writeFile(JSON.stringify({ format: "create-recovery-acceptance-v1", ...result }, null, 2) + "\n")
        console.log(JSON.stringify({ passed: result.passed }))
        if (!result.passed) process.exitCode = 1
      } finally {
        await file.close()
      }
    } catch {
      console.error(JSON.stringify({ passed: false, problem: "OUTPUT_UNAVAILABLE" }))
      process.exitCode = 1
    }
  }
}
