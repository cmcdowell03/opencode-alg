import { expect, test } from "bun:test"
import { graphReferences, graphSummary, handoffReference, investigationGraph, type GraphSnapshot } from "../src/investigation-graph.ts"
import type { SourceReceipt } from "../src/evidence-reads.ts"

function fixture(): GraphSnapshot {
  const row = (letter: string): SourceReceipt => ({ id: letter.repeat(64), reference: "x.md",
    messageId: "msg", tool: "reader" + letter, path: "x.md", callId: "call" + letter, sha256: letter.repeat(64), receipt: letter })
  const [a, b] = [row("a"), row("b")] as const
  return {
    address: { project: "project", incident: "incident", operation: "read-only", principal: "owner",
      session: "origin", decision: 3, evidence: 4, approval: "approved" },
    decision: { next_action: "private action", hypotheses: [{ id: "rejected", status: "refuted", statement: "private hypothesis",
      evidence_refs: [], other_evidence_refs: 0 }], contradictions: ["private contradiction"], other_contradictions: 0, other_hypotheses: 1 },
    evidence: { revision: 4, question: { findingId: "disputed", text: "check" },
      sources: [a, b].map(r => ({ ...r, references: [r], status: "inspected" })),
      findings: [
        { id: "active", attribution: "model", interpretation: "private reading", status: "supported", support: [a], counterevidence: [] },
        { id: "disputed", attribution: "model", interpretation: "uncertain", status: "contested", support: [a], counterevidence: [b] },
      ] },
  }
}
const access = { now: 10, current: () => true, methods: [{ digest: "method", finding: "active", receiptIds: ["a".repeat(64)] }] }

test("rebuild keeps scoped aliases distinct, conflicts and partial coverage visible, and only a digest in shadow", () => {
  const s = fixture()
  const view = investigationGraph(s, s.address, access)
  expect(view).toEqual(investigationGraph(JSON.parse(JSON.stringify(s)), s.address, access))
  expect(view).toMatchObject({ gaps: ["partial_decision"], methods: ["method"], rejected: ["rejected"], pending: "disputed" })
  expect(new Set(graphReferences(view).finding_refs.map(r => r.id)).size).toBe(2)
  expect(view.facts[1]?.against).toEqual(["b".repeat(64)])
  expect(JSON.stringify(graphSummary(view))).not.toMatch(/private|x\.md|reader|disputed/)
  s.evidence.sources[1]!.status = "changed"
  const changed = investigationGraph(s, s.address, access)
  expect(changed.facts[0]).toEqual(view.facts[0])
  expect(changed.facts[1]?.state).toBe("revalidate")
  expect(changed.gaps).toContain("source_changed")
  expect(changed.locator).not.toBe(view.locator)
  s.evidence.sources.splice(0, 1)
  expect(investigationGraph(s, s.address, access).methods).toEqual([])
})

test("an exact handoff does not delegate current read permission or survive revision and project drift", () => {
  const s = fixture()
  const reader = { ...s.address, session: "later" }
  const handoff = { reader, expires: 11, source: handoffReference(s) }
  expect(() => investigationGraph(s, reader, access)).toThrow("GRAPH_SCOPE")
  const allowed = { ...access, handoff }
  expect(investigationGraph(s, reader, allowed).methods).toEqual(["method"])
  expect(investigationGraph(s, reader, { ...allowed, current: () => false })).toMatchObject({ references: [], methods: [] })
  expect(() => investigationGraph(s, reader, { ...allowed, now: 11 })).toThrow()
  for (const mismatch of [{ project: "alias" }, { operation: "publish" }, { principal: "child" }, { approval: null },
    { incident: "other" }, { decision: 5 }, { evidence: 5 }]) {
    expect(() => investigationGraph(s, { ...reader, ...mismatch }, allowed)).toThrow()
  }
  s.decision.next_action = "superseded"
  expect(() => investigationGraph(s, reader, allowed)).toThrow()
})
