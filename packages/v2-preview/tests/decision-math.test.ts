import { expect, test } from "bun:test"
import { calculateBlind } from "../src/decision-math.ts"

const read = (quote: string, literal: string, source = 1) => ({ op: "read", source, quote, literal })
const op = (op: string, ...inputs: number[]) => ({ op, inputs })
const target = (index: number, step: number, unit = "min") => ({ path: ["measurements", index], unit, step })
const solve = (steps: unknown[], results = [target(0, steps.length - 1)], ...content: string[]) =>
  calculateBlind(JSON.stringify({ status: "calculated", steps, results }), content.map(content => ({ content })))

test("computes both constrained schedule orders from source durations", () => {
  const steps = [
    read("route validation 17", "17"), read("mapping 20", "20"),
    read("accessibility review 16", "16"), read("final proofreading 8", "8"),
    op("add", 0, 1), op("add", 0, 2), op("max", 4, 5), op("add", 6, 3),
    op("sum", 1, 0, 2, 3), op("min", 7, 8),
  ]
  const results = [target(0, 9), target(1, 8)]
  expect(solve(steps, results,
    "Minutes: route validation 17, mapping 20, accessibility review 16, final proofreading 8.")).toEqual({
    status: "calculated", steps,
    results: [{ ...results[0]!, value: "45" }, { ...results[1]!, value: "61" }],
  })
})

test("computes exact outage percentages with shared power and a sourced allowance", () => {
  const steps = [
    read("shared power loss 0.6%", "0.6"), read("sensor A outage 4%", "4"), read("sensor B outage 6%", "6"),
    { op: "hundred" }, { op: "one" },
    op("divide", 0, 3), op("divide", 1, 3), op("divide", 2, 3),
    op("subtract", 4, 5), op("multiply", 6, 7), op("multiply", 8, 9),
    op("add", 5, 10), op("multiply", 11, 3),
    read("required 0.001 percentage point", "0.001", 2), op("add", 12, 13),
  ]
  const results = [target(0, 12, "%"), target(1, 14, "%")]
  expect(solve(steps, results,
    "M4 per-drill estimates: shared power loss 0.6%. With power available, sensor A outage 4% and sensor B outage 6%.",
    "Before 14:00, add a required 0.001 percentage point allowance.")).toEqual({
    status: "calculated", steps,
    results: [{ ...results[0]!, value: "0.83856" }, { ...results[1]!, value: "0.83956" }],
  })
})

test("preserves sign, exponent and precision, including repeating intermediates", () => {
  const steps = [
    read("baseline -9007199254740993", "-9007199254740993"),
    read("correction 2e-2", "2e-2"), op("mean", 0, 1), op("abs", 2),
    read("factor 3", "3"), op("divide", 3, 4), op("multiply", 5, 4),
  ]
  expect(solve(steps, undefined, "baseline -9007199254740993; correction 2e-2; factor 3."))
    .toMatchObject({ status: "calculated", results: [{ step: 6, value: "4503599627370496.49" }] })
})

test("rejects nonterminating targets, zero division and out-of-bound decimals", () => {
  for (const [literal, divisor] of [["1", "3"], ["1", "0"], ["1e513", "2"]] as const) {
    expect(() => solve([read("amount " + literal, literal), read("divisor " + divisor, divisor), op("divide", 0, 1)],
      undefined, "amount " + literal + "; divisor " + divisor)).toThrow("DECISION_CALCULATION_INVALID")
  }
})

test("rejects ambiguous, fabricated and clipped source operands", () => {
  const cases = [
    ["estimate 17; estimate 17", "estimate 17", "17"],
    ["estimate 17 or 17", "estimate 17 or 17", "17"],
    ["estimate 18", "estimate 17", "17"],
    ["estimate 18", "estimate 18", "17"],
    ["estimate 17.5", "estimate 17", "17"],
    ["estimate .17", "17", "17"],
    ["estimate -17", "17", "17"],
    ["estimate − 17", "17", "17"],
    ["estimate -\t17", "17", "17"],
    ["estimate +17", "17", "17"],
    ["estimate 1e-17", "17", "17"],
    ["estimate 17e+2", "estimate 17", "17"],
    ["estimate 17,000", "estimate 17", "17"],
    ["estimate 1,017", "1,017", "17"],
    ["estimate 17\u202f000", "estimate 17", "17"],
    ["estimate 17'000", "estimate 17", "17"],
    ["designation T-17", "T-17", "-17"],
    ["designation A/17", "A/17", "17"],
    ["designation β17", "17", "17"],
    ["designation 17_B", "17", "17"],
    ["timestamp 17:20", "17", "17"],
  ] as const
  for (const [content, quote, literal] of cases) {
    expect(() => solve([read(quote, literal)], undefined, content)).toThrow("DECISION_CALCULATION_INVALID")
  }
  expect(() => solve([read("amount 17", "17", 2)], undefined, "amount 17")).toThrow("DECISION_CALCULATION_INVALID")
})

test("enforces strict envelopes, limits and source dependency for each target", () => {
  expect(calculateBlind('{"status":"none"}', [])).toEqual({ status: "none" })
  expect(calculateBlind('{"status":"unresolved"}', [])).toEqual({ status: "unresolved" })
  for (const text of [
    '{"status":"none","status":"unresolved"}', '{"status":"unresolved","steps":[]}', 'result {"status":"none"}',
    '{"status":"none",}', '/*comment*/{"status":"none"}',
  ]) {
    expect(() => calculateBlind(text, [])).toThrow("DECISION_CALCULATION_INVALID")
  }
  const source = read("estimate 17", "17")
  const invalidSteps = [
    [], [source, op("add", 0, 1)], [op("add", 1, 1), source], [source, { op: "one" }],
    [{ op: "literal", value: "17" }], [{ op: "one", value: "17" }], [{ ...source, literal: 17 }],
    [source, { op: "add", inputs: [0, 0], round: 2 }], [read("x".repeat(257), "17")],
    [source, op("sum", ...Array<number>(17).fill(0))],
    [source, op("subtract", 0, 0), {op:"hundred"}, op("add", 1, 2)],
    [source, op("divide", 0, 0)],
    [source, ...Array.from({ length: 32 }, (_, i) => op("abs", i))],
  ]
  for (const steps of invalidSteps) {
    expect(() => solve(steps, undefined, "estimate 17")).toThrow("DECISION_CALCULATION_INVALID")
  }
  for (const results of [[], [target(0, 0), target(0, 0)], [target(0, 1)],
    [target(0, 0), { ...target(0, 0), path: ["measurements", "0"] }],
    Array.from({ length: 9 }, (_, i) => target(i, 0)),
  ]) {
    expect(() => solve([source], results, "estimate 17")).toThrow("DECISION_CALCULATION_INVALID")
  }
  expect(() => solve([source, { op: "hundred" }], [target(0, 0), target(1, 1)], "estimate 17"))
    .toThrow("DECISION_CALCULATION_INVALID")
  expect(() => solve([source, source], undefined, "estimate 17")).toThrow("DECISION_CALCULATION_INVALID")
})

test("invalid plans disclose only a fixed cause and never model-controlled text", () => {
  for (const [issue, run] of [
    ["json", () => calculateBlind("untrusted payload", [])],
    ["program", () => calculateBlind('{"status":"none","untrusted payload":1}', [])],
    ["dependency", () => solve([op("add", 0, 1)])],
    ["source", () => solve([read("amount 80", "80")])],
    ["quote", () => solve([read("untrusted payload 80", "80")], undefined, "amount 80")],
    ["literal", () => solve([read("amount 80", "8")], undefined, "amount 80")],
    ["arithmetic", () => solve([read("amount 80", "80"), read("count 0", "0"), op("divide", 0, 1)],
      undefined, "amount 80; count 0")],
  ] as const) {
    try { run() } catch (error) {
      expect(error).toMatchObject({issue, message: "DECISION_CALCULATION_INVALID"})
      expect(JSON.stringify(error)).toBe(JSON.stringify({issue}))
      continue
    }
    throw new Error("Unexpected acceptance of " + issue)
  }
})

test("accepts 32 steps and eight distinct targets", () => {
  const steps = [read("estimate 17", "17"), ...Array.from({ length: 31 }, (_, i) => op("abs", i))]
  const results = Array.from({ length: 8 }, (_, i) => target(i, 24 + i))
  expect(solve(steps, results, "estimate 17")).toEqual({
    status: "calculated", steps, results: results.map(result => ({ ...result, value: "17" })),
  })
})
