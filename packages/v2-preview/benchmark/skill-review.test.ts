import { test, expect } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendExperience, experienceHash as hash, type ExperienceInput } from "../../../src/experience.ts"
import { reviewSkillTrial } from "./skill-review.ts"

test("offline eligibility needs a fresh gain, intact old successes, complete assignments and independent controls", () => {
  const dir = mkdtempSync(join(tmpdir(), "alg-review-"))
  try {
    const observed_at = "2026-12-12T12:00:00Z"
    const write = (group: string, type: string, sha256: string, data: Partial<ExperienceInput> = {}) =>
      appendExperience(dir, { group, observed_at, kind: "source_artifact", status: "observed",
        source: { id: type === "evaluation-environment" ? "fixture" : "grader", type, sha256 }, retention: "evaluation", summary: "Synthetic trial",
        metrics: { critical: 0 }, skill_version: null, relations: [], ...data })
    const train = write("old", "source", hash("old"))
    const env = write("env", "evaluation-environment", hash("environment"))
    const versions = ["prior", "proposed"].map(name => write("version", "skill", hash(name), { kind: "skill_version" }))
    const tasks = ["fresh", "negative", "unrelated", "retention"].map(group => ({ group, kind: group, source: hash(group) }))
    const plan = { id: "trial", tasks, author: "writer", evaluator: "grader", model: "fixture",
      baseline: hash("prior"), candidate: hash("proposed"), training: [train.id], environment_sha256: env.source.sha256 }
    function pair(task: typeof tasks[number], result: ExperienceInput["status"] = "success", critical = 0) {
      const source = write(task.group, "source", task.source)
      const outcomes = versions.map((v, index) => write(task.group, "independent-grade", hash([task.group, index, result, critical]),
        { kind: "outcome", skill_version: v.source.sha256, status: index ? result : task.kind === "fresh" ? "failure" : "success",
          metrics: { critical: index ? critical : 0 }, relations: [{ kind: "tests", id: source.id },
            { kind: "applied", id: v.id }, { kind: "derived_from", id: env.id }] }))
      return { baseline: outcomes[0]!.id, candidate: outcomes[1]!.id }
    }
    const pairs = tasks.map(task => pair(task))
    const run = (rows = pairs, freeze = plan) => reviewSkillTrial(dir, freeze, hash(freeze), { observed_at, pairs: rows })
    expect(run()).toMatchObject({ eligible: true, gains: 1, regressions: 0, unknown: 0, pairs: 4 })
    const change = (n: number, status: ExperienceInput["status"], critical = 0) =>
      pairs.map((p, i) => i === n ? pair(tasks[i]!, status, critical) : p)
    expect(run(change(3, "failure"))).toMatchObject({ eligible: false, regressions: 1 })
    expect(run(change(2, "failure"))).toMatchObject({ eligible: false, controls: false })
    expect(run(change(1, "indeterminate"))).toMatchObject({ eligible: false, unknown: 1 })
    expect(run(change(0, "failure")).eligible).toBe(false)
    expect(() => run(pairs.slice(1))).toThrow("INCOMPLETE_TRIAL")
    expect(() => run([...pairs].reverse())).toThrow("UNQUALIFIED_GRADE")
    expect(() => run(change(0, "success", 1))).toThrow("UNQUALIFIED_GRADE")
    expect(() => run(pairs, { ...plan, evaluator: "writer" })).toThrow("UNQUALIFIED_TRIAL")
    expect(() => run(pairs, { ...plan, training: [pairs[0]!.candidate] })).toThrow("leakage")
    expect(() => reviewSkillTrial(dir, plan, hash("other"), { observed_at, pairs })).toThrow("UNQUALIFIED_TRIAL")
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 30000)
