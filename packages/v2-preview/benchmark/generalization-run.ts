import assert from "node:assert/strict"
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { hostVersion } from "../acceptance/host.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { generalizationCases, gradeCase, type PublicCase, type VerifiedRead } from "./generalization-cases.ts"
import { learnedTransferContextTokens, learnedTransferNativeLimits, runLearnedTransferHost } from "./learned-transfer-host.ts"
import { requireFrozen, transferProtocol, writeOnce } from "./learned-transfer-protocol.ts"
import { nativeModel, parseNativeAuthImport } from "./native-provider.ts"
import { fixtureProject } from "./turn-routing-host.ts"

type Arm = "build" | "alg"
type Mode = "qualify" | "live"
type Row = { key: string; arm: Arm; id: string }
type Observation = Awaited<ReturnType<typeof runLearnedTransferHost>>
type Packet = { answer: string | null; reads: VerifiedRead[] }
const hash = (x: unknown) => sha256(JSON.stringify(x))
const load = async (p: string) => JSON.parse(await readFile(p, "utf8"))

export function roster(cohort: string) {
  assert(["first", "remaining", "pressure"].includes(cohort))
  return generalizationCases.flatMap(c => {
    const selected = cohort === "pressure" ? ["reconciliation", "incident"].includes(c.group)
      : (c.group === "reconciliation") === (cohort === "first")
    if (!selected) return []
    const arms: Arm[] = c.changed ? ["alg", "build"] : ["build", "alg"]
    return arms.map(arm => ({ key: c.packet.id + "-" + arm, arm, id: c.packet.id }))
  })
}

async function manifest(binary: string, bundle: string, version: string, model: string, cohort: string) {
  // Share the pilot's runtime and harness hashing without its cases or intervention.
  const { runtime, platform, arch, bun, harnessSha256, packageLock } =
    await transferProtocol(binary, bundle, version, model, learnedTransferNativeLimits)
  const assignments = roster(cohort)
  const fixtures = generalizationCases.filter(c => assignments.some(r => r.id === c.packet.id))
  return {
    schema: 1, protocol: await fileDigest(join(import.meta.dir, "generalization-protocol.md")),
    runtime, platform, arch, bun, harnessSha256, packageLock, model, cohort, assignments,
    context: learnedTransferContextTokens, limits: learnedTransferNativeLimits,
    maxProviderCalls: assignments.length * learnedTransferNativeLimits.calls,
    fixtures: fixtures.map(c => ({ id: c.packet.id, publicInput: hash(c.packet), reference: hash(c.expected) })),
    scope: "public-read-only-diagnosis", profiles: { build: "stock Build", alg: "orchestrator with read-only graph, learning disabled" },
    primary: "decision, causal reason, exact measures and current verified citations",
    stop: "no automatic retries, stop dispatch on apparatus failure, mismatched identity or limits",
  }
}
export type Plan = Awaited<ReturnType<typeof manifest>> & { prior?: { fingerprint: string; excluded: string[]; report: string } }

async function maybe(p: string) {
  try { return await load(p) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return undefined
  }
}

// A terminal observation may be regraded without starting a host. A reservation
// without one is never sufficient evidence for resubmission.
export async function reserve(dir: string, key: string, fingerprint: string) {
  const cell = join(dir, key)
  await mkdir(cell, { mode: 0o700 })
  const file = await open(join(cell, "reservation.json"), "wx", 0o600)
  try { await file.writeFile(JSON.stringify({ key, fingerprint })); await file.sync() }
  finally { await file.close() }
  return cell
}

function grade(c: PublicCase, packet: Packet) {
  return gradeCase(c, packet.answer, packet.reads)
}

function problem(a: Observation, row: Row, live: boolean, plan: Plan) {
  if (a.problem) return a.problem
  const agent = row.arm === "alg" ? "orchestrator" : "build"
  const audit = a.assessment
  if (audit?.agent !== agent || audit.bundleSha256 !== (row.arm === "alg" ? plan.runtime.bundleSha256 : "")) return "OWNER"
  if (a.reads.some(r => !audit.sources.some(s => s.id === r.receipt && s.outcome === "read" && s.scope === "root" &&
    s.path === r.path && s.sha256 === r.sha256))) return "SOURCE_SCOPE"
  if (!a.sessionId || a.native !== live || a.id !== row.id || a.arm !== (row.arm === "alg" ? "alg-off" : "build")) return "IDENTITY"
  if (!a.answerId || !a.requests.length || a.requests.some(r => r.role !== "root" ||
    r.kind === "ordinary" && (!!r.investigationSchema !== (row.arm === "alg")))) return "SCOPE"
  if (live && (!a.metrics.usage.complete || !a.metrics.usage.cacheComplete ||
    a.requests.some(r => !("sessionID" in r) || r.sessionID !== a.sessionId ||
      (r.kind === "ordinary" && (!("agent" in r) || r.agent !== agent))))) return "USAGE_OR_AGENT"
  return null
}

export async function recount(plan: Plan, dir: string, mode: Mode) {
  const fingerprint = hash({ plan, mode })
  const rows: (Row & { status: string; [key: string]: unknown })[] = []
  const sessions = new Set<string>()
  const projects = new Set<string>()
  for (const row of plan.assignments) {
    const cell = join(dir, row.key)
    const lock = await maybe(join(cell, "reservation.json"))
    const receipt = await maybe(join(cell, "terminal.json"))
    if (!receipt) {
      const exists = await readdir(cell).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return false
      })
      rows.push({ ...row, status: exists ? "outcome_unknown" : "unissued" })
      continue
    }
    assert.deepEqual(lock, { key: row.key, fingerprint })
    const a: Observation = await load(join(cell, "observation.json"))
    assert.deepEqual(receipt, { key: row.key, fingerprint, digest: hash(a) })
    const c = generalizationCases.find(c => c.packet.id === row.id)!
    assert.equal(plan.fixtures.find(f => f.id === row.id)?.publicInput, hash(c.packet))
    assert.equal(plan.fixtures.find(f => f.id === row.id)?.reference, hash(c.expected))
    const packet: Packet = { answer: a.answer, reads: a.reads }
    const blocked = problem(a, row, mode === "live", plan)
    if (a.assessment) {
      assert(!projects.has(a.assessment.projectId), "Project reuse")
      projects.add(a.assessment.projectId)
    }
    const status = blocked ? "apparatus" : grade(c, packet)
    if (a.sessionId) {
      assert(!sessions.has(a.sessionId), "Session reuse")
      sessions.add(a.sessionId)
    }
    rows.push({ ...row, status, blocked, receipt: receipt.digest, calls: a.requests.length, reads: a.reads.length,
      repeated: a.reads.length - new Set(a.reads.map(r => r.sha256 + "/" + r.path)).size,
      actions: a.actions.map(x => x.action), cuts: a.compaction.applied, ms: Math.round(a.elapsedMs), usage: a.metrics.usage })
  }
  const pairs = plan.fixtures.map(({ id }) => {
    const results = rows.filter(r => r.id === id)
    if (results.length !== 2 || results.some(r => ["apparatus", "outcome_unknown", "unissued"].includes(r.status))) return { id, outcome: "unmatched" }
    const [b, g] = ["build", "alg"].map(arm => results.some(r => r.arm === arm && r.status === "pass"))
    return { id, outcome: b ? g ? "both_pass" : "regression" : g ? "gain" : "both_fail" }
  })
  return { fingerprint, mode, scripted: mode === "qualify", scope: plan.scope, rows, pairs }
}

// A separately qualified continuation may spend only unissued slots from a
// stopped study. Never infer a free slot from a missing terminal record.
export async function continuation(plan: Plan, parent: string): Promise<Plan> {
  const old: Plan = await load(join(parent, "plan.json"))
  const { harnessSha256: _, prior, ...locked } = old
  const { harnessSha256: __, ...current } = plan
  const eligible = current.assignments.filter(r => !prior?.excluded.includes(r.key))
  assert.deepEqual(locked, { ...current, assignments: eligible, maxProviderCalls: eligible.length * current.limits.calls },
    "Only the requalified harness may change")
  const qualified = await recount(old, join(parent, "qualify"), "qualify")
  await requireFrozen(join(parent, "freeze.json"), { plan: old, qualified: hash(qualified) })
  const report = await recount(old, join(parent, "live"), "live")
  await requireFrozen(join(parent, "live.json"), report)
  assert(!report.rows.some(r => r.status === "outcome_unknown"), "Unknown dispatch")
  const issued = report.rows.filter(r => r.status !== "unissued").map(r => r.key)
  const excluded = [...(prior?.excluded ?? []), ...issued]
  const assignments = plan.assignments.filter(r => !excluded.includes(r.key))
  assert(issued.length && assignments.length, "No stopped prefix to continue")
  return { ...plan, assignments, maxProviderCalls: assignments.length * plan.limits.calls,
    prior: { fingerprint: report.fingerprint, excluded, report: hash(report) } }
}

async function run() {
  const { values } = parseArgs({ options: { host: { type: "string" }, package: { type: "string" }, study: { type: "string" },
    mode: { type: "string" }, cohort: { type: "string" }, model: { type: "string" },
    prior: { type: "string" }, "allow-model-calls": { type: "boolean" }, "auth-stdin": { type: "boolean" } } })
  const mode = values.mode
  assert(values.study && mode)
  const study = resolve(values.study)
  const frozen = join(study, "freeze.json")
  if (mode === "recount" || mode === "recount-live") {
    const plan: Plan = await load(join(study, "plan.json"))
    assert.deepEqual(plan.assignments, roster(plan.cohort).filter(r => !plan.prior?.excluded.includes(r.key)))
    const from = mode === "recount" ? "qualify" : "live"
    const report = await recount(plan, join(study, from), from)
    const path = join(study, from + ".json")
    if (await maybe(path)) await requireFrozen(path, report)
    else if (report.rows.every(r => !["unissued", "outcome_unknown"].includes(r.status))) await writeOnce(path, report)
    console.log(JSON.stringify(report.pairs))
    return
  }
  assert((mode === "qualify" || mode === "live") && values.host && values.package && values.model && values.cohort)
  const live = mode === "live"
  assert(!!values["allow-model-calls"] === live && !!values["auth-stdin"] === live)
  nativeModel(values.model)
  const [binary, bundle] = await Promise.all([realpath(values.host), realpath(values.package)])
  const scratch = await mkdtemp(join(tmpdir(), "alg-generalization-"))
  try {
    const version = await hostVersion(binary, join(scratch, "version"))
    const base = await manifest(binary, bundle, version, values.model, values.cohort)
    const plan = values.prior ? await continuation(base, values.prior) : base
    const fingerprint = hash({ plan, mode })
    if (!live) {
      await mkdir(study, { mode: 0o700 })
      await writeOnce(join(study, "plan.json"), plan)
    } else {
      const q = await recount(plan, join(study, "qualify"), "qualify")
      assert(q.rows.every(r => r.status === "pass"))
      await requireFrozen(frozen, { plan, qualified: hash(q) })
    }
    const authImport = live ? parseNativeAuthImport(await Bun.stdin.text()) : undefined
    const dir = join(study, mode)
    await mkdir(dir, { mode: 0o700 })
    if (live && values.prior) await writeOnce(join(values.prior, "continuation.json"), { fingerprint })
    for (const row of plan.assignments) {
      const c = generalizationCases.find(c => c.packet.id === row.id)!
      const root = join(scratch, row.key)
      const project = await fixtureProject(root)
      const cell = await reserve(dir, row.key, fingerprint)
      const a = await runLearnedTransferHost({
        binary, bundle, project, root, arm: row.arm === "alg" ? "alg-off" : "build", fixture: c.packet,
        assessment: plan.cohort === "pressure" ? "pressure" : "direct",
        ...(live ? { model: values.model, authImport, onNativeReceipt: async event =>
          writeOnce(join(cell, event.requestId + "-" + event.stage + ".json"), event) }
          : { scripted: { answer: JSON.stringify(c.expected) } }),
      })
      await writeOnce(join(cell, "observation.json"), a)
      await writeOnce(join(cell, "terminal.json"), { key: row.key, fingerprint, digest: hash(a) })
      const failure = problem(a, row, live, plan)
      console.log(row.key, failure ?? "observed", a.requests.length)
      if (failure) break
    }
    const report = await recount(plan, dir, mode)
    await writeOnce(join(study, mode + ".json"), report)
    assert.deepEqual(await manifest(binary, bundle, version, values.model, values.cohort), base)
    assert(!report.rows.some(r => ["apparatus", "outcome_unknown", "unissued"].includes(r.status)), "Incomplete assignments")
    if (!live) {
      assert(report.rows.every(r => r.status === "pass"), "Scripted qualification failed")
      await writeOnce(frozen, { plan, qualified: hash(report) })
    }
    console.log(JSON.stringify(report.pairs))
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }) }
}
if (import.meta.main) await run()
