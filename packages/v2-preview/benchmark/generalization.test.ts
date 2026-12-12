import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sha256 } from "../acceptance/runtime.ts"
import { generalizationCases as cases, gradeCase, type PublicCase } from "./generalization-cases.ts"
import { recount, reserve, roster, type Plan } from "./generalization-run.ts"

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
    const cell = await reserve(dir, key, "freeze")
    expect((await report()).rows[0]?.status).toBe("outcome_unknown")
    await writeFile(join(cell, "observation.json"), "{}")
    expect((await report()).pairs.every(p => p.outcome === "unmatched")).toBe(true)
    await expect(reserve(dir, key, "freeze")).rejects.toThrow()
    await writeFile(join(cell, "terminal.json"), "{}")
    await expect(report()).rejects.toThrow()
  } finally { await rm(dir, { recursive: true, force: true }) }
})
