import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { V2InvestigationView } from "../core/investigation.ts"
import { runContainedPath } from "../../../src/store.ts"
import { publishReceipt, readReceipt } from "./journal.ts"
import { z } from "zod"
import { parseEvidenceObject } from "./child-audit.ts"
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
}).refine(p => {
  const screens = Object.values(p.screens)
  return (!p.paired || !!p.correctionHeader) && screens.length > 0 && screens.length <= 4 &&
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
// A relayed correction is a conditional input, never a native proof or a decision write.
export function evidenceScreen(policy: Policy, history: DeliveryHistory, owner: string) {
  try {
    const required = [policy.cohort, ...Object.values(policy.screens).map(s => s.events)]
    const sources = observedSources(history, owner, policy.tool, required)
    if (!sources) return
    const header = policy.correctionHeader
    const relays = history.flatMap(m => header && m.type === "user" && m.text.startsWith(header + "\n")
      ? [m.text.slice(header.length + 1)] : [])
    if (relays.length > 1) return
    const raw = relays.length ? parseEvidenceObject(relays[0]!) : undefined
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
      relayHash: relays.length ? digest(relays[0]) : null,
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
  previousCut: z.string().min(1).max(256).nullable() })
const lastCut = (history: DeliveryHistory) => [...history].reverse().find(m =>
  m.type === "compaction" && m.status === "completed")?.id ?? null

/** Snapshot conditional totals on an acknowledged decision only. Re-check authorization before
 * projecting. No source rows, user text, or model answers are persisted by this calculation. */
export function screenJournal(journal: { directory: string; runId: string }, policy: Policy, owner: string,
  scope: string[], view?: Pick<V2InvestigationView, "decision_revision" | "decision" | "procedurePin"> | null) {
  const key = view?.decision_revision && view.procedurePin ? digest([
    journal.runId, scope, owner, policy, view.procedurePin, view.decision_revision, view.decision.next_action,
  ]) : undefined
  const path = key && runContainedPath(journal.directory, journal.runId, "evidence", "screen-" + key + ".json")
  const retired = key && runContainedPath(journal.directory, journal.runId, "evidence", "retired-" + key + ".json")
  return {
    async save(history: DeliveryHistory) {
      if (!path) return
      const current = evidenceScreen(policy, history, owner)
      if (!current?.relayHash) return
      const data = receipt.parse({ ...current, previousCut: lastCut(history) })
      await publishReceipt(path, { data, digest: digest([key, data]) })
    },
    async project(history: DeliveryHistory) {
      const current = evidenceScreen(policy, history, owner)
      const render = (data: object) => screenLabel + "\n" + JSON.stringify(data)
      const saved = path ? await readReceipt(path, z.strictObject({ data: receipt, digest: hash })) : undefined
      if (!saved) return current && render(current.value)
      if (!retired || saved.digest !== digest([key, saved.data])) return
      const prefix = policy.correctionHeader + "\n"
      const changedRelay = history.some(m => m.type === "user" && m.text.startsWith(prefix) &&
        digest(m.text.slice(prefix.length)) !== saved.data.relayHash)
      if (changedRelay || (current && current.sourceHash !== saved.data.sourceHash)) {
        // A second handoff must not resurrect its predecessor when it leaves the window.
        await publishReceipt(retired, { retired: true })
        return
      }
      if (await readReceipt(retired, z.strictObject({ retired: z.literal(true) }))) return
      if (current?.relayHash) return render(current.value)
      if (!current && history.some(m => m.type === "assistant" &&
          m.content.some(p => p.type === "tool" && p.name === policy.tool))) return
      const cut = lastCut(history)
      if (!cut || cut === saved.data.previousCut || history.some(m => m.type === "user" && m.text.startsWith(prefix))) return
      return render(saved.data.value)
    },
  }
}
