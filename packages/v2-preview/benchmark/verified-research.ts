import { matchesEvidenceHandoff } from "../src/child-audit.ts"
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
