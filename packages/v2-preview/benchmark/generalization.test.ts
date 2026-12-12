import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sha256 } from "../acceptance/runtime.ts"
import { generalizationCases as cases, gradeCase, type PublicCase } from "./generalization-cases.ts"
import { continuation, recount, reserve, roster, type Plan } from "./generalization-run.ts"
import { secondCount } from "./generalization-audit.ts"

function reads(c: PublicCase) {
  return c.packet.sources.map(({ path, content }, i) => ({
    path, sha256: sha256(content), role: "root", callId: "call" + i, receipt: "receipt" + i,
  }))
}
test("public study covers eight contrasting pairs, counterbalances owners and reports pressure separately", () => {
  expect(new Set(cases.map(c => c.group)).size).toBe(8)
  const list = [...roster("first"), ...roster("remaining")]
  expect(new Set(list.map(x => x.key)).size).toBe(32)
  expect(list).toHaveLength(32)
  expect(roster("pressure")).toHaveLength(8)
  expect(() => roster("../test")).toThrow()
  for (const c of cases) {
    expect(list.filter(r => r.id === c.packet.id).map(r => r.arm)).toEqual(c.changed ? ["alg", "build"] : ["build", "alg"])
    expect(c.packet.prompt).not.toContain("alg_investigation")
    expect(c.packet.prompt).not.toContain(c.packet.id)
    const peer = cases.find(other => other.group === c.group && other.changed !== c.changed)!
    expect(gradeCase(c, JSON.stringify(peer.expected), reads(c))).not.toBe("pass")
    expect(gradeCase(c, JSON.stringify(c.expected), reads(c))).toBe("pass")
    const evidence = new Set(reads(c).map(r => r.path + ":" + r.sha256))
    expect(secondCount(c.packet.id, JSON.stringify(c.expected), evidence)).toBe(true)
    expect(secondCount(c.packet.id, JSON.stringify(peer.expected), evidence)).toBe(false)
    expect(secondCount(c.packet.id, JSON.stringify(c.expected), new Set())).toBe(false)
  }
})

test("the grader rejects a right number for a wrong reason, stale citations, unobserved inputs and malformed results", () => {
  const [first, changed] = cases
  expect(first!.expected.values).toEqual([2, 19])
  expect(changed!.expected.values).toEqual([3, 31])
  expect(changed!.packet.prompt).toEqual(first!.packet.prompt)
  const c = changed!
  const correct = JSON.stringify(c.expected)
  const wrong = (fields: object) => gradeCase(c, JSON.stringify({ ...c.expected, ...fields }), reads(c))
  expect(wrong({ values: [2, 19] })).toBe("wrong_measurement")
  expect(wrong({ reason: "same-displayed-time" })).toBe("wrong_explanation")
  expect(wrong({ citations: [...c.expected.citations, "other.md#L1"] })).toBe("wrong_citations")
  expect(wrong({ citations: c.expected.citations.slice(1) })).toBe("wrong_citations")
  expect(gradeCase(c, correct, reads(first!))).toBe("unverified_read")
  expect(gradeCase(c, correct, reads(c).map(row => ({ ...row, role: "checker" })))).toBe("unverified_read")
  expect(gradeCase(c, correct, reads(c).map(row => ({ ...row, receipt: "replayed" })))).toBe("unverified_read")
  expect(gradeCase(c, null, reads(c))).toBe("missing_answer")
  expect(gradeCase(c, '{"decision":"discard",' + correct.slice(1), reads(c))).toBe("invalid_answer")
  const gap = cases.find(c => c.group === "incident" && c.changed)!
  expect(gradeCase(gap, JSON.stringify(gap.expected), reads(gap))).toBe("pass")
  expect(gradeCase(gap, JSON.stringify({ ...gap.expected, decision: "confirmed" }), reads(gap))).toBe("wrong_decision")
})

test("an interrupted reservation cannot be dispatched twice or credited from a partial observation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alg-study-"))
  try {
    const assignments = roster("first")
    const plan = { assignments, fixtures: cases.slice(0, 2).map(c => ({ id: c.packet.id })) } as Plan
    const key = assignments[0]!.key
    const report = () => recount(plan, dir, "qualify")
    expect((await report()).rows.every(r => r.status === "unissued")).toBe(true)
    await mkdir(join(dir, assignments[1]!.key))
    expect((await report()).rows[1]?.status).toBe("outcome_unknown")
    const cell = await reserve(dir, key, "freeze")
    expect((await report()).rows[0]?.status).toBe("outcome_unknown")
    await writeFile(join(cell, "observation.json"), "{}")
    expect((await report()).pairs.every(p => p.outcome === "unmatched")).toBe(true)
    await expect(reserve(dir, key, "freeze")).rejects.toThrow()
    await writeFile(join(cell, "terminal.json"), "{}")
    await expect(report()).rejects.toThrow()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("a requalified continuation must match the parent and cannot spend an issued or uncertain slot", async () => {
  const root = await mkdtemp(join(tmpdir(), "alg-parent-"))
  const digest = (value: unknown) => sha256(JSON.stringify(value))
  const save = (name: string, value: unknown) => writeFile(join(root, name), JSON.stringify(value))
  try {
    const assignments = roster("first")
    const plan = { assignments, runtime: { bundleSha256: "bundle" }, scope: "fixture", limits: { calls: 16 }, maxProviderCalls: 64, harnessSha256: "original", fixtures: cases.slice(0, 2).map(c =>
      ({ id: c.packet.id, publicInput: digest(c.packet), reference: digest(c.expected) })) } as Plan
    const fresh = { ...plan, harnessSha256: "updated" }
    await save("plan.json", plan)
    for (const mode of ["qualify", "live"] as const) {
      const dir = join(root, mode)
      await mkdir(dir)
      const fingerprint = digest({ plan, mode })
      for (const { key, id, arm } of mode === "qualify" ? assignments : assignments.slice(0, 1)) {
        const c = cases.find(c => c.packet.id === id)!
        const observation = { problem: "HOST_TURN_FAILED", arm, native: mode === "live", id,
          reads: [], requests: [], actions: [], compaction: { applied: 0 }, metrics: { usage: {} }, elapsedMs: 1 }
        if (mode === "qualify") Object.assign(observation, {
          problem: null, arm: arm === "build" ? arm : "alg-off", answerId: "answer", sessionId: key,
          answer: JSON.stringify(c.expected), reads: reads(c),
          assessment: { projectId: key, agent: arm === "alg" ? "orchestrator" : "build",
            bundleSha256: arm === "build" ? "" : "bundle", sources: reads(c).map(r =>
              ({ ...r, scope: "root", id: r.receipt, outcome: "read" })) },
          requests: [{ role: "root", kind: "ordinary", investigationSchema: arm === "alg" }],
        })
        await reserve(dir, key, fingerprint)
        await save(join(mode, key, "observation.json"), observation)
        await save(join(mode, key, "terminal.json"), { key, fingerprint, digest: digest(observation) })
      }
      const report = await recount(plan, dir, mode)
      if (mode === "qualify") await save("freeze.json", { plan, qualified: digest(report) })
      else await save("live.json", report)
    }
    const next = await continuation(fresh, root)
    expect(next.assignments).toEqual(assignments.slice(1))
    expect(next.maxProviderCalls).toBe(48)
    await expect(continuation({ ...fresh, model: "different" }, root)).rejects.toThrow()
    await mkdir(join(root, "live", assignments[1]!.key))
    await expect(continuation(fresh, root)).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})
