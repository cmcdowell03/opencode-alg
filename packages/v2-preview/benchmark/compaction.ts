import { sha256 } from "../acceptance/runtime.ts"
import type { SessionMessageInfo } from "@opencode/client"

export const summaryHash = (text: string) => sha256(text.replace(/\s+/g, " ").trim())

export type RequestObservation = {
  id: number
  kind: "summary" | "ordinary"
  role: "root" | "checker" | "other"
  phase: string | null
  startedAtMs: number
  /** Sample wall time for joins with OpenCode's persisted timestamps. Durations use the monotonic clock. */
  startedAtEpochMs?: number
  finishedAtMs: number | null
  stale: boolean
  oldSummary: boolean
  correction: boolean
  skill: boolean
  tools: string[]
  /** Actual UTF-8 HTTP request body length. Scripted usage fields do not measure input tokens. */
  requestBytes?: number
  investigationSchema?: { bytes: number; offersResult: boolean; offersDispatch: boolean; actions?: string[]; checkpointRevision?: number;
    createShape?: "action_only" | "shared_fields" | null; createExample?: boolean; requiresProposal?: boolean;
    statusSourcePath?: boolean; statusDetail?: boolean; postReadFindingHint?: boolean; malformedFindingHint?: boolean } | null
  calculatedFieldCount?: number
  groupedScreen?: "base" | "conditional" | "invalid" | null
  groupedDigest?: string
  answerDigest?: string
  status: number | null
  scriptOutcome?: string
  summaryResponseSha256?: string | null
  summaryReturnsStale?: boolean
}

export function hostRequestTime(row: RequestObservation, origin: number) {
  // Older saved observations only contain process-relative time.
  return row.startedAtEpochMs ?? origin + row.startedAtMs
}

export type CompactionWitness = {
  before: string[]
  releasedAtMs?: number
  summary?: RequestObservation
  correctedAtMs?: number
  whileHeld?: RequestObservation
  concurrentAnswerId?: string
  concurrentAnswerAtMs?: number
  applied?: Extract<SessionMessageInfo, { type: "compaction"; status: "completed" }>
  appliedAtMs?: number
  next?: RequestObservation
  answerId?: string
}

/** Require an ordinary root response while the prior summary request is still held.
 * A parallel child or an automatic completion row alone can also occur with foreground compaction.
 */
export function assessCompaction(w: CompactionWitness) {
  const { summary, whileHeld, correctedAtMs, applied, appliedAtMs, next, answerId } = w
  const checks = {
    oldInputInFlight: summary?.kind === "summary" && summary.role === "root" && summary.stale && !summary.correction,
    rootProgressWhileSummaryInFlight: !!summary && !!whileHeld && !!w.concurrentAnswerId &&
      w.concurrentAnswerAtMs !== undefined && w.concurrentAnswerAtMs > summary.startedAtMs &&
      (w.releasedAtMs === undefined || w.concurrentAnswerAtMs < w.releasedAtMs) &&
      (summary.finishedAtMs === null || w.concurrentAnswerAtMs < summary.finishedAtMs) && whileHeld.kind === "ordinary" &&
      whileHeld.role === "root" && whileHeld.status === 200 && whileHeld.finishedAtMs !== null &&
      whileHeld.finishedAtMs > summary.startedAtMs &&
      (summary.finishedAtMs === null || whileHeld.finishedAtMs < summary.finishedAtMs),
    correctionDurableBeforeSummaryResponse: !!summary && correctedAtMs !== undefined &&
      correctedAtMs > summary.startedAtMs && summary.finishedAtMs !== null && correctedAtMs < summary.finishedAtMs &&
      (w.releasedAtMs === undefined || correctedAtMs < w.releasedAtMs),
    newAutomaticCompactionApplied: !!applied && applied.reason === "auto" && !w.before.includes(applied.id) &&
      appliedAtMs !== undefined && summary?.finishedAtMs !== null && summary?.finishedAtMs !== undefined &&
      summary.finishedAtMs <= appliedAtMs && summary.summaryResponseSha256 === summaryHash(applied.summary),
    oldSummaryDeliveredWithCorrection: !!next && next.kind === "ordinary" && next.role === "root" &&
      next.oldSummary && next.correction && !!applied && !!summary &&
      summary.finishedAtMs !== null && summary.finishedAtMs <= next.startedAtMs,
    nextActualAnswer: !!answerId && next?.status === 200 && next.finishedAtMs !== null,
  }
  return {
    status: Object.values(checks).every(Boolean) ? "OBSERVED" as const : "NOT_OBSERVED" as const,
    checks, oldRequest: summary?.id ?? null, correctionAtMs: correctedAtMs ?? null,
    ...(w.releasedAtMs !== undefined && { releasedAtMs: w.releasedAtMs }),
    concurrentAnswerId: w.concurrentAnswerId ?? null, concurrentRootRequest: whileHeld?.id ?? null, compactionId: applied?.id ?? null,
    appliedAtMs: appliedAtMs ?? null, answerRequest: next?.id ?? null, answerId: answerId ?? null,
  }
}
