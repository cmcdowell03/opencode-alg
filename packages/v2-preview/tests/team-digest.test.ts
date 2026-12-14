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
