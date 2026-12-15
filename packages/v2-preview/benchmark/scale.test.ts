import { expect, test } from "bun:test"
import { trace, usage } from "./scale-run.ts"
import { formatAnswer, gradeScale, scaleCase, TOOLS } from "./scale-cases.ts"

test("scale cases are deterministic, unambiguous and defeat REJECT-row counting", () => {
  for (const size of [6, 48, 240]) {
    const a = scaleCase(size, 1)
    const b = scaleCase(size, 1)
    expect(a.records).toEqual(b.records)
    expect(a.records).toHaveLength(size)
    expect(a.naive.tool).not.toBe(a.answer.tool)
    const rates = TOOLS.map(t => a.totals[t].units ? a.totals[t].finalRejects / a.totals[t].units : 0).sort((x, y) => y - x)
    expect(rates[0]! - rates[1]!).toBeGreaterThanOrEqual(0.015)
    // Recount from the published text: the last row per unit decides.
    let rejects = 0, units = 0
    for (const record of a.records) {
      if (!record.content.includes("tool: " + a.answer.tool + "\n")) continue
      const last = new Map<string, string>()
      for (const line of record.content.split("\n").slice(4)) {
        const [unit, , result] = line.split(",")
        if (unit && result) last.set(unit, result)
      }
      units += last.size
      rejects += [...last.values()].filter(r => r === "REJECT").length
    }
    expect({ rejects, units }).toEqual({ rejects: a.answer.rejects, units: a.answer.units })
    expect(a.records.every(r => !r.content.includes(",final,"))).toBeTrue()
  }
  expect(scaleCase(240, 1).bytes).toBeGreaterThan(100_000)
})

test("grading needs the right tool and exact counts or a rate within rounding", () => {
  const c = scaleCase(48, 1)
  expect(gradeScale(c, formatAnswer(c)).passed).toBeTrue()
  expect(gradeScale(c, "The worst tool is " + c.answer.tool + " with a final reject rate of " +
    (c.answer.rate * 100).toFixed(1) + "%").passed).toBeTrue()
  expect(gradeScale(c, c.naive.tool + ": 50/400 = 0.125").passed).toBeFalse()
  expect(gradeScale(c, c.naive.tool + ": 50/400 = 0.125").naiveTool).toBeTrue()
  expect(gradeScale(c, c.answer.tool + ": 1/2 = 0.500").passed).toBeFalse()
})

test("the root agent's usage separates compactions a model wrote from ones a plugin supplied", () => {
  const call = (input: number, read: number, content: object[] = []) =>
    ({ type: "assistant", tokens: { input, output: 10, cache: { read } }, content })
  const rows = [
    call(900, 0, [{ type: "tool", name: "alg_team", state: { status: "completed", input: { action: "run" }, content: [{ type: "text", text: "{\"totals\":{}}" }] } }]),
    { type: "compaction", summary: "kept word for word", metadata: { source: "alg.team.verbatim" } },
    call(400, 1200),
    { type: "compaction", summary: "## Objective" },
    call(300, 200, [{ type: "text", text: "T4: 3/26 = 0.115" }]),
  ] as any[]
  const used = usage(rows)
  expect(used).toMatchObject({ calls: 3, input: 1600, cached: 1400, peak: 1600, compactions: 2, modelCompactions: 1, tools: { alg_team: 1 } })
  expect(used.toolChars.alg_team).toBe(13)
  expect(trace(rows).filter(row => row[0] === "compaction")).toEqual([["compaction", "alg.team.verbatim", "18"], ["compaction", "model", "12"]])
})
