// Read-only analysis after dispatch. This module never starts a host or imports credentials.
import {readdir, readFile} from "node:fs/promises"
import {join} from "node:path"
import {isDeepStrictEqual as same} from "node:util"
import {fileDigest, sha256} from "../../acceptance/runtime.ts"
import {reviewChain} from "../decision-milestones.ts"
import {scoreScopePairs, type ScopeGradeRow} from "../decision-pairs.ts"
import {verificationPairs} from "../decision-replication.ts"
import {learnedTransferContextTokens, learnedTransferRequestMetrics} from "../learned-transfer-host.ts"
import type {RequestRow} from "../natural-long-metrics.ts"

type Pin = {model: string; directory: string; freeze: string}
type Receipt = Parameters<typeof reviewChain>[0]
type Row = ScopeGradeRow & {receipt: string; calls: number; usage: Receipt["metrics"]["usage"]}

const json = async (file: string) => JSON.parse(await readFile(file, "utf8"))
function requireEvidence(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}

// Writers may interleave different requests. For each request require exactly
// one admission followed by its matching terminal record, including cache use.
type UsageRows = readonly Pick<RequestRow, "id" | "phase" | "kind" | "status" | "usage">[]
export function verifyUsage(requests: ReadonlyMap<string, UsageRows>, log: string) {
  const entries = log.trim().split("\n").map(line => JSON.parse(line))
  let expected = 0
  for (const [id, rows] of requests) {
    requireEvidence(rows.length && new Set(rows.map(q => q.id)).size === rows.length, "REQUEST_IDENTITY")
    expected += 2 * rows.length
    for (const {id:requestId, phase, kind, status, usage} of rows) {
      const pair = entries.filter(e => e.id === id && e.requestId === requestId)
      requireEvidence(status === 200 && usage && same(pair, [
        {id, requestId, phase, kind, stage:"admission", status:null,
          inputTokens:null, cachedInputTokens:null, outputTokens:null},
        {id, requestId, phase, kind, stage:"terminal", status,
          inputTokens:usage.input, cachedInputTokens:usage.cachedInput ?? null, outputTokens:usage.output},
      ]), "PROVIDER_USAGE_MISMATCH")
    }
  }
  requireEvidence(entries.length === expected, "UNACCOUNTED_REQUEST")
}

export async function compareVerification(parent: string, pins: readonly Pin[]) {
  const {rows, digest} = await verificationPairs()
  const roster = rows.map(({entry, arm}) => ({id: entry.packet.id + "-" + arm, digest: sha256(JSON.stringify(entry.packet))}))
  const sessions = new Set<string>(), projects = new Set<string>()
  const studies = []
  let sharedPlan: unknown
  requireEvidence(pins.length >= 2 && new Set(pins.map(p => p.model)).size === pins.length, "MODEL_ROSTER")
  for (const pin of pins) {
    requireEvidence(/^[a-z0-9-]+$/.test(pin.directory), "STUDY_DIRECTORY")
    const root = join(parent, pin.directory)
    const frozen = join(root, "freeze.json")
    requireEvidence(await fileDigest(frozen) === pin.freeze, "FREEZE_DIGEST")
    const {plan, qualification} = await json(frozen)
    requireEvidence(plan.suite === "verification" && plan.model === pin.model &&
      plan.scope === digest && same(plan.roster, roster), "STUDY_IDENTITY")
    const normalized = {...plan, model: null}
    sharedPlan ??= normalized
    requireEvidence(same(sharedPlan, normalized), "MODEL_PLAN_DRIFT")
    const qualified = join(root, "qualify", "report.json")
    requireEvidence(await fileDigest(qualified) === qualification, "QUALIFICATION_DIGEST")

    async function recount(dir: string, live: boolean) {
      const report = await json(join(dir, "report.json"))
      requireEvidence(report.live === live && same(await json(join(dir, "plan.json")), plan) &&
        same(report.results.map((r: Row) => r.id), roster.map(r => r.id)), "REPORT_IDENTITY")
      const grades: Row[] = report.results
      const requests = new Map<string, UsageRows>()
      for (const [index, {entry, arm}] of rows.entries()) {
        const row = grades[index]!
        const base = join(dir, roster[index]!.id)
        requireEvidence(same(await json(base + ".issued.json"), {id: row.id}) &&
          same(await json(base + ".grade.json"), row) && await fileDigest(base + ".json") === row.receipt, "RECEIPT_MISMATCH")
        const r: Receipt = await json(base + ".json")
        const project = r.assessment?.projectId
        requireEvidence(r.native === live && r.id === entry.packet.id && row.arm === arm && r.problem === null &&
          r.arm === (arm === "build" ? "build" : "alg-off") && r.assessment?.agent === (arm === "build" ? "build" : "orchestrator"),
          "ASSIGNMENT_IDENTITY")
        requireEvidence(r.effectiveContext?.context === learnedTransferContextTokens && r.effectiveContext.output === plan.limits.outputTokens &&
          (arm === "build" ? !r.assessment?.bundleSha256 : r.assessment?.bundleSha256 === plan.runtime.bundleSha256) &&
          !r.saves.length && !r.proposal && !r.assessment?.outsideScope.length, "TREATMENT_DRIFT")
        requireEvidence(project && r.sessionId && !projects.has(project) && !sessions.has(r.sessionId), "REUSED_CONTEXT")
        projects.add(project)
        sessions.add(r.sessionId)
        const measured = learnedTransferRequestMetrics(r.requests, live, r.problem)
        requests.set(row.id, r.requests)
        requireEvidence(row.calls === measured.calls && same(row.usage, measured.usage) && row.calls <= plan.limits.calls &&
          (!live || measured.usage.complete), "INCOMPLETE_USAGE")
        const decision = entry.oracle.grade(entry.packet, r.answer ?? "", r.reads)
        const offers = r.requests.filter(q => q.phase === "final" && q.investigationSchema?.actions?.includes("check_decision"))
        const reviewOffered = offers.length > 0 && offers.every(q => q.investigationSchema?.requiresProposal)
        const derived = { ...reviewChain(r), decision, passed: decision.passed, reviewOffered }
        // Saved summaries omit undefined fields. Compare the JSON representation.
        requireEvidence(same({...row, ...JSON.parse(JSON.stringify(derived))}, row), "GRADE_MISMATCH")
        if (row.verified) {
          // The original runner checked its ephemeral idle journal. Recheck
          // the surviving action and generation against the delivered bytes.
          const last = r.actions.filter(a => a.action === "check_decision" && a.accepted).at(-1)
          requireEvidence(r.answer && last?.reviewOutcome === "supports" && last.attempt &&
            last.proposalSha256 === sha256(r.answer) && r.generations?.filter(g =>
              g.attempt === last.attempt && g.proposalSha256 === last.proposalSha256).length === 1, "DELIVERY_MISMATCH")
        }
      }
      if (live) verifyUsage(requests, await readFile(join(dir, "usage.jsonl"), "utf8"))
      const score = await scoreScopePairs(grades, "verification")
      requireEvidence(live ? score.gate === report.comparison.gate :
        grades.every(g => g.passed) && score.assignments.every(a => !a.issues.length), "INVALID_COMPARISON")
      const arms = (["build", "recovery", "review"] as const).map(arm => {
        const runs = grades.filter(g => g.arm === arm)
        return {arm, passed: runs.filter(r => r.passed).length, deliveredWithSupport: runs.filter(r => r.verified).length,
          calls: runs.reduce((sum, r) => sum + r.calls, 0), tokens: live ? runs.reduce((sum,r) => sum + r.usage.total!, 0) : null}
      })
      return {gate: live && score.gate, arms, ...score.verification, events: score.events, build: score.build,
        recovery: score.recovery, issues: score.assignments.filter(a => a.issues.length).map(({id, issues}) => ({id, issues}))}
    }

    await recount(join(root, "qualify"), false)
    const dir = join(root, "live")
    const files = await readdir(dir).catch(error => {
      if (error.code === "ENOENT") return [] as string[]
      throw error
    })
    const issues = files.filter(name => name.endsWith(".issued.json")).sort()
    requireEvidence(same(issues, roster.slice(0, issues.length).map(r => r.id + ".issued.json").sort()), "ISSUANCE_ORDER")
    for (const file of files) {
      if (file === "plan.json" || file === "usage.jsonl" || file === "report.json") continue
      const id = file.replace(/(?:\.(?:summary|grade|issued))?\.json$/, "")
      requireEvidence(issues.includes(id + ".issued.json"), "MISSING_ISSUANCE")
    }
    const result = files.includes("report.json") ? await recount(dir, true) : undefined
    studies.push({model:pin.model, qualified:rows.length, issued:issues.length, expected:rows.length,
      status: result ? result.gate ? "passed" : "failed" : issues.length ? "incomplete" : "not-issued", result})
  }
  return {problems: new Set(rows.map(r => r.entry.packet.id)).size, studies, passed: studies.every(s => s.result?.gate === true)}
}

if (import.meta.main) {
  const parent = process.argv[2]
  if (!parent || process.argv.length !== 3) throw new Error("Expected the parent directory of the frozen studies")
  const pins = await json(join(import.meta.dir, "../../evidence/decision-verification-roster.json"))
  const result = await compareVerification(parent, pins)
  console.log(JSON.stringify(result, null, 2))
  if (!result.passed) process.exitCode = 1
}
