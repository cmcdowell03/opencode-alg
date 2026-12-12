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
  screens: {
    dispatch: { events: "dispatch", join: ["lot"], order: "dispatchedMinute", group: "chamber" },
    qualified: { events: "route", join: ["lot", "wafer"], order: "completedMinute", group: "chamber",
      before: "recordedMinute", where: { state: "completed", step: "ETCH_MAIN" },
      correction: { match: ["lot", "wafer", "recordedMinute"], from: "correctedMinute", where: { status: "verified" } } },
  },
}

const allowed = new Set(["diagnostics", "create", "status", "set_next_measurement", "procedure", "record_finding", "render_report"])
export function readOnlyParity(root: RequestObservation[]) {
  const installed = root.filter(row => row.tools.includes("alg_investigation"))
  const checkpoints = installed.filter(row => row.phase === "checkpoint")
  return installed.length === root.length && installed.every(row => {
    const actions = row.investigationSchema?.actions
    return actions?.length && actions.every(action => allowed.has(action))
  }) && [false, true].every(corrected => checkpoints.some(row => row.correction === corrected &&
    row.investigationSchema?.actions?.includes("set_next_measurement")))
}

// Compute the expected wire digest from the independent scoring implementation only.
// This runs after the pair finishes. No answer or digest is given to either agent.
export function countsDelivered(requests: RequestObservation[], answer: string | null, phase: Phase, variant: CaseVariant = "positive") {
  const rows = requests.filter(r => r.role === "root" && r.kind === "ordinary" &&
    r.phase === (phase === "initial" ? "initial" : "revision"))
  const last = rows.at(-1)
  if (!answer || !last || last.status !== 200 || last.answerDigest !== wireDigest(answer)) return false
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
  const expectedDigest = wireDigest(JSON.stringify({ baseRefs, conditionalOnUserAudit, results }))
  return !!last.groupedScreen && rows.every(row => !row.groupedScreen || (row.groupedDigest === expectedDigest &&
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
    return { auditRows: audit.rows, evidenceRef: audit.evidenceRef,
      monitorRows: monitor.rows, monitorEvidenceRef: monitor.evidenceRef }
  } catch { return }
}
