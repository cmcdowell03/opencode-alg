import { z } from "zod"
import { validateGraph } from "../../../src/graph.ts"
import { graphSha256, reviseGraph } from "../../../src/graph-revision.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { RESEARCH_DIAMOND } from "../../../src/templates.ts"
import type { RunState } from "../../../src/types.ts"

// A proposal is data for an isolated trial. No write, tool registration, live
// bridge or model-selected rights. The evaluator owns the source snapshot.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const proposal = z.strictObject({
  version: z.literal(1), parent: digest,
  hypothesis: z.string().trim().min(1).max(500),
  specialist: z.enum(["timing", "identity", "missingness"]),
  fundFrom: z.enum(["explore_a", "explore_b"]),
})
const questions = {
  timing: "Can clock differences reverse the proposed order of events?",
  identity: "Could matching keys describe different entities?",
  missingness: "Which missing observations could reverse this claim?",
}

export function proposeProbe(run: RunState, caller: string, admittedSources: string, raw: unknown) {
  const plan = proposal.parse(raw)
  const baseline = validateGraph(RESEARCH_DIAMOND)
  if (run.mode !== "dry" || run.status !== "planning" || run.global_attempts !== 0 ||
      run.owner_session_id !== caller || graphSha256(baseline) !== graphSha256(run.graph) ||
      Object.values(run.nodes).some(n => n.status !== "pending" || n.current_attempt || n.attempts.length))
    throw new Error("PROBE_REQUIRES_PRISTINE_RESEARCH_PLAN")
  // Transfer one retry, never top up the plan. Probe sees precisely the same
  // explorer outputs as synthesis. It cannot change what the final checker reads.
  const hypothesis = questions[plan.specialist]
  const synthesis = baseline.nodes.find(n => n.id === "research")!
  baseline.nodes.find(n => n.id === plan.fundFrom)!.loop!.max_attempts--
  baseline.nodes.splice(baseline.nodes.indexOf(synthesis), 0, {
    id: "probe", agent: "researcher", depends_on: [...synthesis.depends_on],
    description: hypothesis, inputs: { ...synthesis.inputs, question: JSON.stringify(hypothesis) },
    loop: { max_attempts: 1, gate: "schema" },
  })
  synthesis.depends_on.push("probe")
  synthesis.inputs = { ...synthesis.inputs, challenge: "probe" }
  const { graph, receipt } = reviseGraph({ run, graph: baseline, requestedBy: caller, reason: plan.hypothesis,
    expectedGraphSha256: plan.parent })
  const scope = sha256Json({ run: run.run_id, owner: caller, project: run.project_directory,
    goal: run.goal, criteria: run.criteria, models: run.model_snapshot, sources: digest.parse(admittedSources) })
  return { graph, receipt, scope, revision: sha256Json({ scope, plan, graph: receipt.graph_sha256 }),
    stop: "one-probe-no-retry" as const }
}
