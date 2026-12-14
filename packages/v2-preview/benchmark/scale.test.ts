import { expect, test } from "bun:test"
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
