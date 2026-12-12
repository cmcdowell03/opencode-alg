import { expect, test } from "bun:test"
import { pairedCounts, pairedPolicy, pairedResults } from "../src/paired-counts.ts"

const policy = pairedPolicy.parse({
  group: "site", factor: "input", block: "batch", unit: "sample", arm: "condition",
  baseline: "before", intervention: "after", equal: ["material", "setting"], flags: ["verified"],
  count: "failures", offset: "shift",
})

function pair(batch = 1, after = 3, site = "B", input = "X") {
  const common = { site, input, batch, material: "steel", setting: 4, verified: true }
  return [
    { ...common, sample: "left", condition: "before", failures: 4, shift: 0.25 },
    { ...common, sample: "right", condition: "after", failures: after, shift: 0 },
  ] as const
}

test("counts signs within each group and factor, excluding ties from the upper tail", () => {
  const rows = [...pair(1), ...pair(2, 1), ...pair(3, 7), ...pair(4, 4),
    ...pair(1, 4, "A"), ...pair(1, 0, "B", "A")].reverse()
  const result = pairedCounts(policy, rows)
  expect(result).toEqual([
    { key: "A", factor: "X", pairs: 1, reductions: 0, increases: 0, ties: 1, pValue: 1 },
    { key: "B", factor: "A", pairs: 1, reductions: 1, increases: 0, ties: 0, pValue: 0.5 },
    { key: "B", factor: "X", pairs: 4, reductions: 2, increases: 1, ties: 1, pValue: 0.5 },
  ])
  expect(Object.keys(result[0]!)).toEqual(["key", "factor", "pairs", "reductions", "increases", "ties", "pValue"])
  expect(pairedResults.parse(result)).toEqual(result)
  expect(pairedCounts(policy, [])).toEqual([])
})

test("computes extreme tails at the row limit and enforces both limits", () => {
  const rows = Array.from({ length: 512 }, (_, i) => pair(i)).flat()
  expect(pairedCounts(policy, rows)[0]?.pValue).toBe(2 ** -512)
  expect(pairedCounts(policy, rows.map(row => ({ ...row, failures: row.condition === "after" ? 5 : 4 })))[0]?.pValue).toBe(1)
  expect(() => pairedCounts(policy, [...rows, ...pair(512)])).toThrow()
  const groups = Array.from({ length: 16 }, (_, i) => pair(1, 3, "B", String(i))).flat()
  expect(pairedCounts(policy, groups)).toHaveLength(16)
  expect(() => pairedCounts(policy, [...groups, ...pair(1, 3, "B", "extra")])).toThrow()
})

test("rejects the entire calculation for a malformed or ambiguous block", () => {
  const [before, after] = pair()
  const { material: _missing, ...noControl } = after
  for (const bad of [
    [before], [before, after, after], [before, before],
    [before, { ...after, condition: "unknown" }],
    [before, { ...after, sample: before.sample }],
    [before, { ...after, sample: 2 }],
    [{ ...before, material: null }, { ...after, material: null }],
    [{ ...before, input: "untrusted prose" }, { ...after, input: "untrusted prose" }],
    [before, { ...after, setting: "4" }], [before, noControl],
    [before, { ...after, verified: false }], [before, { ...after, verified: "true" }],
    [before, { ...after, shift: 0.1 }], [{ ...before, shift: 0 }, after],
    [{ ...before, shift: Infinity }, after], [{ ...before, shift: "1" }, after],
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, "3"].map(failures => [before, { ...after, failures }]),
    [before, { ...after, batch: "1" }], [before, { ...after, site: "B\n" }],
    [before, Object.create(after)], [before, { ...after, ["__proto__"]: null }],
  ]) {
    expect(() => pairedCounts(policy, [...pair(2), ...bad])).toThrow()
  }
  expect(() => pairedCounts(policy, Array(2))).toThrow()
  const getter = Object.defineProperty({ ...after }, "failures", {
    get: () => { throw new Error("getter was evaluated") },
  })
  expect(() => pairedCounts(policy, [before, getter])).toThrow("invalid row")
})

test("policy rejects unsafe names, ambiguous roles and additional fields", () => {
  for (const bad of [
    { ...policy, group: "__proto__" }, { ...policy, group: "constructor" },
    { ...policy, group: "a".repeat(81) }, { ...policy, group: "bad\n" },
    { ...policy, unit: policy.block }, { ...policy, intervention: policy.baseline },
    { ...policy, baseline: "bad arm" }, { ...policy, equal: [policy.count] },
    { ...policy, flags: ["x", "x"] }, { ...policy, flags: ["material"] },
    { ...policy, flags: Array(1) }, { ...policy, extra: true },
  ]) {
    expect(pairedPolicy.safeParse(bad).success).toBe(false)
    expect(() => pairedCounts(bad, [])).toThrow()
  }
})

test("result validation verifies exact probabilities, tallies, order and total size", () => {
  const [a, b] = pairedCounts(policy, [...pair(1, 3, "A"), ...pair(), ...pair(2, 3)])
  for (const bad of [
    [{ ...a, pValue: 1 }], [{ ...a, pValue: NaN }], [{ ...a, ties: 1 }],
    [{ ...a, pairs: 0 }], [{ ...a, extra: true }], [b, a], [a, a],
    [{ ...a, pairs: 512, ties: 511 }, b],
  ]) {
    expect(pairedResults.safeParse(bad).success).toBe(false)
  }
  expect(pairedResults.safeParse([]).success).toBe(true)
})
