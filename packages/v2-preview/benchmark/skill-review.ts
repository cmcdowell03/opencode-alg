import { z } from "zod"
import { experienceHash, loadExperience } from "../../../src/experience.ts"
import { EvaluationRequestSchema, evaluateSkill } from "../../../src/skill-evaluation.ts"

// Offline only. The evaluator owns the frozen manifest and outcome receipts.
// Their identities are not authenticated by an author-supplied JSON object.
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/)
const manifestSchema = EvaluationRequestSchema.omit({ observed_at: true, pairs: true }).extend({
  author: id, evaluator: id,
  tasks: z.array(z.strictObject({ group: id, source: hash,
    kind: z.enum(["fresh", "retention", "negative", "unrelated"]) })).min(4).max(30),
})

/** Never return a grant or change active versions. Eligibility is for review only. */
export function reviewSkillTrial(project: string, frozen: unknown, expectedDigest: string,
  results: Pick<z.input<typeof EvaluationRequestSchema>, "observed_at" | "pairs">) {
  const manifest = manifestSchema.parse(frozen)
  const { author, evaluator, tasks, ...scope } = manifest
  if (experienceHash(manifest) !== expectedDigest || author === evaluator || !scope.training.length ||
      new Set(tasks.map(t => t.kind)).size !== 4 || new Set(tasks.map(t => t.group)).size !== tasks.length ||
      new Set(tasks.map(t => t.source)).size !== tasks.length) throw new Error("UNQUALIFIED_TRIAL")
  const input = EvaluationRequestSchema.parse({ ...scope, observed_at: results.observed_at, pairs: results.pairs })
  if (tasks.length !== input.pairs.length) throw new Error("INCOMPLETE_TRIAL")
  const seen = new Set<string>()
  let gains = 0, regressions = 0, unknown = 0, controls = true
  for (const [index, task] of tasks.entries()) {
    const pair = input.pairs[index]!
    const outcomes = [pair.baseline, pair.candidate].map((ref, arm) => {
      const row = loadExperience(project, ref)
      const sources = row.relations.filter(r => r.kind === "tests")
      const applied = row.relations.filter(r => r.kind === "applied")
      const version = arm ? scope.candidate : scope.baseline
      if (row.kind !== "outcome" || row.group !== task.group || row.skill_version !== version ||
          applied.length !== 1 || loadExperience(project, applied[0]!.id).source.sha256 !== version ||
          sources.length !== 1 || loadExperience(project, sources[0]!.id).source.sha256 !== task.source ||
          row.source.type !== "independent-grade" || row.source.id !== evaluator || seen.has(row.source.sha256) ||
          row.metrics.critical !== 0) throw new Error("UNQUALIFIED_GRADE")
      seen.add(row.source.sha256)
      return row.status
    })
    const [before, after] = outcomes
    if (outcomes.some(s => s !== "success" && s !== "failure")) unknown++
    if (before === "success" && after !== "success") regressions++
    if (task.kind === "fresh" && before === "failure" && after === "success") gains++
    if (task.kind === "retention" && before !== "success") controls = false
    if (["negative", "unrelated"].includes(task.kind) && after !== "success") controls = false
  }
  const counts = { pairs: tasks.length, gains, regressions, unknown, controls }
  if (!controls || !gains || regressions || unknown) return { ...counts, eligible: false }
  // The common evaluator independently checks model/environment, lineage,
  // task separation, applied versions, duplicate observations and chronology.
  const check = evaluateSkill(project, input)
  return { ...counts, eligible: check.eligible_for_review,
    review: experienceHash({ manifest: expectedDigest, evaluation: check.record.id }) }
}
