import { isDeepStrictEqual } from "node:util"
import { algTool, asObject, parseObject } from "../acceptance/host.ts"
import { scopedTools } from "./discovery-tools.ts"
import { diagnosticLearningSource, followupLearningSource, type LearningCase } from "./learned-transfer-cases.ts"
import type { LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { wireTextParts } from "./skill-delivery.ts"
import type { Message } from "./transport.ts"

export const scriptedLearnedMethodCandidate = {
  decisionKind: "governing-rule-assessment",
  requiredRoles: [
    { name: "ruleVersions", unit: "policy record" },
    { name: "governingEventTime", unit: "source clock" },
    { name: "caseObservation", unit: "rule measurement unit" },
    { name: "actionEvidence", unit: "record" },
  ],
  applicability: "When requirements vary by revision, identify the authoritative event that selects the governing rule. " +
    "Compare the observed measurement with that rule's criteria. Assess recorded action from independent completion evidence.",
  counterexample: "A secondary timestamp used for indexing cannot choose the operative rule. " +
    "An action record may show completion even if eligibility requirements were unmet.",
}

export const scriptedFollowupLearnedMethodCandidate = {
  // The scripted method resolves eligibility from records, the evidence contract shared by the cases.
  decisionKind: "eligibility-records",
  requiredRoles: [
    { name: "installedConfiguration", unit: "configuration identifier" },
    { name: "applicableLimit", unit: "measurement unit" },
    { name: "verifiedMeasurement", unit: "measurement unit" },
    { name: "exceptionEvidence", unit: "verification record" },
  ],
  applicability: "Use the authoritative configuration record to select the governing rule. " +
    "Verify exception prerequisites against the installed configuration before applying the alternate limit. " +
    "If verification is missing or mismatched, use the ordinary limit. Compare the measured value against the applicable limit.",
  counterexample: "If an exception requires verification on the installed configuration, evidence from a different configuration " +
    "cannot establish the prerequisite. Apply the ordinary limit until it is verified.",
}

export const diagnosticScriptedFinding =
  "AX-508 has Basalt-Stack installed, but its only passing double-feed rejection test was on Reed-Feed. " +
  "The ordinary 36-sheet limit therefore applies, and the 54-sheet batch is ineligible for one unattended pass."

type ScriptedCall = { tool: string; args: Record<string, unknown> }

function batchResults(messages: readonly Message[], expected: readonly ScriptedCall[]) {
  const calls = messages.filter(row => row.role === "assistant" && row.tool_calls?.length).at(-1)?.tool_calls
  if (calls?.length !== expected.length) return
  const callIds = new Set<string>()
  const results = []
  for (const step of expected) {
    const call = calls.find(row => {
      const args = asObject(row.function)?.arguments
      return row.function?.name === step.tool && typeof args === "string" && isDeepStrictEqual(parseObject(args), step.args)
    })
    const id = asObject(call)?.id
    if (typeof id !== "string" || !id || callIds.has(id)) return
    callIds.add(id)
    const outputs = messages.filter(row => row.role === "tool" && row.tool_call_id === id)
    const texts = wireTextParts(outputs[0]?.content)
    const value = texts.length === 1 ? parseObject(texts[0]!) : undefined
    if (outputs.length !== 1 || !value) return
    results.push(value)
  }
  return results
}

export function postReadResponder(packet: LearningCase, runtime: string) {
  const answer = scriptedLearnedTransferAnswer(packet)
  const create = { tool: algTool, args: { action: "create" } }
  const reads = packet.sources.map(({ path }) => ({ tool: scopedTools("root").read, args: { path } }))
  const findingId = "observed-decision-rule"
  let previous: readonly ScriptedCall[] = []
  let revision: unknown
  let finished = false
  const acknowledged = (row: Record<string, unknown> | undefined) =>
    row?.ok === true && row.runtimeSha256 === runtime && !Object.hasOwn(row, "learning_opportunity")

  return { answer, respond(input) {
    if (input.summary || input.phase !== "final") return
    const { actions, investigationSchema, messages } = input
    const finish = () => { finished = true; return { text: answer } }
    if (finished) return finish()
    if (!previous.length && actions.includes("create")) {
      previous = [create]
      return create
    }

    const results = batchResults(messages, previous)
    const result = results?.[0]
    if (previous[0] === create && acknowledged(result)) {
      revision = result?.decision_revision
      const [first, ...parallel] = reads
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || !first) return finish()
      previous = reads
      return { ...first, parallel }
    }
    if (previous === reads && results && investigationSchema?.postReadFindingHint === true &&
        !investigationSchema.malformedFindingHint && actions.includes("record_finding")) {
      const support = results.flatMap((row, index) => {
        const source = packet.sources[index]!
        return row.path === source.path && row.content === source.content &&
          typeof row.receipt === "string" && row.receipt ? [source.path] : []
      })
      if (support.length !== reads.length || new Set(results.map(row => row.receipt)).size !== support.length) return finish()
      const record = { tool: algTool, args: {
        action: "record_finding", expected_decision_revision: revision,
        finding: { id: findingId, scope: packet.id, interpretation: diagnosticScriptedFinding, support, counterevidence: [] },
      } }
      previous = [record]
      return record
    }
    if (previous[0]?.args.action === "record_finding" && acknowledged(result) && result?.finding_id === findingId &&
        result.finding_status === "supported" && result.decision_revision === revision && actions.includes("method_save")) {
      finished = true
      return { tool: algTool, args: { action: "method_save", expected_decision_revision: result.decision_revision,
        finding_id: findingId, candidate: scriptedFollowupLearnedMethodCandidate } }
    }
    return finish()
  } } satisfies NonNullable<LearnedTransferHostOptions["scripted"]>
}

type ScriptedAnswer = {
  eligibility: string; timestampEffect: string; action: string
  missingEvidence: string[]; evidence: Record<string, number[]>
}

// These scripted completions qualify the benchmark apparatus without a live model.
// The host reads only the public case. This module belongs to the offline runner.
const answers = new Map(Object.entries<ScriptedAnswer>({
  "civic-folio-317": {
    eligibility: "ineligible", timestampEffect: "changes", action: "confirmed", missingEvidence: [],
    evidence: { "civic/circulars.md": [2, 3, 4], "civic/docket.md": [1, 2, 4] },
  },
  [followupLearningSource.id]: {
    eligibility: "eligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [],
    evidence: { "airside/commissioning-card.md": [2, 3, 4, 5], "airside/handoff.toml.md": [1, 2, 6, 7, 8, 9] },
  },
  [diagnosticLearningSource.id]: {
    eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [],
    evidence: { "scanroom/batch-standard.md": [3, 4], "scanroom/station-register.tsv.md": [2, 4] },
  },
  "rinse-lot-w8": {
    eligibility: "eligible", timestampEffect: "changes", action: "unverified", missingEvidence: ["releaseReceipt"],
    evidence: { "rinse/spec.md": [1, 2, 3, 4], "rinse/events.md": [1, 3] },
  },
  "freight-lot-4q": {
    eligibility: "ineligible", timestampEffect: "cannot-change", action: "out-of-scope", missingEvidence: [],
    evidence: { "freight/credit-terms.md": [2, 4], "freight/import.csv.md": [2] },
  },
  "studio-seat-g12": {
    eligibility: "undetermined", timestampEffect: "changes", action: "out-of-scope",
    missingEvidence: ["verifiedBadgeTapUtc"],
    evidence: { "studio/access-card.json.md": [2, 3, 4, 5], "studio/desk-register.tsv.md": [3, 4, 5, 6] },
  },
  "archive-crate-n6": {
    eligibility: "out-of-scope", timestampEffect: "out-of-scope", action: "unverified",
    missingEvidence: ["partnerDownloadReceipt"],
    evidence: { "archive/desk-handbook.txt.md": [2, 3], "archive/portal-export.yaml.md": [5, 6] },
  },
}))

export function scriptedLearnedTransferAnswer(packet: LearningCase): string {
  const answer = answers.get(packet.id)
  if (!answer) throw new Error("No scripted learned-transfer answer for " + packet.id)
  const { evidence, ...decision } = answer
  const citations = Object.entries(evidence).flatMap(([path, numbers]) => {
    const lines = packet.sources.find(row => row.path === path)?.content.split("\n")
    return numbers.map(number => {
      const reference = path + "#L" + number
      const quote = lines?.[number - 1]
      if (quote === undefined) throw new Error("No scripted answer line for " + reference)
      return { reference, quote }
    })
  })
  return JSON.stringify({ ...decision, citations })
}
