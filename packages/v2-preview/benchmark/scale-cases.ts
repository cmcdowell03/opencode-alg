/**
 * Scale curve: one problem family whose answer is spread across N lot records.
 *
 * Each record lists inspected units. A unit's final result is its last row, so
 * a reject followed by a passing rework counts as a pass. Rework is planted on
 * one tool so that counting REJECT rows picks the wrong tool; only per-unit
 * final results give the right answer. Every record matters to the totals.
 *
 * The "rows" variant asks the look-alike question over records made the same way: the rate of REJECT rows,
 * counting a reject even when rework later passed the unit. There, keeping only each unit's last row (the
 * method the first question teaches) picks the wrong tool.
 */

/** Record paths stay four digits wide, so they sort in lot order. */
export const MAX_SCALE_SIZE = 5000
export const TOOLS = ["T1", "T2", "T3", "T4", "T5", "T6"] as const
export type Tool = typeof TOOLS[number]
export type ScaleRecord = { path: string; content: string }
export const VARIANTS = ["final", "rows"] as const
export type ScaleVariant = typeof VARIANTS[number]
export type ToolTotals = Record<Tool, { units: number; finalRejects: number; rejectRows: number }>
export type ScaleCase = {
  id: string
  size: number
  seed: number
  variant: ScaleVariant
  records: ScaleRecord[]
  question: string
  answer: { tool: Tool; rejects: number; units: number; rate: number }
  /** The tool a reader would pick with the other question's method: REJECT rows for "final", last rows for "rows". */
  naive: { tool: Tool; rate: number }
  totals: ToolTotals
  bytes: number
}

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Reject probability and the share of rejects that rework repairs, per tool.
// T2 rejects often but reworks most of them; T4 rejects less often but rarely reworks.
const PROFILE: Record<Tool, { reject: number; rework: number }> = {
  T1: { reject: 0.05, rework: 0.4 },
  T2: { reject: 0.16, rework: 0.8 },
  T3: { reject: 0.06, rework: 0.3 },
  T4: { reject: 0.11, rework: 0.1 },
  T5: { reject: 0.04, rework: 0.5 },
  T6: { reject: 0.07, rework: 0.35 },
}

export const QUESTION = [
  "The records in the `records` source describe inspected units, one production lot per record.",
  "A unit's final result is its last row: a REJECT followed by a passing rework row counts as a pass.",
  "Across every record, which tool has the highest final reject rate (final rejects divided by inspected units)?",
  "Reply with the tool ID, its final rejects and inspected units, and the rate to three decimals,",
  "for example: `T9: 12/340 = 0.035`. Every record counts; do not estimate from a sample.",
].join(" ")

export const ROWS_QUESTION = [
  "The records in the `records` source describe inspected units, one production lot per record.",
  "Every inspection row whose result is REJECT is a reject row, including one that a later passing rework row follows.",
  "Across every record, which tool has the highest reject-row rate (reject rows divided by inspected units, each unit counted once)?",
  "Reply with the tool ID, its reject rows and inspected units, and the rate to three decimals,",
  "for example: `T9: 12/340 = 0.035`. Every record counts; do not estimate from a sample.",
].join(" ")

function totalsOf(records: { tool: Tool; units: { result: "PASS" | "REJECT"; rework: boolean }[] }[]) {
  const totals = Object.fromEntries(TOOLS.map(t => [t, { units: 0, finalRejects: 0, rejectRows: 0 }])) as ToolTotals
  for (const record of records) for (const unit of record.units) {
    const row = totals[record.tool]
    row.units++
    if (unit.result === "REJECT") {
      row.rejectRows++
      if (!unit.rework) row.finalRejects++
    }
  }
  return totals
}

const best = (totals: ToolTotals, metric: (row: ToolTotals[Tool]) => number) =>
  TOOLS.map(tool => ({ tool, rate: totals[tool].units ? metric(totals[tool]) / totals[tool].units : 0 }))
    .sort((a, b) => b.rate - a.rate)

/** Deterministic case. Re-seeds until the answer is unambiguous and differs from the naive reading. */
export function scaleCase(size: number, seed = 1, variant: ScaleVariant = "final"): ScaleCase {
  if (!Number.isSafeInteger(size) || size < 2 || size > MAX_SCALE_SIZE) throw new Error("Invalid scale case size")
  for (let attempt = 0; attempt < 200; attempt++) {
    const random = rng(seed * 7919 + size * 104729 + attempt)
    const lots = Array.from({ length: size }, (_, i) => {
      // Every tool appears at least once when size allows; otherwise rotate.
      const tool = TOOLS[i < TOOLS.length ? i % TOOLS.length : Math.floor(random() * TOOLS.length)]!
      const count = 18 + Math.floor(random() * 10)
      const profile = PROFILE[tool]
      const units = Array.from({ length: count }, () => {
        const reject = random() < profile.reject
        return { result: reject ? "REJECT" as const : "PASS" as const, rework: reject && random() < profile.rework }
      })
      return { lot: "L" + String(1000 + i), tool, day: 1 + Math.floor(random() * 28), units }
    })
    const totals = totalsOf(lots)
    const final = best(totals, row => row.finalRejects)
    const naive = best(totals, row => row.rejectRows)
    // Require a clear winner (at least 1.5 points) and a naive reading that disagrees.
    if (final[0]!.rate - final[1]!.rate < 0.015 || naive[0]!.tool === final[0]!.tool) continue
    // The look-alike question needs as clear a winner by reject rows.
    if (variant === "rows" && naive[0]!.rate - naive[1]!.rate < 0.015) continue
    const records = lots.map(lot => {
      const rows = lot.units.flatMap((unit, u) => {
        const id = "U" + lot.lot.slice(1) + "-" + String(u + 1).padStart(2, "0")
        const first = id + ",inspect," + unit.result
        return unit.rework ? [first, id + ",rework,PASS"] : [first]
      })
      const content = ["LOT " + lot.lot, "tool: " + lot.tool, "date: 2026-11-" + String(lot.day).padStart(2, "0"),
        "unit,step,result", ...rows, ""].join("\n")
      return { path: "lots/" + lot.lot + ".csv", content }
    })
    const rows = variant === "rows"
    const [right, wrong] = rows ? [naive[0]!, final[0]!] : [final[0]!, naive[0]!]
    return {
      id: "scale-" + size + "-s" + seed + (rows ? "-rows" : ""), size, seed, variant, records, question: rows ? ROWS_QUESTION : QUESTION, totals,
      answer: { tool: right.tool, rejects: rows ? totals[right.tool].rejectRows : totals[right.tool].finalRejects, units: totals[right.tool].units, rate: right.rate },
      naive: { tool: wrong.tool, rate: wrong.rate },
      bytes: records.reduce((sum, r) => sum + Buffer.byteLength(r.content), 0),
    }
  }
  throw new Error("Could not generate an unambiguous scale case")
}

export function formatAnswer(c: Pick<ScaleCase, "answer">) {
  return c.answer.tool + ": " + c.answer.rejects + "/" + c.answer.units + " = " + c.answer.rate.toFixed(3)
}

export type ScaleGrade = {
  passed: boolean
  tool: string | null
  counts: { rejects: number; units: number } | null
  rate: number | null
  checks: { tool: boolean; counts: boolean; rate: boolean }
  naiveTool: boolean
}

/** Pass needs the right tool and either exact counts or the rate within rounding. */
export function gradeScale(c: ScaleCase, text: string): ScaleGrade {
  const tools = [...new Set([...text.matchAll(/\bT[1-6]\b/g)].map(m => m[0]))]
  // Prefer the tool named on the same line as a fraction or rate.
  const line = text.split(/\r?\n/).find(l => /\bT[1-6]\b/.test(l) && /\d+\s*\/\s*\d+|0?\.\d{2,}/.test(l)) ?? ""
  const tool = /\b(T[1-6])\b/.exec(line)?.[1] ?? (tools.length === 1 ? tools[0]! : null)
  const fraction = /(\d+)\s*\/\s*(\d+)/.exec(line || text)
  const counts = fraction ? { rejects: Number(fraction[1]), units: Number(fraction[2]) } : null
  const rateMatch = /(?:=|rate[^0-9]{0,12})\s*(0?\.\d{2,}|\d+(?:\.\d+)?\s*%)/i.exec(line || text)
  const rate = rateMatch ? (rateMatch[1]!.includes("%") ? parseFloat(rateMatch[1]!) / 100 : parseFloat(rateMatch[1]!)) : null
  const checks = {
    tool: tool === c.answer.tool,
    counts: !!counts && counts.rejects === c.answer.rejects && counts.units === c.answer.units,
    rate: rate !== null && Math.abs(rate - c.answer.rate) <= 0.0015,
  }
  return { passed: checks.tool && (checks.counts || checks.rate), tool, counts, rate, checks, naiveTool: tool === c.naive.tool }
}
