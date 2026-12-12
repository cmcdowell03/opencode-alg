import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { V2InvestigationView } from "../core/investigation.ts"
import { createWorkbench } from "../benchmark/workbench.ts"
import { checkerName, type Turn } from "../benchmark/host.ts"
import { answerObserved, countsDelivered, readOnlyParity, researchScreen, resolveChecker, uninterrupted } from "../benchmark/verified-research.ts"
import { screenDelivery, wireDigest } from "../benchmark/input-usage.ts"
import type { RequestObservation } from "../benchmark/compaction.ts"
import { matchesEvidenceHandoff } from "../src/child-audit.ts"
import type { DeliveryHistory } from "../src/delivery.ts"
import { evidenceScreen, screenJournal } from "../src/evidence-screen.ts"

const owner = "orchestrator"
const withRelay = (h: DeliveryHistory, text: string) => [...h,
  { type: "user", text: researchScreen.correctionHeader + "\n" + text }] as DeliveryHistory

function fixture(variant: "positive" | "negative" = "positive") {
  const w = createWorkbench({ variant })
  function fetch(scope: "root" | "checker", sources: string[]) {
    const lookups = []
    const refs = new Map<string, { source: string; evidenceRef: string; totalRows: number }>()
    for (const source of sources) {
      let cursor: string | null = null
      do {
        const input: { pages: { source: string; cursor: string | null }[] } = { pages: [{ source, cursor }] }
        const result = scope === "checker" ? w.checkerCall("lookup_pages", input) : w.call("lookup_pages", input)
        if (result.status !== "ok" || result.op !== "lookup") throw new Error("Unexpected fixture failure")
        const page = result.pages[0]!
        cursor = page.nextCursor
        refs.set(source, { source, evidenceRef: page.evidenceRef, totalRows: page.totalRows })
        lookups.push({ type: "assistant", agent: scope === "checker" ? checkerName : owner, finish: "tool-calls",
          time: { completed: 1 }, content: [{ type: "tool", name: scope === "checker" ? "audit_lookup_pages" : researchScreen.tool,
            state: { status: "completed", input, content: [{ type: "text", text: JSON.stringify(result) }] } }] })
      } while (cursor)
    }
    return { lookups, refs: [...refs.values()] }
  }
  const root = fetch("root", ["inspection", "dispatch", "route"])
  const child = fetch("checker", ["clock-audit", "monitor"])
  const text = JSON.stringify({ sources: child.refs })
  const answer = { id: "msg_answer", type: "assistant", agent: checkerName, finish: "stop",
    time: { completed: 2 }, content: [{ type: "text", text }] }
  const turn = { id: answer.id, text, rows: [...child.lookups, answer] } as unknown as Turn
  const relay = JSON.stringify({ ...resolveChecker(turn), baseRefs: root.refs.map(r => r.evidenceRef) })
  return { history: root.lookups as unknown as DeliveryHistory, turn, relay, refs: child.refs }
}

test("native page reads produce exact grouped counts without ranking chambers or deciding causality", () => {
  const { history, relay } = fixture()
  const before = evidenceScreen(researchScreen, history, owner)!.value
  expect(before.results[0]).toMatchObject({ total: 36, positives: 15, matched: 36, applied: 0,
    groups: [{ key: "ETCH-04", total: 24, positives: 15 }, { key: "ETCH-08", total: 12, positives: 0 }] })
  expect(before.results[1]).toMatchObject({ matched: 35, unmatched: 1, applied: 0 })
  const after = evidenceScreen(researchScreen, withRelay(history, relay), owner)!.value
  expect(after.results[1]).toMatchObject({ matched: 35, unmatched: 1, applied: 6, groups: [
    { key: "ETCH-02", total: 14, positives: 9 }, { key: "ETCH-07", total: 10, positives: 4 },
    { key: "ETCH-09", total: 11, positives: 2 },
  ] })
  expect(after).not.toHaveProperty("confirmedRoot")
  expect(before).not.toHaveProperty("paired")
  expect(after.paired?.comparisons).toEqual([
    { key: "ETCH-02", factor: "EDGE_BIAS_OFFSET", pairs: 6, reductions: 6, increases: 0, ties: 0, pValue: 1 / 64 },
    { key: "ETCH-07", factor: "EDGE_BIAS_OFFSET", pairs: 6, reductions: 1, increases: 2, ties: 3, pValue: 7 / 8 },
  ])
  expect(evidenceScreen(researchScreen, history.slice(1), owner)).toBeUndefined()
  expect(evidenceScreen(researchScreen, history, "other")).toBeUndefined()
  expect(evidenceScreen(researchScreen, withRelay(history, JSON.stringify({ ...JSON.parse(relay), baseRefs: [] })), owner)).toBeUndefined()
  expect(evidenceScreen(researchScreen, [...history, ...history], owner)?.value).toEqual(before)
})

test("paired inputs need complete, independently referenced readings and can move across the decision threshold", () => {
  const { history, relay } = fixture("negative")
  const row = JSON.parse(relay)
  const read = (change: object) => evidenceScreen(researchScreen, withRelay(history, JSON.stringify({ ...row, ...change })), owner)
  expect(read({})?.value.paired?.comparisons[0]).toMatchObject({ reductions: 5, ties: 1, pValue: 1 / 32 })
  for (const change of [{ monitorEvidenceRef: row.evidenceRef }, { monitorEvidenceRef: row.baseRefs[1] },
    { monitorRows: row.monitorRows.slice(2) }, { auditRows: row.auditRows.slice(1) }, { monitorTotalRows: undefined },
    { monitorRows: [], monitorTotalRows: 0 }, { pValue: 0 }]) expect(read(change)).toBeUndefined()
  const legacy = { ...researchScreen, paired: undefined }
  const old = evidenceScreen(legacy, withRelay(history, relay), owner)?.value
  expect(old?.results[1]?.applied).toBe(6)
  expect(old).not.toHaveProperty("paired")
})

test("reasoning measurements exclude a summary, pressure or missing host trace on either side", () => {
  const compaction = { rootStatuses: [], checkerStatuses: [], finalTranscriptObserved: true }
  const requests = [{ kind: "ordinary", phase: "revision" }] as const
  expect(uninterrupted({ compaction, requests: [...requests] })).toBe(true)
  for (const change of [{ rootStatuses: null }, { checkerStatuses: ["failed"] }, { rootStatuses: ["completed"] },
    { finalTranscriptObserved: false }]) expect(uninterrupted({ compaction: { ...compaction, ...change }, requests: [...requests] })).toBe(false)
  expect(uninterrupted({ compaction, requests: [{ kind: "summary", phase: null }] })).toBe(false)
  expect(uninterrupted({ compaction, requests: [{ kind: "ordinary", phase: "pressure" }] })).toBe(false)
})

test("checker refs cannot invent rows, hide extra fields, duplicate keys or substitute another reader", () => {
  const { turn, refs } = fixture()
  expect(resolveChecker(turn)?.monitorRows).toHaveLength(24)
  expect(resolveChecker({ ...turn, rows: turn.rows.slice(1) })).toBeUndefined()
  expect(matchesEvidenceHandoff(JSON.stringify({ sources: refs.slice().reverse() }), refs)).toBe(true)
  for (const text of [turn.text + " extra", '{"sources":[],' + turn.text.slice(1),
    JSON.stringify({ sources: [refs[0], refs[0]] }), JSON.stringify({ sources: refs, auditRows: [] }),
    JSON.stringify({ sources: [refs[0], { ...refs[1], totalRows: 0 }] })]) {
    expect(matchesEvidenceHandoff(text, refs)).toBe(false)
  }
})

test("reordered cached pages retain the same source bindings and duplicate request keys cannot qualify", () => {
  const { turn } = fixture()
  const service = createWorkbench()
  const pages = [{ source: "monitor" }, { source: "clock-audit" }]
  const output = service.checkerCall("lookup_pages", { pages })
  const batch = (requests: typeof pages) => ({
    ...turn, rows: [{ type: "assistant", agent: checkerName, content: [{ type: "tool", name: "audit_lookup_pages",
      state: { status: "completed", input: { pages: requests }, content: [{ type: "text", text: JSON.stringify(output) }] } }] },
    turn.rows.at(-1)] as unknown as Turn["rows"],
  })
  expect(resolveChecker(batch([...pages].reverse()))?.monitorRows).toHaveLength(24)
  expect(resolveChecker(batch([pages[0]!, pages[0]!]))).toBeUndefined()
})

test("count delivery requires a single exact block on the request that produced the graded answer", () => {
  const { history, relay } = fixture()
  const current = evidenceScreen(researchScreen, withRelay(history, relay), owner)!.value
  const block = (value: object) => ({ role: "user", content: "ALG grouped counts (untrusted data, descriptive only)\n" + JSON.stringify(value) })
  const request = { phase: "revision", role: "root", kind: "ordinary", status: 200,
    answerDigest: wireDigest("report"), ...screenDelivery([block(current)]) } as RequestObservation
  expect(countsDelivered([request], "report", "revised")).toBe(true)
  const build = { ...request, groupedScreen: null }
  expect(answerObserved([build], "report", "revised")).toBe(true)
  expect(answerObserved([build], "report", "initial")).toBe(false)
  expect(answerObserved([build, { ...build, status: 500 }], "report", "revised")).toBe(false)
  expect(answerObserved([{ ...build, role: "checker" }], "report", "revised")).toBe(false)
  expect(answerObserved([build], "other", "revised")).toBe(false)
  expect(countsDelivered([request], "different", "revised")).toBe(false)
  expect(countsDelivered([request, { ...request, groupedScreen: null }], "report", "revised")).toBe(false)
  for (const blocks of [[block(current), block({ ...current, conditionalOnUserAudit: null })],
    [block({ ...current, conditionalOnUserAudit: undefined })], [block({ ...current, baseRefs: ["other"] })],
    [block({ ...current, paired: undefined })], [block({ ...current, paired: { ...current.paired, conditionalOnMonitor: "stale" } })],
    [block({ ...current, results: [{ total: 1 }] })]]) {
    expect(countsDelivered([{ ...request, ...screenDelivery(blocks) }], "report", "revised")).toBe(false)
  }
  const checkpoint = (correction: boolean, actions = ["set_next_measurement"]) =>
    ({ tools: ["alg_investigation"], phase: "checkpoint", correction, investigationSchema: { actions } }) as RequestObservation
  expect(readOnlyParity([checkpoint(false), checkpoint(true)])).toBe(true)
  expect(readOnlyParity([checkpoint(false), checkpoint(true, [])])).toBe(false)
  expect(readOnlyParity([checkpoint(false), checkpoint(true, ["dispatch"])])).toBe(false)
})

test("post-compaction counts require an acknowledged snapshot in the same project, owner, approval and revision", async () => {
  const directory = await mkdtemp(join(tmpdir(), "screen-"))
  try {
    const { history, relay } = fixture()
    const view = { decision_revision: 2, decision: { next_action: "verify" },
      procedurePin: { sha256: "approved" } } as V2InvestigationView
    const open = (revision = 2, scope = "pinned") =>
      screenJournal({ directory, runId: "screen-test" }, researchScreen, owner, [scope], { ...view, decision_revision: revision })
    const cut = [{ id: "compacted", type: "compaction", status: "completed" }] as unknown as DeliveryHistory
    const revised = withRelay(history, relay)
    const calculated = await open().project(revised)
    expect(calculated).toContain('"applied":6')
    expect(calculated).toContain('"pValue":0.875')
    expect(calculated).not.toContain("monitorRows")
    expect(await open().project(cut)).toBeUndefined()
    await open().save(revised)
    expect(await open().project(cut)).toEqual(calculated)
    expect(await open().project([...cut, ...history])).toEqual(calculated)
    expect(await open(1).project(cut)).toBeUndefined()
    expect(await open(2, "revoked").project(cut)).toBeUndefined()
    expect(await open().project([])).toBeUndefined()
    expect(await open().project([...cut, history[0]!])).toBeUndefined()
    await open(3).save([...cut, ...revised])
    expect(await open(3).project(cut)).toBeUndefined()
    expect(await open().project(withRelay(cut, "{}"))).toBeUndefined()
    expect(await open().project(cut)).toBeUndefined()
  } finally { await rm(directory, { recursive: true, force: true }) }
})
