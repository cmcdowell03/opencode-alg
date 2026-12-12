import { z } from "zod"

const maxRows = 1024
const maxGroups = 16
const maxPairs = maxRows / 2

function safeToken(value: string): boolean {
  return value.length > 0 && value.length <= 80 && !/[^\w.-]/.test(value) &&
    value !== "prototype" && !Object.hasOwn(Object.prototype, value)
}

const token = z.string().refine(safeToken, "Expected a safe token of at most 80 characters")
const label = z.string().min(1).max(4096).refine(value =>
  value === value.trim() && !/[\x00-\x1f\x7f]/.test(value))

function dataRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return (prototype === null || prototype === Object.prototype) &&
    Reflect.ownKeys(value).every(key => {
      const field = Object.getOwnPropertyDescriptor(value, key)
      return typeof key === "string" && safeToken(key) &&
        field?.enumerable === true && Object.hasOwn(field, "value")
    })
}

function denseArray(value: unknown, limit: number): boolean {
  if (!Array.isArray(value) || value.length > limit) return false
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, String(i))
    if (!item || !Object.hasOwn(item, "value")) return false
  }
  return true
}

const columns = z.custom<string[]>(value => denseArray(value, 16)).pipe(z.array(token).max(16))

export const pairedPolicy = z.custom<Record<string, unknown>>(dataRecord).pipe(z.strictObject({
  group: token, factor: token, block: token, unit: token, arm: token,
  baseline: token, intervention: token, equal: columns, flags: columns,
  count: token, offset: token,
}).refine(policy => {
  const { group, factor, block, unit, arm, baseline, intervention, equal, flags, count, offset } = policy
  const fields = [group, factor, block, unit, arm, ...equal, ...flags, count, offset]
  return baseline !== intervention && new Set(fields).size === fields.length
}, "Arm tokens and field roles must be distinct"))

type Scalar = string | number | boolean | null
type Policy = z.output<typeof pairedPolicy>

// Sum binomial coefficients exactly and round once when converting the dyadic probability.
function signTest(reductions: number, increases: number): number {
  const n = reductions + increases
  let coefficient = 1n
  let tail = 1n
  for (let k = 1; k <= increases; k++) {
    coefficient = coefficient * BigInt(n - k + 1) / BigInt(k)
    tail += coefficient
  }
  return Number(tail) * 2 ** -n
}

const tally = z.number().int().min(0).max(maxPairs)
const result = z.strictObject({
  key: token, factor: token, pairs: tally.min(1), reductions: tally, increases: tally, ties: tally,
  pValue: z.number().min(0).max(1),
}).refine(row => row.pairs <= maxPairs && row.ties >= 0 && row.reductions >= 0 && row.increases >= 0 &&
  row.pairs === row.reductions + row.increases + row.ties &&
  row.pValue === signTest(row.reductions, row.increases), "Inconsistent pair counts or pValue")

type Result = z.output<typeof result>

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareResults(a: Result, b: Result): number {
  return compare(a.key, b.key) || compare(a.factor, b.factor)
}

export const pairedResults = z.array(result).max(maxGroups).refine(results =>
  results.reduce((sum, row) => sum + row.pairs, 0) <= maxPairs &&
  results.every((row, i) => i === 0 || compareResults(results[i - 1]!, row) < 0),
"Results must be unique, sorted and within the pair limit")

function invalid(reason: string): never {
  throw new TypeError(`pairedCounts: ${reason}`)
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.length <= 4096)
}

function identifier(value: unknown): value is string | number {
  return (typeof value === "number" && Number.isSafeInteger(value)) || label.safeParse(value).success
}

type Observation = { unit: string | number, count: number, controls: Scalar[] }
type Pair = { baseline?: Observation, intervention?: Observation }
type Group = { key: string, factor: string, blocks: Map<string | number, Pair> }

export function pairedCounts(policy: Policy, rows: Record<string, Scalar>[]): Result[] {
  const p = pairedPolicy.parse(policy)
  if (!denseArray(rows, maxRows)) invalid("invalid rows or row limit exceeded")

  const groups = new Map<string, Group>()
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!dataRecord(row) || !Object.values(row).every(scalar)) invalid("invalid row")
    const read = (field: string) => {
      if (!Object.hasOwn(row, field)) invalid(`missing field: ${field}`)
      return row[field] as Scalar
    }

    const key = token.parse(read(p.group))
    const factor = token.parse(read(p.factor))
    const block = read(p.block), unit = read(p.unit), arm = read(p.arm)
    const count = read(p.count), offset = read(p.offset)
    if (!identifier(block) || !identifier(unit)) invalid("invalid block or unit")
    if (arm !== p.baseline && arm !== p.intervention) invalid("unknown arm")
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) invalid("invalid count")
    const side = arm === p.baseline ? "baseline" : "intervention"
    if (typeof offset !== "number" || (side === "baseline" ? offset <= 0 : offset !== 0)) invalid("invalid offset")
    if (!p.flags.every(field => read(field) === true)) invalid("required flag is not true")
    const controls = p.equal.map(read)
    if (controls.some(value => value === null || (typeof value === "string" && !label.safeParse(value).success)))
      invalid("missing control value")

    const groupId = JSON.stringify([key, factor])
    let group = groups.get(groupId)
    if (!group) {
      if (groups.size === maxGroups) invalid("group limit exceeded")
      group = { key, factor, blocks: new Map() }
      groups.set(groupId, group)
    }
    const pair = group.blocks.get(block) ?? {}
    if (pair[side]) invalid("duplicate arm in block")
    pair[side] = { unit, count, controls }
    group.blocks.set(block, pair)
  }

  return [...groups.values()].map(({ key, factor, blocks }) => {
    let reductions = 0, increases = 0, ties = 0
    for (const { baseline, intervention } of blocks.values()) {
      if (!baseline || !intervention) invalid("incomplete block")
      if (typeof baseline.unit !== typeof intervention.unit || baseline.unit === intervention.unit) invalid("ambiguous unit in block")
      if (!baseline.controls.every((value, i) => value === intervention.controls[i])) invalid("unmatched controls")
      if (intervention.count < baseline.count) reductions++
      else if (intervention.count > baseline.count) increases++
      else ties++
    }
    return { key, factor, pairs: blocks.size, reductions, increases, ties, pValue: signTest(reductions, increases) }
  }).sort(compareResults)
}
