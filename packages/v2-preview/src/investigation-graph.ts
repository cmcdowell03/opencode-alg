import { createHash } from "node:crypto"
import { canonicalJson } from "../../../src/persistence.ts"
import type { V2InvestigationView } from "../core/investigation.ts"
import type { EvidenceReadView, SourceReceipt } from "./evidence-reads.ts"

export type GraphAddress = {
  project: string; session: string; principal: string; incident: string; operation: string
  decision: number; evidence: number; approval: string | null
}
export type GraphSnapshot = {
  address: GraphAddress
  decision: Pick<V2InvestigationView["decision"], "contradictions" | "hypotheses" | "next_action" |
    "other_contradictions" | "other_hypotheses">
  evidence: EvidenceReadView
}
export type Grant = { source: string; reader: GraphAddress; expires: number }
export type GraphAccess = {
  now: number; handoff?: Grant
  // Constructed by the host, never parsed from a tool call or model output.
  current: (row: SourceReceipt) => boolean
  methods?: readonly { digest: string; finding: string; receiptIds: readonly string[] }[]
}
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex")

// A locator does not grant access. A new session also needs explicit authority
// for this exact history and current permission for every dependency.
export function handoffReference({ address, decision, evidence }: GraphSnapshot) {
  return digest({ schema: 1, address, decision, evidence })
}

export function investigationGraph(snapshot: GraphSnapshot, reader: GraphAddress, access: GraphAccess) {
  const { address, decision, evidence } = snapshot
  const locator = handoffReference(snapshot)
  const { handoff } = access
  const sameSession = reader.session === address.session && reader.principal === address.principal
  if (address.evidence !== evidence.revision || !Number.isFinite(access.now) ||
      digest({ ...address, session: reader.session, principal: reader.principal }) !== digest(reader) ||
      (!sameSession && (!handoff || handoff.source !== locator || digest(handoff.reader) !== digest(reader) ||
        !Number.isFinite(handoff.expires) || handoff.expires <= access.now))) throw new Error("GRAPH_SCOPE_UNAVAILABLE")

  const gaps = new Set<string>()
  const receipts = new Map<string, SourceReceipt>()
  const ambiguous = new Set<string>()
  for (const source of evidence.sources) {
    if (source.status !== "inspected") { gaps.add("source_" + source.status); continue }
    for (const row of source.references) {
      if (row.tool !== source.tool || row.path !== source.path || row.sha256 !== source.sha256 ||
          !access.current(row)) { gaps.add("source_unavailable"); continue }
      if (receipts.has(row.id)) ambiguous.add(row.id)
      else receipts.set(row.id, row)
    }
  }
  if (ambiguous.size) gaps.add("duplicate_receipt")
  for (const id of ambiguous) receipts.delete(id)
  const linked = new Set<string>()
  const facts = evidence.findings.map(finding => {
    const links = [...finding.support, ...finding.counterevidence]
    const invalid = !!finding.invalidatedSources?.length || links.some(row => {
      const current = receipts.get(row.id)
      return !current || current.reference !== row.reference || current.tool !== row.tool ||
        current.path !== row.path || current.sha256 !== row.sha256
    })
    if (invalid) {
      gaps.add("revalidate_finding")
      return { id: finding.id, state: "revalidate" as const, support: [], against: [] }
    }
    for (const row of links) linked.add(row.id)
    if (finding.missingEvidence) gaps.add("missing_evidence")
    return { id: finding.id, state: finding.status, support: finding.support.map(r => r.id),
      against: finding.counterevidence.map(r => r.id) }
  })
  const methods = (access.methods ?? []).filter(method => {
    const origin = facts.find(f => f.id === method.finding && f.state === "supported")
    return origin && origin.support.length > 0 && digest([...origin.support].sort()) === digest([...method.receiptIds].sort())
  }).map(m => m.digest)
  if (decision.other_hypotheses || decision.other_contradictions) gaps.add("partial_decision")
  if (evidence.question && !facts.some(f => f.id === evidence.question?.findingId)) gaps.add("missing_finding")
  const pending = evidence.question?.findingId
  const ordered = [...receipts.values()].sort((a, b) => Number(linked.has(a.id)) - Number(linked.has(b.id)))
  const references = ordered.map(({ id, reference, tool, sha256 }) => ({ id, reference, tool, sha256 }))
  // Recorded hypotheses and contradictions locate issues. They cannot endorse a fact.
  return { locator, facts, references, methods, gaps: [...gaps].sort(), pending,
    rejected: decision.hypotheses.filter(h => h.status === "refuted").map(h => h.id),
    contradictions: decision.contradictions.map(digest), next: digest(decision.next_action) }
}

export type InvestigationGraph = ReturnType<typeof investigationGraph>

export function graphSummary(view: InvestigationGraph) {
  return { schema: 1, locator: view.locator, selection: digest(view), reasons: view.gaps,
    receipts: view.references.length, findings: view.facts.length,
    contested: view.facts.filter(f => f.state === "contested").length,
    rejected: view.rejected.length, methods: view.methods.length }
}

// A compact address book, never a second answer or a second active question.
// IDs are exact inputs accepted by EvidenceReadStore.resolve even for alias collisions.
export function graphReferences(view: InvestigationGraph) {
  const result = { finding_refs: [] as { id: string; source: string }[], more: view.references.length,
    gaps: view.gaps, contested: view.facts.filter(f => f.state === "contested").length }
  for (const row of view.references.slice(0, 6)) {
    const entry = { id: row.id, source: row.reference }
    if (Buffer.byteLength(JSON.stringify([...result.finding_refs, entry])) > 1024) break
    result.finding_refs.push(entry)
    result.more--
  }
  return result
}
