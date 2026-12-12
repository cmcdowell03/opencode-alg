// Rows can be typed interfaces. Only fields used by the operation are read.
export type Row = object
type Filter = Record<string, string | boolean>
type Input = {
  cohort: Row[], events: Row[], cohortId: string[], join: string[],
  outcome: string, order: string, group: string, before?: string, where?: Filter,
  corrections?: { rows: Row[], match: string[], from: string, where: Filter },
}
type Group = { key: string, total: number, positives: number }
type Result = { total: number, positives: number, matched: number, unmatched: number, applied: number, groups: Group[] }

function invalid(reason: string): never {
  throw new TypeError(`groupedLatest: ${reason}`)
}

function record(value: unknown): object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid("expected a plain record")
  const proto = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype) invalid("expected a plain record")
  return value
}

function field(row: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(row, key)
  if (!descriptor || !Object.hasOwn(descriptor, "value")) invalid(`missing or non-data field: ${key}`)
  return descriptor.value
}

function options(value: unknown, allowed: string[]): Record<string, unknown> {
  const row = record(value)
  const result: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(row)) {
    if (typeof key !== "string" || !allowed.includes(key)) invalid("unknown option")
    result[key] = field(row, key)
  }
  return result
}

function* items(value: unknown, limit: number): Generator<unknown> {
  if (!Array.isArray(value) || value.length > limit) invalid("invalid array or array limit exceeded")
  for (let i = 0; i < value.length; i++) yield field(value, String(i))
}

function label(value: unknown, allowBlank = false): string {
  if (typeof value !== "string" || value.length > 4096 || (!allowBlank && !value.trim())) invalid("invalid string value")
  return value
}

function column(value: unknown): string {
  const key = label(value)
  if (key !== key.trim() || /[\x00-\x1f\x7f]/.test(key) ||
      key === "prototype" || Object.hasOwn(Object.prototype, key)) invalid("invalid column name")
  return key
}

function columns(value: unknown): string[] {
  const keys = Array.from(items(value, 16), column)
  if (!keys.length || keys.length !== new Set(keys).size) invalid("empty or duplicate key columns")
  return keys
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) invalid("expected a safe integer")
  return value
}

function truth(value: unknown): boolean {
  if (typeof value !== "boolean") invalid("expected a boolean")
  return value
}

function tuple(row: Row, keys: string[]): string {
  return JSON.stringify(keys.map(key => {
    const value = field(row, key)
    return typeof value === "string" ? label(value) : integer(value)
  }))
}

function predicate(value: unknown): (row: Row) => boolean {
  const filter = record(value)
  const entries = Array.from(items(Reflect.ownKeys(filter), 16), raw => {
    const key = column(raw)
    const expected = field(filter, key)
    return [key, typeof expected === "string" ? label(expected, true) : truth(expected)] as const
  })
  return row => {
    let matches = true
    for (const [key, expected] of entries) {
      const actual = field(row, key)
      const scalar = typeof actual === "string" ? label(actual, true) : truth(actual)
      if (scalar !== expected) matches = false
    }
    return matches
  }
}

const maxRows = 100_000

/** Totals cover the whole cohort. Groups count matched rows, and applied counts correction hits. */
export function groupedLatest(input: Input): Result {
  const spec = options(input, ["cohort", "events", "cohortId", "join", "outcome", "order", "group", "before", "where", "corrections"])
  const id = columns(spec.cohortId), join = columns(spec.join)
  const order = column(spec.order), outcome = column(spec.outcome), group = column(spec.group)
  const before = spec.before === undefined ? undefined : column(spec.before)
  const eligible = predicate(spec.where === undefined ? {} : spec.where)
  const corrections = new Map<string, number>()
  let match: string[] | undefined
  if (spec.corrections !== undefined) {
    if (before === undefined) invalid("corrections require before")
    const fix = options(spec.corrections, ["rows", "match", "from", "where"])
    match = columns(fix.match)
    const from = column(fix.from), verified = predicate(fix.where)
    for (const value of items(fix.rows, maxRows)) {
      const row = record(value)
      if (!verified(row)) continue
      const key = tuple(row, match)
      if (corrections.has(key)) invalid("duplicate correction key")
      corrections.set(key, integer(field(row, from)))
    }
  }

  const events = new Map<string, { order: number, group: string }[]>()
  for (const value of items(spec.events, maxRows)) {
    const row = record(value)
    if (!eligible(row)) continue
    const key = tuple(row, join)
    const entry = { order: integer(field(row, order)), group: label(field(row, group)) }
    const bucket = events.get(key)
    if (bucket) bucket.push(entry)
    else events.set(key, [entry])
  }
  for (const bucket of events.values()) {
    bucket.sort((a, b) => a.order - b.order)
    for (let i = 1; i < bucket.length; i++) {
      if (bucket[i]!.order === bucket[i - 1]!.order) invalid("ambiguous event order within join key")
    }
  }

  const ids = new Set<string>(), groups = new Map<string, Group>()
  let positives = 0, matched = 0, applied = 0
  for (const value of items(spec.cohort, maxRows)) {
    const row = record(value), key = tuple(row, id)
    if (ids.has(key)) invalid("duplicate cohort ID")
    ids.add(key)
    const positive = Number(truth(field(row, outcome)))
    positives += positive
    let cutoff = before === undefined ? undefined : integer(field(row, before))
    const corrected = match && corrections.get(tuple(row, match))
    if (corrected !== undefined) {
      cutoff = corrected
      applied++
    }
    const bucket = events.get(tuple(row, join)) ?? []
    let low = 0, high = bucket.length
    while (cutoff !== undefined && low < high) {
      const mid = (low + high) >>> 1
      if (bucket[mid]!.order < cutoff) low = mid + 1
      else high = mid
    }
    const event = bucket[high - 1]
    if (!event) continue
    matched++
    const count = groups.get(event.group) ?? { key: event.group, total: 0, positives: 0 }
    count.total++
    count.positives += positive
    groups.set(event.group, count)
  }
  return {
    total: ids.size, positives, matched, unmatched: ids.size - matched, applied,
    groups: [...groups.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  }
}
