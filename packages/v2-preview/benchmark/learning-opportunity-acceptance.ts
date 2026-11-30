import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { algTool, asObject, hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { buildPreview } from "../build.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { learningSource } from "./learned-transfer-cases.ts"
import { runLearnedTransferHost, type LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { scriptedLearnedMethodCandidate, scriptedLearnedTransferAnswer } from "./learned-transfer-script.ts"
import { wireToolObjects } from "./method-transfer-script.ts"
import { fixtureProject } from "./turn-routing-host.ts"
import type { Completion } from "./transport.ts"

const findingId = "learning-opportunity-regression"
const fixture = learningSource
const candidate = scriptedLearnedMethodCandidate

type Options = { binary: string; output: string; bundle?: string }
type Scripted = NonNullable<LearnedTransferHostOptions["scripted"]>
type ScriptInput = Parameters<NonNullable<Scripted["respond"]>>[0]
type Step = "reads" | "create" | "status-before-finding" | "record_finding" | "status-after-finding" | "method_save" | "done"

function learningScript(bundleSha256: string) {
  let step: Step = "reads"
  let opportunityAfter: "create" | "status" | null = null
  let checkedPostFinding = false
  let failure: unknown
  let revision = 0

  function respond({ phase, summary, messages, actions }: ScriptInput): Completion | undefined {
    assert.ok(phase === "final" && !summary, "Expected an ordinary owner decision request")
    const results = wireToolObjects(messages)
    const result = results.at(-1)
    const call = (next: Step, action: string, fields: Record<string, unknown> = {}): Completion => {
      assert.ok(actions.includes(action), "Owner request did not advertise " + action)
      step = next
      return { tool: algTool, args: { action, ...fields } }
    }
    const currentSources = fixture.sources.filter(source => results.some(value => value.path === source.path &&
      value.content === source.content && typeof value.receipt === "string" && value.receipt.length > 0))
    if (step === "reads") {
      assert.ok(results.every(value => !("learning_opportunity" in value)), "Learning guidance appeared before create/status")
      if (currentSources.length < fixture.sources.length) return
      return call("create", "create")
    }
    assert.ok(result?.ok === true && result.runtimeSha256 === bundleSha256,
      "Next owner request did not include the preceding acknowledged tool result")
    if (step === "create" || step === "status-before-finding") {
      assert.ok(!results.some(value => value.finding_id === findingId), "Finding arrived before learning guidance")
      assert.ok(!actions.includes("method_save"), "Method save was offered before a supported finding")
      const opportunity = asObject(result.learning_opportunity)
      if (step === "create" && result.learning_opportunity === undefined)
        return call("status-before-finding", "status")

      assert.ok(opportunity?.action === "record_finding", "Next owner request lacked record-finding guidance")
      const { guidance, support, expected_decision_revision: expectedRevision } = opportunity
      assert.ok(typeof guidance === "string" && Buffer.byteLength(guidance) <= 192 &&
        /\brecord_finding\b/.test(guidance) && /\bmethod_save\b/.test(guidance) && /\b(?:if|may|optional(?:ly)?)\b/i.test(guidance),
        "Expected bounded guidance to record a finding and optionally save a method")
      assert.ok(typeof expectedRevision === "number" && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 &&
        expectedRevision === result.decision_revision, "Learning guidance used a stale or unverified revision")
      const paths = new Set(currentSources.map(row => row.path))
      assert.ok(Array.isArray(support) && support.length > 0 && support.length <= 3 &&
        new Set(support).size === support.length && support.every(ref => typeof ref === "string" && paths.has(ref)),
        "Learning guidance did not bind bounded current source references")

      opportunityAfter = step === "create" ? "create" : "status"
      revision = expectedRevision
      return call("record_finding", "record_finding", {
        expected_decision_revision: revision,
        finding: { id: findingId, scope: fixture.id,
          interpretation: "The docket's official lodging time selects the applicable waiver circular.",
          support, counterevidence: [] },
      })
    }
    if (step === "record_finding") {
      assert.ok(result.finding_id === findingId && result.finding_status === "supported", "Finding was not acknowledged as supported")
      assert.ok(result.learning_opportunity === undefined, "Finding receipt advertised another learning opportunity")
      return call("status-after-finding", "status")
    }
    if (step === "status-after-finding") {
      assert.ok(result.decision_revision === revision && result.finding_id === undefined,
        "Next owner request did not include the post-finding status receipt")
      assert.ok(result.learning_opportunity === undefined, "Status repeated learning guidance after a supported finding")
      checkedPostFinding = true
      return call("method_save", "method_save", { expected_decision_revision: revision, finding_id: findingId, candidate })
    }
    assert.ok(step === "method_save" && result.method_state === "saved_idea",
      "Method save was not acknowledged as an idea")
    step = "done"
    return { text: scriptedLearnedTransferAnswer(fixture) }
  }

  const scripted: Scripted = {
    respond(input) {
      try { return respond(input) }
      catch (error) { failure = error; throw error }
    },
  }
  return {
    scripted,
    verify() {
      if (failure) throw failure
      assert.ok(step === "done" && opportunityAfter && checkedPostFinding, "Script did not reach durable-save verification")
      return opportunityAfter
    },
  }
}

/** Installed OpenCode 2.3.2 with loopback sources and a scripted provider. */
export async function runLearningOpportunityAcceptance({ binary, output, bundle }: Options) {
  assert.ok(isAbsolute(binary) && isAbsolute(output) && (!bundle || isAbsolute(bundle)),
    "Use absolute paths and a new output directory")
  await mkdir(output)
  const preview = bundle ?? join(output, "bundle")
  await hostVersion(binary, join(output, "version"))
  if (!bundle) await buildPreview(preview)

  const project = await fixtureProject(output)
  const script = learningScript(await fileDigest(join(preview, "dist", "index.js")))
  const run = await runLearnedTransferHost({
    binary, bundle: preview, project, root: join(output, "run"),
    arm: "source", fixture, scripted: script.scripted,
  })
  // Script errors are more specific than the transport's responder-failure status.
  if (run.problem !== "SCRIPTED_RESPONDER_FAILED") assert.equal(run.problem, null)
  const opportunityAfter = script.verify()
  assert.equal(run.problem, null)
  assert.ok(!run.native && run.requests.every(row => row.role === "root" && row.kind === "ordinary" &&
    row.status === 200 && row.finishedAtMs !== null), "Unexpected request scope or completion")
  assert.equal(run.reads.length, fixture.sources.length)
  assert.ok(fixture.sources.every(source => run.reads.some(read => read.path === source.path &&
    read.sha256 === sha256(source.content))), "Source reads were not durably verified")
  const actions = opportunityAfter === "create" ? ["create", "record_finding", "status", "method_save"]
    : ["create", "status", "record_finding", "status", "method_save"]
  assert.deepEqual(run.actions.map(row => row.action), actions)
  assert.ok(run.actions.every(row => row.acknowledged && row.accepted), "Investigation calls were not acknowledged")
  const finding = run.actions.find(row => row.action === "record_finding")
  assert.ok(finding?.findingId === findingId && finding.findingStatus === "supported", "Missing durable finding receipt")
  const save = run.saves[0]
  assert.ok(run.saves.length === 1 && save?.findingId === findingId, "Save receipt did not reference the acknowledged finding")
  const store = new MethodMemory({ directory: project.directory, project: project.id, enabled: true })
  const stored = await store.getCandidate(save.digest)
  assert.ok(stored?.digest === save.digest && stored.decisionKind === candidate.decisionKind &&
    stored.applicability === candidate.applicability, "Saved candidate was not recovered from the project store")

  return { passed: true, modelCalls: 0, verifiedSourceReads: run.reads.length, opportunityAfter,
    acknowledgedFinding: true, durableSave: true, postFindingOpportunity: false }
}

if (import.meta.main) {
  const [binary, output, bundle, ...extra] = process.argv.slice(2)
  if (!binary || !output || extra.length) {
    throw new Error("Usage: bun learning-opportunity-acceptance.ts ABSOLUTE_HOST NEW_ABSOLUTE_OUTPUT [ABSOLUTE_BUNDLE]")
  }
  console.log(JSON.stringify(await runLearningOpportunityAcceptance({ binary, output, bundle })))
}
