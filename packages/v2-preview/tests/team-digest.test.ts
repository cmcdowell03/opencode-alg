import { expect, test } from "bun:test"
import { DIGEST_MAX_CHARS, renderDigest } from "../src/team/digest.ts"
import { DEPENDENCY_CHARS, dependencyDigest } from "../src/team/prompt.ts"
import { noTokens, type RunState, type TaskState } from "../src/team/store.ts"

const answer = (i: number) => "slice " + i + ": T1 2/41; T2 1/40; T3 3/39; T4 4/40; T5 0/42; T6 1/40"

function task(i: number): TaskState {
  return {
    id: "count-" + i, group: "count", specialist: "counter", task: "Count your slice.", item: "records-" + (i * 10 + 1) + "-" + (i * 10 + 10),
    depends_on: [], status: "done", attempt: 1, repaired: false, playbook: "none", model: "openai/luna", tokens: noTokens(), ms: 1,
    history: [],
    report: { summary: "Counted every unit in my slice. ".repeat(18), answer: answer(i),
      findings: Array.from({ length: 12 }, (_, f) => ({ claim: "Lot L" + (1000 + f) + " has 2 final rejects", evidence: ["lots/L" + (1000 + f) + ".csv"],
        confidence: "high" as const })),
      open_questions: [], lessons: [], skills_used: [] },
  }
}

const run = (n: number): RunState => ({ version: 1, runId: "team-0123456789abcdef", owner: "owner", created: 1, updated: 1,
  status: "done", tasks: Array.from({ length: n }, (_, i) => task(i + 1)) })

test("a wide fan-out digest stays valid JSON and keeps every answer that fits", () => {
  for (const n of [8, 24, 40]) {
    const text = renderDigest(run(n))
    expect(text.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS)
    const digest = JSON.parse(text)
    const shown = digest.tasks.length
    expect(shown + (digest.omitted_tasks ?? 0)).toBe(n)
    if (n <= 24) {
      expect(shown).toBe(n)
      // Answers are shed last: the per-tool counts survive.
      for (const row of digest.tasks) expect(row.answer).toContain("T4 4/40")
    }
  }
  const huge = JSON.parse(renderDigest(run(64)))
  expect(huge.omitted_tasks).toBeGreaterThan(0)
  expect(huge.next).toContain("omits")
})

test("a combining task receives every slice's answer", () => {
  const deps = run(24).tasks
  const text = dependencyDigest(deps)
  expect(text.length).toBeLessThanOrEqual(DEPENDENCY_CHARS)
  const rows = JSON.parse(text)
  expect(Array.isArray(rows)).toBeTrue()
  expect(rows).toHaveLength(24)
  for (const [i, row] of rows.entries()) expect(row.answer).toBe(answer(i + 1))
  // Far more inputs than fit are counted, not cut mid-JSON.
  const many = JSON.parse(dependencyDigest(Array.from({ length: 200 }, (_, i) => task(i + 1))))
  expect(many.results.length + many.omitted_results).toBe(200)
})

test("a reduced fan-out is one row of totals whose size does not grow with its width", () => {
  const reduced = (n: number, change: (task: TaskState, i: number) => void = () => {}): RunState => {
    const state = run(n)
    state.fans = { count: { reduce: "sum" } }
    for (const [i, row] of state.tasks.entries()) {
      row.fan = "count"
      row.report!.data = { records: 10, T4: { rejects: 4, units: 40 } }
      change(row, i)
    }
    return state
  }
  const sizes = [4, 24, 64].map(n => {
    const text = renderDigest(reduced(n))
    const digest = JSON.parse(text)
    expect(digest.tasks).toBeUndefined()
    expect(digest.fan_out).toEqual([{ id: "count", specialist: "counter", reduce: "sum", slices: n, done: n,
      totals: { records: 10 * n, T4: { rejects: 4 * n, units: 40 * n } } }])
    expect(digest.next).toContain("cover every slice")
    return text.length
  })
  expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(20)
  expect(Math.max(...sizes)).toBeLessThan(500)

  // Slices that stopped, and keys only some slices used, are named; the totals count finished slices only.
  const partial = JSON.parse(renderDigest(reduced(24, (row, i) => {
    if (i < 9) { row.status = "failed"; row.error = "worker session failed"; delete row.report }
    if (i === 20) row.report!.data = { record_count: 10 }
  })))
  expect(partial.fan_out[0]).toMatchObject({ slices: 24, done: 15, totals: { records: 140, record_count: 10 }, not_done_more: 3,
    keys_missing_from_some_slices: ["records", "T4", "record_count"] })
  expect(partial.fan_out[0].not_done).toHaveLength(6)
  expect(partial.next).toContain("9 slices did not finish")

  // A task that depends on the fan-out is handed the totals, not 64 reports.
  const rows = JSON.parse(dependencyDigest(reduced(64).tasks, { count: { reduce: "sum" } }))
  expect(rows).toEqual([{ task: "count", slices: 64, totals: { records: 640, T4: { rejects: 256, units: 2560 } } }])
})

test("a fan-out that was not reduced is pointed at the summed form once its answers no longer fit", () => {
  const slice = (i: number): TaskState => ({ ...task(i), fan: "count",
    report: { ...task(i).report!, answer: "Per-tool totals: " + Array.from({ length: 12 }, (_, t) => "T" + (t + 1) + " " + i + " final rejects / " + (200 + t) + " inspected units").join("; ") } })
  const wide = (n: number): RunState => ({ ...run(0), tasks: Array.from({ length: n }, (_, i) => slice(i + 1)) })
  // 24 slices fit only with their answers cut, so adding them up from the digest is impossible.
  const cut = JSON.parse(renderDigest(wide(24)))
  expect(cut.tasks).toHaveLength(24)
  expect(cut.tasks[0].answer.endsWith("…")).toBe(true)
  expect(cut.next).toContain("was not reduced")
  expect(cut.next).toContain("reduce \"sum\"")
  // Too many to list at all: the same advice, not an instruction to read every one.
  const omitted = JSON.parse(renderDigest(wide(64)))
  expect(omitted.omitted_tasks).toBeGreaterThan(0)
  expect(omitted.next).toContain("slices of a fan-out that was not reduced")
  expect(omitted.next).not.toContain("for each")
  // A few slices whose answers fit whole, and tasks that are not a fan-out, keep the plain wording.
  const short: RunState = { ...run(0), tasks: Array.from({ length: 3 }, (_, i) => ({ ...task(i + 1), fan: "count" })) }
  expect(JSON.parse(renderDigest(short)).next).not.toContain("reduce")
  expect(JSON.parse(renderDigest(run(24))).next).not.toContain("reduce")
  expect(JSON.parse(renderDigest(run(64))).next).toContain("for each")
})
