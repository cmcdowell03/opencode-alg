import { expect, test } from "bun:test"
import { groupedLatest } from "../src/evidence-aggregate.ts"

interface Sample { batch: string; unit: number; measured: number; passed: boolean }
const cohort: Sample[] = [
  { batch: "a", unit: 1, measured: 10, passed: true },
  { batch: "a", unit: 2, measured: 10, passed: false },
  { batch: "b", unit: 1, measured: 10, passed: true },
]
const events = [
  { batch: "a", unit: 2, time: 10, station: "later", phase: "run", ready: true },
  { batch: "a", unit: 1, time: 3, station: "Z", phase: "run", ready: true },
  { batch: "a", unit: 1, time: 8, station: "A", phase: "run", ready: true },
  { phase: "run", ready: false },
  { phase: "other", ready: true },
]
const input = {
  cohort, events, cohortId: ["batch", "unit"], join: ["batch"],
  outcome: "passed", order: "time", group: "station",
  where: { phase: "run", ready: true },
}

test("latest batch and strict-before unit joins produce independent breakdowns", () => {
  expect(groupedLatest(input)).toEqual({
    total: 3, positives: 2, matched: 2, unmatched: 1, applied: 0,
    groups: [{ key: "later", total: 2, positives: 1 }],
  })
  expect(groupedLatest({ ...input, join: ["batch", "unit"], before: "measured" })).toEqual({
    total: 3, positives: 2, matched: 1, unmatched: 2, applied: 0,
    groups: [{ key: "A", total: 1, positives: 1 }],
  })
})

test("corrects only exact verified keys, uses strict cutoffs, and sorts groups", () => {
  const corrections = {
    rows: [
      { batch: "a", unit: 1, measured: 10, revised: 8, status: "verified" },
      { batch: "a", unit: 1, measured: 11, revised: 0, status: "verified" },
      { batch: "a", unit: 2, measured: 10, revised: 0, status: "pending" },
      { batch: "b", unit: 1, measured: 10, revised: 0, status: "verified" },
    ],
    match: ["batch", "unit", "measured"], from: "revised", where: { status: "verified" },
  }
  const spec = { ...input, before: "measured", corrections }
  const expected = {
    total: 3, positives: 2, matched: 2, unmatched: 1, applied: 2,
    groups: [{ key: "A", total: 1, positives: 0 }, { key: "Z", total: 1, positives: 1 }],
  }
  expect(groupedLatest(spec)).toEqual(expected)
  expect(groupedLatest({
    ...spec, cohort: [...cohort].reverse(), events: [...events].reverse(),
    corrections: { ...corrections, rows: [...corrections.rows].reverse() },
  })).toEqual(expected)
  expect(groupedLatest({
    ...spec, corrections: { ...corrections, rows: [{ ...corrections.rows[0]!, revised: 0 }] },
  })).toMatchObject({ matched: 1, unmatched: 2, applied: 1 })
  expect(() => groupedLatest({
    ...spec, corrections: { ...corrections, rows: [...corrections.rows, corrections.rows[0]!] },
  })).toThrow("duplicate correction key")
  expect(() => groupedLatest({ ...spec, before: undefined })).toThrow("corrections require before")
})

test("uses exact, collision-free tuple keys", () => {
  expect(groupedLatest({
    ...input, cohortId: ["x", "y"], join: ["x", "y"], where: {},
    cohort: [{ x: "a|b", y: "c", passed: true }, { x: "1", y: "c", passed: true }],
    events: [{ x: "a", y: "b|c", time: 1, station: "A" }, { x: 1, y: "c", time: 2, station: "B" }],
  })).toEqual({ total: 2, positives: 2, matched: 0, unmatched: 2, applied: 0, groups: [] })
})

test("rejects duplicate cohort IDs and tied order in an eligible join bucket", () => {
  expect(() => groupedLatest({ ...input, cohort: [...cohort, cohort[0]!] })).toThrow("duplicate cohort ID")
  expect(() => groupedLatest({
    ...input, events: [...events, { ...events[0]!, unit: 5, station: "other" }],
  })).toThrow("ambiguous event order")
})

test("fails closed on malformed options, unsafe fields, and invalid keys", () => {
  for (const patch of [
    { before: null }, { wher: {} }, { where: { phase: 1 } }, { where: null },
    { join: [] }, { join: ["batch", "batch"] }, { join: ["__proto__"] }, { join: [""] },
    { cohort: [null] }, { cohort: Array(1) }, { cohort: Array(100_001) },
    { cohort: [{ ...cohort[0]!, passed: "true" }] },
    { cohort: [{ ...cohort[0]!, unit: Number.NaN }] },
    { cohort: [{ ...cohort[0]!, get passed() { throw new Error("unexpected getter") } }] },
    { events: [{ ...events[0]!, time: Number.MAX_SAFE_INTEGER + 1 }] },
    { events: [{ ...events[0]!, station: false }] },
    { events: [{ phase: "other" }] },
  ]) {
    expect(() => groupedLatest({ ...input, ...patch } as Parameters<typeof groupedLatest>[0])).toThrow(TypeError)
  }
})
