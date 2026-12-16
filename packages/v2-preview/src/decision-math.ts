import { z } from "zod"
import {
  arithmeticStepSchemas, calculateExactStep, DecimalLiteralSchema, formatExactDecimal, parseExactDecimal, type Fraction,
} from "../core/numeric-claim.ts"
import { parseEvidenceObject } from "./child-audit.ts"

const label = z.string().min(1).max(128).refine(text => !!text.trim() && !/[\x00-\x1f\x7f]/.test(text))
const pathKey = label.refine(key => !["__proto__", "prototype", "constructor"].includes(key))
const calculation = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("none") }),
  z.strictObject({ status: z.literal("unresolved") }),
  z.strictObject({
    status: z.literal("calculated"),
    steps: z.array(z.discriminatedUnion("op", [
      z.strictObject({
        op: z.literal("read"), source: z.number().int().positive(), quote: z.string().min(1).max(256),
        literal: DecimalLiteralSchema,
      }),
      z.strictObject({ op: z.enum(["one", "hundred"]) }),
      ...arithmeticStepSchemas,
    ])).min(1).max(32),
    results: z.array(z.strictObject({
      path: z.array(z.union([pathKey, z.number().int().min(0).max(4095)])).min(1).max(8),
      unit: label,
      step: z.number().int().min(0).max(31),
    })).min(1).max(8),
  }),
])

type Plan = Extract<z.infer<typeof calculation>, { status: "calculated" }>
type BlindCalculation = { status: "none" } | { status: "unresolved" } |
  { status: "calculated"; results: (Plan["results"][number] & { value: string })[]; steps: unknown[] }

export const calculationIssue = z.enum(["output", "json", "program", "dependency", "source", "quote", "literal", "arithmetic"])
export type CalculationIssue = z.infer<typeof calculationIssue>
export class InvalidCalculation extends Error {
  constructor(readonly issue: CalculationIssue) { super("DECISION_CALCULATION_INVALID") }
}

function invalid(issue: CalculationIssue): never {
  throw new InvalidCalculation(issue)
}

// Inspect the surrounding source as well as the quote. Punctuation touching
// another token can bind a number even when the quote cuts that token off.
function wholeLiteral(content: string, start: number, end: number): boolean {
  const before = content.slice(0, start)
  const after = content.slice(end)
  // A detached sign still applies to the following quantity. Ambiguous
  // separators must not turn a decrease into an increase.
  if (/[\p{Pd}\p{Cf}+−±＋﹢][\p{Zs}\t]+$/u.test(before)) return false
  return !/[\p{L}\p{N}\p{M}\p{Pc}\p{Pd}\p{Cf}+.−±＋﹢:\/\\#@٫．]$/u.test(before) &&
    !/^[\p{L}\p{N}\p{M}\p{Pc}\p{Pd}\p{Cf}+−±＋﹢:\/\\#@٫．]/u.test(after) &&
    !/[\p{N}][\p{Zs}\t]*[,،٬'’][\p{Zs}\t]*$/u.test(before) &&
    !/^[\p{Zs}\t]*[,،٬'’][\p{Zs}\t]*\p{N}/u.test(after) &&
    !/\p{N}[\p{Zs}\t]+$/u.test(before) &&
    !/^[\p{Zs}\t]+\p{N}/u.test(after) &&
    !/^\.[\p{L}\p{N}\p{M}\p{Pc}.]/u.test(after)
}

function readLiteral(step: Extract<Plan["steps"][number], { op: "read" }>, content: string): Fraction {
  const { quote, literal } = step
  const start = content.indexOf(quote)
  if (start < 0 || content.indexOf(quote, start + 1) >= 0) invalid("quote")
  let matches = 0
  for (let offset = quote.indexOf(literal); offset >= 0; offset = quote.indexOf(literal, offset + 1)) {
    const at = start + offset
    if (!wholeLiteral(content, at, at + literal.length)) continue
    matches++
    if (matches > 1) invalid("literal")
  }
  if (matches !== 1) invalid("literal")
  return parseExactDecimal(literal)
}

export function calculateBlind(text: string, sources: readonly { content: string }[]): BlindCalculation {
  let stage: CalculationIssue = "json"
  try {
    const input = parseEvidenceObject(text)
    stage = "program"
    const plan = calculation.parse(input)
    if (plan.status !== "calculated") return plan
    const { steps, results } = plan
    const used = new Set(results.map(result => result.step))
    // Reject ambiguous numeric keys even before resolving the response.
    const paths = new Set(results.map(result => JSON.stringify(result.path.map(String))))
    if (paths.size !== results.length || results.some(result => result.step >= steps.length)) invalid("dependency")
    for (let index = steps.length - 1; index >= 0; index--) {
      const step = steps[index]!
      if (!used.has(index)) invalid("dependency")
      if ("inputs" in step) {
        if (step.inputs.some(input => input >= index)) invalid("dependency")
        if ((step.op === "subtract" || step.op === "divide") && step.inputs[0] === step.inputs[1]) invalid("dependency")
        for (const input of step.inputs) used.add(input)
      }
    }

    stage = "arithmetic"
    const values: Fraction[] = []
    const grounded: boolean[] = []
    for (const step of steps) {
      if (step.op === "read") {
        const source = sources[step.source - 1]
        if (!source) invalid("source")
        values.push(readLiteral(step, source.content))
        grounded.push(true)
      } else if ("inputs" in step) {
        values.push(calculateExactStep(step, values))
        grounded.push(step.inputs.some(input => grounded[input]))
      } else {
        values.push(parseExactDecimal(step.op === "one" ? "1" : "100"))
        grounded.push(false)
      }
    }

    return {
      status: "calculated", steps,
      results: results.map(result => {
        if (!grounded[result.step]) invalid("dependency")
        return { ...result, value: formatExactDecimal(values[result.step]!) }
      }),
    }
  } catch (error) {
    if (error instanceof InvalidCalculation) throw error
    return invalid(stage)
  }
}
