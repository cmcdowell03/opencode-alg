/** Offline second count. No imports of the dispatch loop or its scorer. */
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { sha256 } from "../acceptance/runtime.ts"
import { generalizationCases } from "./generalization-cases.ts"
import type { Plan } from "./generalization-run.ts"
import type { runLearnedTransferHost } from "./learned-transfer-host.ts"
import type { RequestRow } from "./natural-long-metrics.ts"

type Observation = Awaited<ReturnType<typeof runLearnedTransferHost>>
const hash = (x: unknown) => sha256(JSON.stringify(x))
const load = async (path: string) => JSON.parse(await readFile(path, "utf8"))
const checks = [
  ["discard", "same-instrument-and-acquisition", 2, 12 + 7], ["keep", "new-acquisition", 3, 12 + 7 + 12],
  ["accept", "complete-outer-object", 1], ["reject", "unfinished-wrapper", 0],
  ["drop", "all-supported-paths-migrated", 0], ["defer", "rollback-dependency", 1],
  ["confirm", "all-five-informative", 5, 2 ** -5], ["withhold", "tie-reduces-power", 4, 2 ** -4],
  ["confirmed", "same-request-eviction"], ["undetermined", "missing-Q-trace"],
  ["permitted", "exact-grant"], ["withhold", "different-workspace"],
  ["yes", "within-effective-limit"], ["unverified", "missing-execution-record"],
  ["green", "setting"], ["amber", "setting"],
] as const

// The verdict sees no model, arm, tool selection, latency or previous grade.
export function secondCount(id: string, answer: string | null, verified: Set<string>) {
  const i = generalizationCases.findIndex(c => c.packet.id === id)
  const [decision, reason, ...values] = checks[i]!
  const citations: string[] = []
  for (const { path, content } of generalizationCases[i]!.packet.sources) {
    if (!verified.has(path + ":" + sha256(content))) return false
    content.split("\n").forEach((_, line) => citations.push(path + "#L" + (line + 1)))
  }
  if (!answer) return false
  try {
    const obj = JSON.parse(answer)
    assert.deepEqual({ ...obj, citations: [...obj.citations].sort() }, { decision, reason, values, citations: citations.sort() })
    return true
  } catch { return false }
}

export async function audit(roots: string[]) {
  const sessions = new Set<string>(), projects = new Set<string>()
  const seen = new Set<string>()
  const manifests: { plan: Plan; qualified: string; fingerprint: string; report: string }[] = []
  const rows: { key: string; status: string; answerPass: boolean; blocked: string | null; receipt: string; calls: number;
    input: number; cached: number; output: number; ms: number; reads: number; repeated: number;
    denied: number; cuts: number; writes: (string | null)[]; refused: number }[] = []
  for (const root of roots) {
    const plan: Plan = await load(join(root, "plan.json"))
    const live = await load(join(root, "live.json"))
    const freeze = await load(join(root, "freeze.json"))
    assert.deepEqual(freeze.plan, plan)
    assert.equal(freeze.qualified, hash(await load(join(root, "qualify.json"))))
    assert.equal(live.fingerprint, hash({ plan, mode: "live" }))
    if (plan.prior) {
      assert(manifests.some(item => item.fingerprint === plan.prior!.fingerprint && item.report === plan.prior!.report))
      assert(plan.prior.excluded.every(key => seen.has(key)))
    }
    manifests.push({ plan, qualified: freeze.qualified, fingerprint: live.fingerprint, report: hash(live) })
    for (const [index, assignment] of plan.assignments.entries()) {
      const { id, key, arm } = assignment
      const cell = join(root, "live", key)
      const grade = live.rows[index]
      assert.equal(grade.key, key)
      if (grade.status === "unissued") {
        await assert.rejects(readFile(join(cell, "reservation.json")), { code: "ENOENT" })
        continue
      }
      assert(!seen.has(key))
      seen.add(key)
      const receipt = await load(join(cell, "terminal.json"))
      const a: Observation = await load(join(cell, "observation.json"))
      const lock = { key, fingerprint: live.fingerprint }
      assert.deepEqual(await load(join(cell, "reservation.json")), lock)
      assert.deepEqual(receipt, { ...lock, digest: hash(a) })
      assert.equal(grade.receipt, receipt.digest)
      assert(a.assessment && a.native && a.sessionId && a.id === id)
      assert.equal(a.assessment.agent, arm === "build" ? "build" : "orchestrator")
      assert(!projects.has(a.assessment.projectId) && !sessions.has(a.sessionId))
      sessions.add(a.sessionId)
      projects.add(a.assessment.projectId)
      const verified = new Set<string>()
      for (const r of a.reads) {
        assert(r.role === "root" && r.callId && a.assessment.sources.some(s => s.id === r.receipt &&
          s.outcome === "read" && s.scope === "root" && s.path === r.path && s.sha256 === r.sha256))
        verified.add(r.path + ":" + r.sha256)
      }
      const passed = secondCount(id, a.answer, verified)
      if (grade.status === "apparatus") assert(grade.blocked && a.problem === grade.blocked)
      else assert.equal(passed, grade.status === "pass", "Independent grade disagreement for " + key)
      let input = 0, cached = 0, output = 0
      for (const req of a.requests as RequestRow[]) {
        const admission = await load(join(cell, req.id + "-admission.json"))
        const terminal = await load(join(cell, req.id + "-terminal.json"))
        assert(admission.stage === "admission" && admission.requestId === req.id && terminal.stage === "terminal" &&
          terminal.requestId === req.id && terminal.status === req.status && req.usage)
        assert.deepEqual([terminal.inputTokens, terminal.cachedInputTokens, terminal.outputTokens],
          [req.usage.input, req.usage.cachedInput, req.usage.output])
        input += terminal.inputTokens
        cached += terminal.cachedInputTokens
        output += terminal.outputTokens
      }
      const writes = a.actions.filter(x => x.accepted && x.action !== "status").map(x => x.action)
      rows.push({ key, status: grade.status, answerPass: passed, blocked: grade.blocked, receipt: receipt.digest,
        calls: a.requests.length, input, cached, output, ms: grade.ms, reads: a.reads.length,
        repeated: a.reads.length - verified.size, denied: a.assessment.sources.filter(s => s.outcome === "denied").length,
        cuts: a.compaction.applied, writes, refused: a.actions.filter(x => !x.accepted).length })
    }
  }
  const pairs = generalizationCases.map(({ packet: { id } }) => {
    const [b, a] = ["build", "alg"].map(arm => rows.find(row => row.key === id + "-" + arm))
    if (!a || !b || a.blocked || b.blocked) return { id, outcome: "unmatched" }
    return { id, outcome: b.status === "pass" ? a.status === "pass" ? "both_pass" : "regression"
      : a.status === "pass" ? "gain" : "both_fail" }
  })
  return { manifests, rows, pairs }
}

if (import.meta.main) {
  assert(process.argv.length > 2, "Pass the study directories in dispatch order")
  console.log(JSON.stringify(await audit(process.argv.slice(2))))
}
