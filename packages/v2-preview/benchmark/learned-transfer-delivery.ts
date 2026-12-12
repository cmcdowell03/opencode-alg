import { isDeepStrictEqual } from "node:util"
import type { SessionMessageInfo } from "@opencode/client"
import { algTool, asObject, owner, parseObject } from "../acceptance/host.ts"
import { sha256 } from "../acceptance/runtime.ts"
import { parseLearningDiagnostic } from "../src/learning-diagnostic.ts"
import type { RequestRow } from "./natural-long-metrics.ts"
import { hostRequestTime } from "./compaction.ts"
import { wireTextParts } from "./skill-delivery.ts"
import type { Message } from "./transport.ts"

type Read = { callId: string; path: string; messageId: string; receipt?: string; sha256?: string }
type Diagnostic = NonNullable<ReturnType<typeof parseLearningDiagnostic>>
type Boundary = { callId: string; action: "create" | "status"; afterVerifiedRead: boolean;
  variant: Diagnostic["variant"] | "unknown"; reason: Diagnostic["reason"] | "unknown" }

// The first subsequent owner request is the opportunity to act. Repeated history on
// later requests cannot retroactively prove that the original hint was actionable.
export function observeLearningDelivery(rows: readonly SessionMessageInfo[] | undefined, requests: readonly RequestRow[],
  inputs: ReadonlyMap<number, readonly Message[]>, reads: readonly Read[], runtime: string, timeOrigin: number) {
  const ordinary = requests.filter(row => row.kind === "ordinary" && row.role === "root")
    .sort((a, b) => a.startedAtMs - b.startedAtMs || a.id - b.id)
  const supported = new Set<string>()
  const deliveries: { action: string; callId: string; receiptSha256: string; nextRequestId: number | null;
    matched: boolean; actionable: boolean }[] = []
  const boundaries: Boundary[] = []
  const eligibleRequests = new Set<number>()
  let receiptHints = 0
  const requestOffers = ordinary.filter(row => row.investigationSchema?.postReadFindingHint)
    .map(row => ({ requestId: row.id, readCallId: null as string | null }))
  const resets = (rows ?? []).flatMap(row => row.type === "user" || row.type === "compaction" ? [row.time.created] : [])
  let supportedBoundaries = 0
  for (const message of rows ?? []) {
    if (message.type === "user" || message.type === "compaction") supported.clear()
    if (message.type !== "assistant" || message.agent !== owner || message.error) continue
    for (const part of message.content) {
      if (part.type !== "tool" || part.executed || part.state.status !== "completed" || part.time.completed == null) continue
      if (part.name === "sources_discovery_read") {
        const read = reads.find(read => read.messageId === message.id && read.callId === part.id)
        if (read) supported.add(read.path)
        if (runtime && read?.receipt && read.sha256) {
          const completed = part.time.completed
          const next = ordinary.find(row => hostRequestTime(row, timeOrigin) >= completed)
          if (next && next.status === 200 && next.finishedAtMs !== null && next.investigationSchema?.actions?.includes("record_finding") &&
              !resets.some(at => at >= completed && at <= hostRequestTime(next, timeOrigin))) {
            const verified = inputs.get(next.id)?.some(item => item.role === "tool" && item.tool_call_id === read.callId &&
              wireTextParts(item.content).some(text => {
                const value = parseObject(text)
                return value?.path === read.path && value.receipt === read.receipt && typeof value.content === "string" &&
                  sha256(value.content) === read.sha256
              }))
            if (verified) {
              eligibleRequests.add(next.id)
              const offer = requestOffers.find(row => row.requestId === next.id)
              if (offer && !next.investigationSchema.malformedFindingHint) offer.readCallId ??= read.callId
            }
          }
        }
        continue
      }
      const action = asObject(part.state.input)?.action
      if (part.name !== algTool) continue
      const raw = part.state.content.find(item => item.type === "text")?.text
      const receipt = raw && parseObject(raw)
      if (receipt && Object.hasOwn(receipt, "learning_opportunity")) receiptHints++
      if (action !== "create" && action !== "status") continue
      if (!raw || !receipt || !runtime || receipt.runtimeSha256 !== runtime || receipt.ok !== true) continue
      const afterVerifiedRead = supported.size > 0
      if (afterVerifiedRead) supportedBoundaries++
      const hint = asObject(receipt.learning_opportunity)
      const support = hint?.support
      const validHint = hint?.action === "record_finding" && Number.isSafeInteger(hint.expected_decision_revision) &&
        hint.expected_decision_revision === receipt.decision_revision && typeof receipt.decision_revision === "number" &&
        receipt.decision_revision >= 0 && typeof hint.guidance === "string" && hint.guidance.length > 0 &&
        Buffer.byteLength(hint.guidance) <= 192 && Array.isArray(support) &&
        support.length > 0 && support.length <= 3 && new Set(support).size === support.length &&
        support.every(ref => typeof ref === "string")
      const diagnostic = parseLearningDiagnostic(asObject(part.state.metadata)?.algLearning)
      // An offer can be present even when the benchmark cannot attest its support.
      const consistent = diagnostic && (action === "create") === (diagnostic.variant === "create") &&
        (diagnostic.reason === "offered" ? validHint : !Object.hasOwn(receipt, "learning_opportunity"))
      boundaries.push({ callId: part.id, action, afterVerifiedRead,
        variant: consistent ? diagnostic.variant : "unknown", reason: consistent ? diagnostic.reason : "unknown" })
      if (!validHint || !support.every(ref => supported.has(ref))) continue
      const completed = part.time.completed
      const next = ordinary.find(row => hostRequestTime(row, timeOrigin) >= completed)
      const matched = !!next && next.status === 200 && next.finishedAtMs !== null && !!inputs.get(next.id)?.some(
        item => item.role === "tool" && item.tool_call_id === part.id &&
          wireTextParts(item.content).some(text => isDeepStrictEqual(parseObject(text), receipt)))
      deliveries.push({action, callId: part.id, receiptSha256: sha256(raw), nextRequestId: next?.id ?? null,
        matched, actionable: matched && !!next?.investigationSchema?.actions?.includes("record_finding")})
    }
  }
  const delivered = new Set(deliveries.filter(row => row.actionable).map(row => row.nextRequestId!))
  for (const offer of requestOffers) if (offer.readCallId !== null) delivered.add(offer.requestId)
  return {
    receipts: deliveries.length, requestOffers, wireRequests: delivered.size, firstRequestId: ordinary.find(row => delivered.has(row.id))?.id ?? null,
    receiptHints, firstEligibleRequestId: ordinary.find(row => eligibleRequests.has(row.id))?.id ?? null,
    wireObserved: rows !== undefined && ordinary.length > 0 &&
      ordinary.every(row => inputs.has(row.id) && row.status === 200 && row.finishedAtMs !== null),
    supportedBoundaries, deliveries, boundaries,
  }
}
