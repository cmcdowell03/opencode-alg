import { matchesEvidenceHandoff } from "../src/child-audit.ts"
import { deriveAnswer, evidenceRef, generateFabEvidence, type CaseVariant, type Phase } from "./case.ts"
import type { RequestObservation } from "./compaction.ts"
import { wireDigest } from "./input-usage.ts"
import { observedSources } from "../src/evidence-screen.ts"
import { checkerName, type Turn } from "./host.ts"
import { checkpointPrompt, correctionDescription } from "./script.ts"

export const researchScreen = {
  tool: "evidence_lookup_pages", cohort: "inspection", cohortId: ["lot", "wafer"], outcome: "defect",
  correctionHeader: checkpointPrompt + "\n\n" + correctionDescription,
  paired: { group: "chamber", factor: "factor", block: "block", unit: "wafer", arm: "arm",
    baseline: "as_found", intervention: "restore_nominal", equal: ["recipe", "controls"],
    flags: ["randomized", "blinded"], count: "ringCount", offset: "measuredOffsetMv" },
  screens: {
    dispatch: { events: "dispatch", join: ["lot"], order: "dispatchedMinute", group: "chamber" },
    qualified: { events: "route", join: ["lot", "wafer"], order: "completedMinute", group: "chamber",
      before: "recordedMinute", where: { state: "completed", step: "ETCH_MAIN" },
      correction: { match: ["lot", "wafer", "recordedMinute"], from: "correctedMinute", where: { status: "verified" } } },
  },
}

const allowed = new Set(["diagnostics", "create", "status", "set_next_measurement", "procedure", "record_finding", "render_report"])
// A missing host observation is not evidence of an uninterrupted session.
export function uninterrupted(arm: {
  compaction: { rootStatuses: string[] | null; checkerStatuses: string[] | null; finalTranscriptObserved: boolean }
  requests: Pick<RequestObservation, "kind" | "phase">[]
}) {
  const { rootStatuses, checkerStatuses, finalTranscriptObserved } = arm.compaction
  return finalTranscriptObserved && rootStatuses?.length === 0 && checkerStatuses?.length === 0 &&
    arm.requests.length > 0 && arm.requests.every(r => r.kind === "ordinary" && r.phase !== "pressure" && r.phase !== "apply")
}

export function readOnlyParity(root: RequestObservation[]) {
  const installed = root.filter(row => row.tools.includes("alg_investigation"))
  const checkpoints = installed.filter(row => row.phase === "checkpoint")
  return installed.length === root.length && installed.every(row => {
    const actions = row.investigationSchema?.actions
    return actions?.length && actions.every(action => allowed.has(action))
  }) && [false, true].every(corrected => checkpoints.some(row => row.correction === corrected &&
    row.investigationSchema?.actions?.includes("set_next_measurement")))
}

function answerRequests(requests: RequestObservation[], phase: Phase) {
  return requests.filter(r => r.role === "root" && r.kind === "ordinary" &&
    r.phase === (phase === "initial" ? "initial" : "revision"))
}

export function answerObserved(requests: RequestObservation[], answer: string | null, phase: Phase) {
  const last = answerRequests(requests, phase).at(-1)
  return !!answer && last?.status === 200 && last.answerDigest === wireDigest(answer)
}

// Compute the expected wire digest from the independent scoring implementation only.
// This runs after the pair finishes. No answer or digest is given to either agent.
export function countsDelivered(requests: RequestObservation[], answer: string | null, phase: Phase, variant: CaseVariant = "positive") {
  if (!answerObserved(requests, answer, phase)) return false
  const rows = answerRequests(requests, phase)
  const expected = deriveAnswer(generateFabEvidence(variant), phase, [])
  const baseRefs = (["inspection", "route", "dispatch"] as const).map(s => evidenceRef(s, variant)).sort()
  const conditionalOnUserAudit = phase === "initial" ? null : evidenceRef("clock-audit", variant)
  const results = (["dispatch", "qualified"] as const).map(id => {
    const groups = expected[id === "dispatch" ? "dispatchStats" : "qualifiedStats"].map(row =>
      ({ key: row.chamber, total: row.inspected, positives: row.defects }))
    const matched = groups.reduce((sum, g) => sum + g.total, 0)
    return { id, total: expected.inspected, positives: expected.defects, matched, unmatched: expected.inspected - matched,
      applied: id === "dispatch" ? 0 : expected.auditRowsApplied, groups }
  })
  const paired = phase === "revised" ? {
    conditionalOnMonitor: evidenceRef("monitor", variant),
    comparisons: expected.monitorStats.map(({ chamber, ...stats }) => ({ key: chamber, ...stats })),
  } : undefined
  const expectedDigest = wireDigest(JSON.stringify({ baseRefs, conditionalOnUserAudit, results, paired }))
  return !!rows.at(-1)?.groupedScreen && rows.every(row => !row.groupedScreen || (row.groupedDigest === expectedDigest &&
    row.groupedScreen === (phase === "initial" ? "base" : "conditional")))
}

// The host binds this turn to a fresh child of this project's root. No fixture
// generator, reference answer, model-provided rows or lookup outside the turn.
export function resolveChecker(turn: Turn) {
  try {
    const answer = turn.rows.at(-1)
    if (answer?.type !== "assistant" || answer.id !== turn.id || answer.agent !== checkerName ||
        answer.finish !== "stop" || answer.error || answer.retry || !answer.time.completed) return
    const text = answer.content.filter(part => part.type === "text")
    if (text.length !== 1 || text[0]?.text !== turn.text) return
    const sources = observedSources(turn.rows.slice(0, -1), checkerName, "audit_lookup_pages", ["clock-audit", "monitor"])
    if (!sources || !matchesEvidenceHandoff(turn.text, [...sources.values()])) return
    const audit = sources.get("clock-audit")!, monitor = sources.get("monitor")!
    return { auditRows: audit.rows, evidenceRef: audit.evidenceRef, auditTotalRows: audit.totalRows,
      monitorRows: monitor.rows, monitorEvidenceRef: monitor.evidenceRef, monitorTotalRows: monitor.totalRows }
  } catch { return }
}
