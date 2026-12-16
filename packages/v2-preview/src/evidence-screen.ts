import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { V2InvestigationView } from "../core/investigation.ts"
import { runContainedPath } from "../../../src/store.ts"
import { publishReceipt, readReceipt } from "./journal.ts"
import { z } from "zod"
import { matchesEvidenceHandoff, parseEvidenceObject, verifiedChildTurn } from "./child-audit.ts"
import { TOOL } from "./host.ts"
import { groupedLatest } from "./evidence-aggregate.ts"
import { pairedCounts, pairedPolicy, pairedResults } from "./paired-counts.ts"
import type { DeliveryHistory } from "./delivery.ts"

const name = z.string().regex(/^[\w.-]{1,80}$/)
const ref = z.string().regex(/^[\w.:-]{1,128}$/)
const keys = z.array(name).min(1).max(8)
const where = z.record(name, z.union([z.string().max(128), z.boolean()]))
const screen = z.strictObject({
  events: name, join: keys, order: name, group: name, where: where.optional(), before: name.optional(),
  correction: z.strictObject({ match: keys, from: name, where }).optional(),
}).refine(s => !s.correction || (s.before && s.correction.match.includes(s.before) &&
  Object.keys(s.correction.where).length > 0))
export const evidenceScreenSchema = z.strictObject({
  tool: name, cohort: name, cohortId: keys, outcome: name,
  screens: z.record(name, screen),
  correctionHeader: z.string().min(1).max(512).optional(),
  paired: pairedPolicy.optional(),
  nativeChecker: z.strictObject({ agent: name, tool: name, audit: name, monitor: name,
    graphReview: z.literal(true).optional() }).optional(),
}).refine(p => {
  const screens = Object.values(p.screens)
  const child = p.nativeChecker
  return (!child || (!!p.paired && child.tool !== p.tool && child.tool !== TOOL && child.audit !== child.monitor)) &&
    (!p.paired || !!p.correctionHeader) && screens.length > 0 && screens.length <= 4 &&
    screens.some(s => !!s.correction) === !!p.correctionHeader &&
    screens.every(s => !s.correction || p.cohortId.every(key => s.correction!.match.includes(key)))
})
type Policy = z.output<typeof evidenceScreenSchema>
const rows = z.array(z.record(name, z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]))).max(1024)
const auditRelay = z.object({ auditRows: rows, evidenceRef: ref, baseRefs: z.array(ref).min(1).max(5) })
const pairedRelay = auditRelay.extend({
  auditTotalRows: z.number().int(), monitorTotalRows: z.number().int().positive(), monitorRows: rows, monitorEvidenceRef: ref,
}).strict().refine(r => r.auditRows.length === r.auditTotalRows && r.monitorRows.length === r.monitorTotalRows &&
  r.monitorEvidenceRef !== r.evidenceRef && !r.baseRefs.includes(r.monitorEvidenceRef))
const pageSchema = z.strictObject({
  source: name, evidenceRef: ref, totalRows: z.number().int().min(0).max(1024),
  rows, offset: z.number().int().nonnegative(), nextCursor: z.string().min(1).max(512).nullable(),
})
const lookup = z.strictObject({ status: z.literal("ok"), op: z.literal("lookup"), queryId: ref.optional(),
  pages: z.array(pageSchema).min(1).max(8) })
type Page = z.output<typeof pageSchema>
type Read = Pick<Page, "source" | "evidenceRef" | "totalRows" | "rows">

/** Materialize only actual, complete, same-reader native results. Replays cannot fill a gap. */
export function observedSources(history: DeliveryHistory, agent: string, tool: string, required: string[]) {
  const sources = new Map<string, Read>()
  const cursors = new Map<string, number>()
  let remaining = 512 * 1024
  if (history.length > 512) return
  for (const message of history) {
    if (message.type !== "assistant" || message.agent !== agent || message.error || message.retry) continue
    for (const call of message.content) {
      if (call.type !== "tool" || call.name !== tool || call.state.status !== "completed") continue
      const { input, content, metadata } = call.state
      if (call.executed || metadata?.truncated || content.length !== 1 || content[0]?.type !== "text") return
      const text = content[0].text
      if ((remaining -= Buffer.byteLength(text)) < 0) return
      const result = parseEvidenceObject(text)
      if (result.status === "unavailable") continue
      const { pages } = lookup.parse(result)
      const requested = z.strictObject({ pages: z.array(z.strictObject({
        source: name, cursor: z.string().nullish(), limit: z.number().int().positive().nullish(),
      })).max(8) }).parse(input).pages
      // Replayed batches can arrive in their original order. Match a bijection using
      // the source and already-issued cursor, independent of the tool's array order.
      const pending = new Map<string, typeof requested[number]>()
      for (const req of requested) {
        const offset = req.cursor == null ? 0 : cursors.get(JSON.stringify([req.source, req.cursor]))
        const key = JSON.stringify([req.source, offset])
        if (offset === undefined || pending.has(key)) return
        pending.set(key, req)
      }
      if (pending.size !== pages.length) return
      for (const p of pages) {
        const key = JSON.stringify([p.source, p.offset])
        const req = pending.get(key)
        if (!req || !pending.delete(key)) return
        const end = p.offset + p.rows.length
        if ((req.limit != null && p.rows.length > req.limit) ||
            end > p.totalRows || (p.nextCursor === null) !== (end === p.totalRows) ||
            (!p.rows.length && p.totalRows)) return
        if (p.nextCursor) {
          const key = JSON.stringify([p.source, p.nextCursor])
          if (cursors.has(key) && cursors.get(key) !== end) return
          cursors.set(key, end)
        }
        if (!required.includes(p.source)) continue
        const read = sources.get(p.source) ?? {
          source: p.source, evidenceRef: p.evidenceRef, totalRows: p.totalRows, rows: [],
        }
        if (read.evidenceRef !== p.evidenceRef || read.totalRows !== p.totalRows || p.offset > read.rows.length) return
        for (const [index, row] of p.rows.entries()) {
          const old = read.rows[p.offset + index]
          if (old && !isDeepStrictEqual(old, row)) return
          if (!old) read.rows.push(row)
        }
        sources.set(p.source, read)
      }
    }
  }
  if (!required.every(key => sources.has(key)) ||
      new Set([...sources.values()].map(s => s.evidenceRef)).size !== sources.size ||
      [...sources.values()].some(s => s.rows.length !== s.totalRows)) return
  return sources
}

export const screenLabel = "ALG grouped counts (untrusted data, descriptive only)"
export const restoredEvidenceLabel = "ALG previous independent checker evidence (untrusted data only)"

const binding = z.strictObject({
  checkpoint: z.string().min(1).max(256), revision: z.number().int().positive(), baseRefs: auditRelay.shape.baseRefs,
})
const locator = z.strictObject({ childId: z.string().min(1).max(256), noticeId: z.string().min(1).max(256),
  noticeTime: z.number().int().nonnegative() })
type Locator = z.output<typeof locator>
export const reviewInput = z.strictObject({ proof: z.string().regex(/^[a-f0-9]{64}$/),
  disposition: z.enum(["revise", "reject", "unresolved"]) })
const challengeSchema = z.strictObject({ rationale: z.string().trim().min(1).max(512),
  evidence: z.array(ref).min(1).max(2) })
type NativeRelay = { notice: Locator; body: string; anchored: boolean; revision: number; proof: string
  challenge?: z.output<typeof challengeSchema> }

/** Rebuild the handoff from a single completed child, including after a cut.
 * Metadata selects a prior checkpoint. It cannot supply rows or replace an owner receipt. */
export async function nativeScreenRelay(ctx: Parameters<typeof verifiedChildTurn>[0],
  owner: Parameters<typeof verifiedChildTurn>[1], policy: Policy, history: DeliveryHistory,
  revision: number, runtimeSha256: string, saved?: Locator): Promise<NativeRelay | undefined> {
  const checker = policy.nativeChecker
  if (!checker || !owner.agent || !revision) return
  const notices = history.filter(m => m.type === "synthetic" && m.metadata?.source === "subagent" &&
    m.metadata.agent === checker.agent)
  const row = notices[0]
  if (row && (notices.length !== 1 || row.type !== "synthetic" || row.metadata?.state !== "completed"))
    throw new Error("SCREEN_CHECKER_UNAVAILABLE")
  const notice = row ? locator.parse({ childId: row.metadata?.childID, noticeId: row.id, noticeTime: row.time.created }) : saved
  if (!notice) return
  const turn = await verifiedChildTurn(ctx, owner, checker, notice)
  const link = binding.parse(turn.child.metadata?.algScreen)
  const prior = row ? history.slice(0, history.indexOf(row)) : []
  const calls = prior.flatMap(m => m.type === "assistant" && m.agent === owner.agent && !m.error && !m.retry
    ? m.content.filter(p => p.type === "tool" && p.name === TOOL && p.id === link.checkpoint) : [])
  const checkpoint = calls[0]
  if (revision !== link.revision && revision !== link.revision + 1) throw new Error("SCREEN_CHECKPOINT_CHANGED")
  if (checkpoint) {
    if (calls.length !== 1 || checkpoint.type !== "tool" || checkpoint.executed || checkpoint.state.status !== "completed" ||
        checkpoint.state.metadata?.truncated || checkpoint.state.content.length !== 1 ||
        checkpoint.state.content[0]?.type !== "text" || !timestampValid(checkpoint.time.completed) ||
        checkpoint.time.completed >= turn.child.time.created ||
        !z.object({ action: z.literal("set_next_measurement") }).safeParse(checkpoint.state.input).success)
      throw new Error("SCREEN_CHECKPOINT_UNVERIFIED")
    const result = parseEvidenceObject(checkpoint.state.content[0].text)
    if (result.ok !== true || result.runtimeSha256 !== runtimeSha256 || result.decision_revision !== link.revision ||
        (checker.graphReview && (result.outcome !== "recorded" ||
          !z.object({ expected_decision_revision: z.literal(link.revision - 1) }).safeParse(checkpoint.state.input).success)))
      throw new Error("SCREEN_CHECKPOINT_UNVERIFIED")
    if (prior.some(m => m.type === "assistant" && m.content.some(p => p.type === "tool" &&
        p.name === policy.tool && (p.time.completed ?? Infinity) > checkpoint.time.completed!)))
      throw new Error("SCREEN_COHORT_CHANGED")
  }
  const sources = observedSources(turn.history, checker.agent, checker.tool, [checker.audit, checker.monitor])
  let handoff = turn.text
  let challenge: NativeRelay["challenge"]
  if (checker.graphReview) {
    const { challenge: raw, ...claims } = parseEvidenceObject(turn.text)
    handoff = JSON.stringify(claims)
    if (raw !== undefined) {
      challenge = challengeSchema.parse(raw)
      const refs = new Set([...(sources?.values() ?? [])].map(s => s.evidenceRef))
      if (new Set(challenge.evidence).size !== challenge.evidence.length ||
          challenge.evidence.some(id => !refs.has(id))) throw new Error("SCREEN_CHECKER_UNVERIFIED")
    }
  }
  if (!sources || !matchesEvidenceHandoff(handoff, [...sources.values()])) throw new Error("SCREEN_CHECKER_UNVERIFIED")
  const audit = sources.get(checker.audit)!, monitor = sources.get(checker.monitor)!
  const body = JSON.stringify({ auditRows: audit.rows, evidenceRef: audit.evidenceRef, auditTotalRows: audit.totalRows,
    monitorRows: monitor.rows, monitorEvidenceRef: monitor.evidenceRef, monitorTotalRows: monitor.totalRows,
    baseRefs: link.baseRefs.slice().sort() })
  return { body, notice, anchored: !!checkpoint, revision: link.revision, ...(challenge && { challenge }),
    proof: digest([notice, link.checkpoint, link.revision, turn.answer.id, body,
      ...(checker.graphReview ? [owner.projectID, owner.id, runtimeSha256, challenge ?? null] : [])]) }
}

function timestampValid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

// A relayed correction is a conditional input, never a native proof or a decision write.
export function evidenceScreen(policy: Policy, history: DeliveryHistory, owner: string, native?: NativeRelay) {
  try {
    const required = [policy.cohort, ...Object.values(policy.screens).map(s => s.events)]
    const sources = observedSources(history, owner, policy.tool, required)
    if (!sources) return
    const header = policy.correctionHeader
    const relays = history.flatMap(m => header && m.type === "user" && m.text.startsWith(header + "\n")
      ? [m.text.slice(header.length + 1)] : [])
    if (relays.length > 1 || (policy.nativeChecker && relays.length)) return
    const body = native?.body ?? relays[0]
    const raw = body !== undefined ? parseEvidenceObject(body) : undefined
    const monitor = policy.paired && raw ? pairedRelay.parse(raw) : undefined
    const relay = monitor ?? (raw && auditRelay.parse(raw))
    const baseRefs = [...sources.values()].map(s => s.evidenceRef).sort()
    if (relay && (!isDeepStrictEqual([...relay.baseRefs].sort(), baseRefs) || baseRefs.includes(relay.evidenceRef))) return
    const results = Object.entries(policy.screens).map(([id, { events, correction, ...options }]) => {
      const counts = groupedLatest({ ...options, cohort: sources.get(policy.cohort)!.rows,
        cohortId: policy.cohortId, outcome: policy.outcome, events: sources.get(events)!.rows,
        ...(correction && relay && { corrections: { ...correction, rows: relay.auditRows } }) })
      if (counts.groups.some(g => !ref.safeParse(g.key).success)) throw new Error("Unsafe group key")
      return { id, ...counts }
    })
    const paired = policy.paired && monitor ? {
      conditionalOnMonitor: monitor.monitorEvidenceRef, comparisons: pairedCounts(policy.paired, monitor.monitorRows),
    } : undefined
    const value = { baseRefs, conditionalOnUserAudit: relay?.evidenceRef ?? null, results, ...(paired && { paired }) }
    return JSON.stringify(value).length <= 4096 ? {
      value, sourceHash: digest([...sources.values()].sort((a, b) => a.source.localeCompare(b.source))),
      relayHash: native?.proof ?? (relays.length ? digest(relays[0]) : null),
    } : undefined
  } catch { return }
}

const count = z.number().int().min(0).max(1024)
const savedScreen = z.strictObject({
  baseRefs: z.array(ref).min(1).max(5), conditionalOnUserAudit: ref,
  results: z.array(z.strictObject({ id: name, total: count, positives: count, matched: count, unmatched: count,
    applied: count, groups: z.array(z.strictObject({ key: ref, total: count, positives: count })).max(64),
  })).min(1).max(4),
  paired: z.strictObject({ conditionalOnMonitor: ref, comparisons: pairedResults }).optional(),
})
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex")

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const receipt = z.strictObject({ value: savedScreen, sourceHash: hash, relayHash: hash,
  notice: locator.optional(),
  previousCut: z.string().min(1).max(256).nullable() })
const lastCut = (history: DeliveryHistory) => [...history].reverse().find(m =>
  m.type === "compaction" && m.status === "completed")?.id ?? null

/** Snapshot conditional totals on an acknowledged decision only. Re-check authorization before
 * projecting. No source rows, user text, or model answers are persisted by this calculation. */
export function screenJournal(journal: { directory: string; runId: string }, policy: Policy, owner: string,
  scope: string[], view?: Pick<V2InvestigationView, "decision_revision" | "decision" | "procedurePin"> &
    Partial<Pick<V2InvestigationView, "decisionSources">> | null) {
  const linked = view?.decisionSources?.review
  const integrated = policy.nativeChecker?.graphReview
  const key = view?.decision_revision && view.procedurePin ? digest([
    journal.runId, scope, owner, policy, view.procedurePin, view.decision_revision, view.decision.next_action,
  ]) : undefined
  const path = key && runContainedPath(journal.directory, journal.runId, "evidence", "screen-" + key + ".json")
  const retired = key && runContainedPath(journal.directory, journal.runId, "evidence", "retired-" + key + ".json")
  const envelope = z.strictObject({ data: receipt, digest: hash })
  async function snapshot() {
    const saved = path ? await readReceipt(path, envelope) : undefined
    if (saved && saved.digest !== digest([key, saved.data])) throw new Error("SCREEN_RECEIPT_UNVERIFIED")
    return saved?.data
  }
  async function retire() {
    if (retired) await publishReceipt(retired, { retired: true })
  }
  return {
    async locatorAfterCut(history: DeliveryHistory) {
      const checker = policy.nativeChecker
      if (!checker || !path) return
      // A new or failed checker must not let a previous success reappear after the next cut.
      const notices = history.filter(m => m.type === "synthetic" && m.metadata?.source === "subagent" &&
        m.metadata.agent === checker.agent)
      const cut = lastCut(history)
      if ((!cut && !notices.length) || !retired || await readReceipt(retired, z.strictObject({ retired: z.literal(true) }))) return
      const saved = await snapshot()
      if (saved?.notice && notices.some(m => m.type === "synthetic" &&
          (m.id !== saved.notice?.noticeId || m.metadata?.childID !== saved.notice.childId || m.metadata?.state !== "completed"))) {
        await retire()
        return
      }
      if (saved && cut && cut !== saved.previousCut) return saved.notice
    },
    async save(history: DeliveryHistory, native?: NativeRelay) {
      if (!path || (native && (!native.anchored || (native.revision + 1 !== view?.decision_revision &&
          !(integrated && native.revision === view?.decision_revision))))) return
      const current = evidenceScreen(policy, history, owner, native)
      if (!current?.relayHash) return
      if (integrated && (!native || (native.revision !== view?.decision_revision &&
          (linked?.proof !== native.proof || linked.sourceHash !== current.sourceHash)))) return
      const data = receipt.parse({ ...current, previousCut: lastCut(history), ...(native && { notice: native.notice }) })
      await publishReceipt(path, { data, digest: digest([key, data]) })
    },
    async resolution(history: DeliveryHistory, native: NativeRelay | undefined, input: z.output<typeof reviewInput>) {
      if (!integrated || !native || !path || native.revision !== view?.decision_revision ||
          native.proof !== input.proof || !await this.project(history, native)) throw new Error("SCREEN_REVIEW_UNVERIFIED")
      const saved = await snapshot()
      if (!saved || saved.relayHash !== native.proof) throw new Error("SCREEN_REVIEW_UNVERIFIED")
      return { ...input, sourceHash: saved.sourceHash, kind: native.challenge ? "challenge" as const : "relay" as const }
    },
    async project(history: DeliveryHistory, native?: NativeRelay) {
      const current = evidenceScreen(policy, history, owner, native)
      const render = (data: object) => screenLabel + "\n" + JSON.stringify(data)
      const saved = await snapshot()
      if (integrated && native && native.revision !== view?.decision_revision &&
          (linked?.proof !== native.proof || linked.sourceHash !== saved?.sourceHash)) return
      if (!saved) {
        if (native && (!native.anchored || native.revision !== view?.decision_revision)) return
        return current && render(current.value)
      }
      if (!retired) return
      if (policy.nativeChecker && native?.proof !== saved.relayHash) {
        if (native) await retire()
        return
      }
      const prefix = policy.correctionHeader + "\n"
      const changedRelay = history.some(m => m.type === "user" && m.text.startsWith(prefix) &&
        digest(m.text.slice(prefix.length)) !== saved.relayHash)
      if (changedRelay || (current && current.sourceHash !== saved.sourceHash)) {
        // A second handoff must not resurrect its predecessor when it leaves the window.
        await retire()
        return
      }
      if (await readReceipt(retired, z.strictObject({ retired: z.literal(true) }))) return
      if (current?.relayHash) return render(current.value)
      if (!current && history.some(m => m.type === "assistant" &&
          m.content.some(p => p.type === "tool" && p.name === policy.tool))) return
      const cut = lastCut(history)
      if (!cut || cut === saved.previousCut || history.some(m => m.type === "user" && m.text.startsWith(prefix))) return
      return render(saved.value)
    },
  }
}
