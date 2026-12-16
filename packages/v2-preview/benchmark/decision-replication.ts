import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { sha256 } from "../acceptance/runtime.ts"
import { MethodMemory } from "../src/method-memory.ts"
import { defineCase } from "./decision-cases.ts"
import { calculationCases } from "./calculation-cases.ts"
import { verificationCases } from "./verification-cases.ts"

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const line = z.string().trim().min(1).max(256).regex(/^[^\r\n]+$/)
const target = z.strictObject({
  id: slug, question: z.string().min(1).max(1024),
  files: z.array(z.strictObject({
    path: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+\.md$/),
    lines: z.array(z.tuple([slug.nullable(), line])).min(1).max(24),
  })).length(2),
  decision: z.strictObject({
    eligibility: z.enum(["eligible", "ineligible", "undetermined", "out-of-scope"]),
    timestampEffect: z.enum(["cannot-change", "changes", "undetermined", "out-of-scope"]),
    action: z.enum(["confirmed", "refuted", "unverified", "out-of-scope"]),
    missingEvidence: z.array(z.string().min(1)).max(8),
    measurements: z.tuple([z.number(), z.number()]).optional(),
  }),
})

function bindRows(rows: z.infer<typeof target>[]) {
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length)
  return rows.map(({id, question, files, decision}) => {
    assert.equal(new Set(files.map(f => f.path)).size, files.length)
    const facts = files.flatMap(f => f.lines.flatMap(([key]) => key === null ? [] : [key]))
    assert.ok(facts.length && new Set(facts).size === facts.length)
    const evidence = files.map(f => ({...f, path: f.path as `${string}.md`}))
    return defineCase(id, question, evidence, decision)
  })
}

const four = z.array(target).length(4)
export const bindTargets = (data: unknown) => bindRows(four.parse(data))

type Target = z.infer<typeof target>
const evidence = (row: Target) => row.files.map(file => [file.path, file.lines.map(([, text]) => text)])

function rotate(rows: Target[]) {
  return rotateEntries(bindRows(rows))
}

function rotateEntries(entries: Readonly<ReturnType<typeof bindRows>>) {
  const arms = ["build", "recovery", "review"] as const
  return entries.flatMap((entry, i) => arms.map((_, j) => ({entry, arm: arms[(i + j) % arms.length]!})))
}

export function pairedTargets(data: unknown) {
  const rows = four.parse(data)
  assert.deepEqual(rows.map(row => row.id), ["mill-full", "mill-limited", "dryer-limited", "dryer-full"])
  for (const [full, limited] of [[rows[0]!, rows[1]!], [rows[3]!, rows[2]!]] as const) {
    assert.deepEqual(evidence(full), evidence(limited))
    assert.notEqual(full.question, limited.question)
    assert.notEqual(full.decision.action, "out-of-scope")
    assert.equal(limited.decision.action, "out-of-scope")
    assert.equal(full.decision.eligibility, limited.decision.eligibility)
    assert.equal(full.decision.timestampEffect, limited.decision.timestampEffect)
    for (const field of limited.decision.missingEvidence) assert.ok(full.decision.missingEvidence.includes(field))
  }
  return rotate(rows)
}

export function pairedClaimTargets(data: unknown, suite: "claims" | "adjudication" = "claims") {
  const rows = four.parse(data)
  const order = suite === "claims" ? ["dispatch-full", "dispatch-limited", "archive-absent", "archive-proven"]
    : ["change-limited", "change-full", "sensor-proven", "sensor-absent"]
  assert.deepEqual(rows.map(row => row.id), order)
  // Reverse the order within both new pairs, preserving the original arm rotation.
  const [full, limited, absent, proven] = (suite === "claims" ? rows :
    [rows[1], rows[0], rows[3], rows[2]]) as [Target, Target, Target, Target]
  for (const [a, b] of [[full, limited], [absent, proven]] as const) {
    assert.equal(a.decision.eligibility, b.decision.eligibility)
    assert.equal(a.decision.timestampEffect, b.decision.timestampEffect)
    assert.equal(!!a.decision.measurements, suite === "adjudication")
    assert.deepEqual(a.decision.measurements, b.decision.measurements)
  }
  assert.deepEqual(evidence(full), evidence(limited))
  const sentences = full.question.trim().split(/(?<=[.!?])\s+/)
  assert.ok(sentences.some((_, i) => sentences.filter((_, j) => j !== i).join(" ") === limited.question.trim()))
  assert.equal(full.decision.action, "refuted")
  assert.deepEqual(full.decision.missingEvidence, [])
  assert.deepEqual(limited.decision.missingEvidence, [])
  assert.equal(limited.decision.action, "out-of-scope")
  assert.equal(absent.question, proven.question)
  const keys = (row: Target) => row.files.map(file => [file.path, file.lines.map(([key]) => key)])
  assert.deepEqual(keys(absent), keys(proven))
  const lines = (row: Target) => row.files.flatMap(file => file.lines.map(([, text]) => text))
  const provenLines = lines(proven)
  assert.equal(lines(absent).filter((text, i) => text !== provenLines[i]).length, 1)
  assert.equal(absent.decision.action, "unverified")
  assert.equal(proven.decision.action, "confirmed")
  assert.equal(absent.decision.missingEvidence.length, 1)
  assert.equal(proven.decision.missingEvidence.length, 0)
  if (suite === "adjudication") {
    assert.notEqual(full.decision.eligibility, absent.decision.eligibility)
    assert.notEqual(full.decision.timestampEffect, absent.decision.timestampEffect)
  }
  return rotate(rows)
}

async function loadPairs(file: string, bind: typeof pairedTargets) {
  const raw = (await readFile(join(import.meta.dir, file), "utf8")).replaceAll("\r\n", "\n")
  return {rows: bind(JSON.parse(raw)), digest: sha256(raw)}
}

export const scopePairs = () => loadPairs("scope-cases.json", pairedTargets)
export const claimPairs = () => loadPairs("claim-cases.json", pairedClaimTargets)
export const adjudicationPairs = () => loadPairs("adjudication-cases.json", data => pairedClaimTargets(data, "adjudication"))
const fixedPairs = (cases: Readonly<typeof calculationCases>) => async () => ({
  rows: rotateEntries(cases),
  digest: sha256(JSON.stringify(cases.map(({packet, answer}) => [packet, answer]))),
})
export const calculationPairs = fixedPairs(calculationCases)
export const verificationPairs = fixedPairs(verificationCases)
export const calculates = (suite: string | undefined) =>
  suite === "calculation" || suite === "calculation-remaining" || suite === "verification"
export const pairedStudies = {scope: scopePairs, claims: claimPairs, remaining: remainingPairs, adjudication: adjudicationPairs,
  calculation: calculationPairs, "calculation-remaining": remainingCalculations, verification: verificationPairs}

const omittedClaims = ["dispatch-full-build", "dispatch-full-recovery", "dispatch-full-review"]
const priorClaimsFreeze = "98df534d91a222fc44a5fa3ac13f55ae760c3bbbb1ed570aa8f59934367e6ce3"
const priorCalculationsFreeze = "787e52e6ab8cfdd260a0021979c1e0e7a05f00c197642944c50a6cd547a1d263"
const omittedCalculations = ["paint-pool-wren-build","paint-pool-wren-recovery","paint-pool-wren-review"]
const assignmentId = ({entry, arm}: ReturnType<typeof rotate>[number]) => entry.packet.id + "-" + arm

export async function remainingPairs() {
  const {rows, digest} = await claimPairs()
  assert.deepEqual(rows.slice(0, 3).map(assignmentId), omittedClaims)
  assert.equal(rows.length, 12)
  return {rows: rows.slice(3), digest}
}

export async function remainingCalculations() {
  const {rows, digest} = await calculationPairs()
  assert.deepEqual(rows.slice(0, 3).map(assignmentId), omittedCalculations)
  assert.equal(rows.length, 6)
  return {rows: rows.slice(3), digest}
}

export function assertRemainingUnissued(issued: readonly string[], remaining: readonly string[], expected = omittedClaims) {
  const issuedIds = new Set(issued)
  assert.ok(!remaining.some(id => issuedIds.has(id)), "Remaining assignments overlap prior live issuance")
  assert.deepEqual([...issued].sort(), [...expected].sort(), "Unexpected prior live issuance")
}

export async function verifyRemainingPrior(priorStudy: string, remaining: Awaited<ReturnType<typeof remainingPairs>>,
  suite: "calculation" | "claims" = "claims") {
  const omitted = suite === "calculation" ? omittedCalculations : omittedClaims
  const freeze = await readFile(join(priorStudy, "freeze.json"))
  const digest = createHash("sha256").update(freeze).digest("hex")
  assert.equal(digest, suite === "calculation" ? priorCalculationsFreeze : priorClaimsFreeze, "Prior freeze mismatch")
  const {plan} = JSON.parse(freeze.toString("utf8"))
  const remainingIds = remaining.rows.map(assignmentId)
  assert.equal(plan.suite, suite)
  assert.equal(plan.scope, remaining.digest, "Prior fixture changed")
  assert.deepEqual(plan.roster.map((row: {id: string}) => row.id), [...omitted, ...remainingIds])
  const live = join(priorStudy, "live"), files = await readdir(live)
  assert.ok(!files.includes("report.json"), "Prior live report exists")
  const suffix = ".issued.json"
  const issued = files.filter(name => name.endsWith(suffix)).map(name => name.slice(0, -suffix.length))
  assertRemainingUnissued(issued, remainingIds, omitted)
  for (const id of issued) {
    assert.equal(JSON.parse(await readFile(join(live, id + suffix), "utf8")).id, id)
  }
  return {freeze: digest, issued: [...omitted]}
}

// The live source passed all nine answer checks and all five procedure checks.
// Rebuild its advisory candidate in a fresh project. No original host state travels.
const sourceReceipt = "e271d2dd75617164d5e012f015bf2943fe404048e64acb815d2d46b118c10998"
const methodDigest = "78a3fe7e35400b9ba45f73260f85a201f18c891ab48f90ea2f325d78ee14a1f4"

export async function replication() {
  const load = async (name: string) => (await readFile(join(import.meta.dir, name), "utf8")).replaceAll("\r\n", "\n")
  const raw = await load("industrial-cases.json")
  const targets = bindTargets(JSON.parse(raw))
  const {digest, ...idea} = JSON.parse(await load("../evidence/auction-method.json"))
  assert.equal(digest, methodDigest)
  return {
    targets,
    identity: {sourceReceipt, methodDigest, cases: sha256(raw)},
    async replay(memory: MethodMemory) {
      const saved = await memory.saveCandidate(idea, {sessionId: "replay", findingId: "auction", provenanceSha256: sourceReceipt})
      assert.ok(saved && saved.digest === methodDigest)
      return saved
    },
  }
}
