import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { initNodeStates, readyNodes, wireInputs } from "../../../src/graph.ts"
import { graphSha256 } from "../../../src/graph-revision.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { createRun } from "../../../src/store.ts"
import { RESEARCH_DIAMOND } from "../../../src/templates.ts"
import type { GraphDef, RunState } from "../../../src/types.ts"
import { proposeProbe } from "./graph-proposal.ts"

// Scripted sensitivity experiment. Exercise actual DAG readiness, input wiring
// and retry capacity. Fixed agents and a separate oracle, no model efficacy claim.
const packets = [
  { a: 8, b: 10, offset: -3, retry: false, expected: "later" },
  { a: 8, b: 10, offset: 0, retry: true, expected: "earlier" },
  { a: 11, b: 10, offset: 0, retry: false, expected: "later" },
]
function exercise(plan: RunState, graph: GraphDef, packet: typeof packets[number]) {
  const run = { ...plan, graph, nodes: initNodeStates(graph) }
  let spent = 0
  while (spent < graph.max_global_attempts) {
    const node = readyNodes(run)[0]
    if (!node) break
    const state = run.nodes[node.id]!
    const input = wireInputs(node, run)
    spent++
    state.current_attempt++
    if (node.id === "explore_a" && packet.retry && state.current_attempt === 1) {
      if (node.loop!.max_attempts < 2) break
      continue
    }
    if (node.agent === "checker") {
      expect(node.isolated_check).toBe(true)
      expect(input).not.toHaveProperty("challenge")
      return { pass: input.claimed === packet.expected, spent }
    }
    const a = input.explore_a as { time: number; offset: number }
    if (node.id === "explore_a") state.output = { time: packet.a, offset: packet.offset }
    else if (node.id === "explore_b") state.output = packet.b
    else if (node.id === "probe") state.output = { comparable: a.offset === 0 }
    else {
      const adjust = (input.challenge as { comparable: boolean } | undefined)?.comparable === false
      state.output = a.time - (adjust ? a.offset : 0) < Number(input.explore_b) ? "earlier" : "later"
    }
    state.status = "done"
  }
  return { pass: false, spent }
}

test("one funded probe preserves the original plan and detects a lost success on a fresh packet", () => {
  const projectDirectory = mkdtempSync(join(tmpdir(), "alg-probe-"))
  try {
    const run = createRun({ projectDirectory, ownerSessionId: "owner", goal: "Order two events",
      criteria: ["Use comparable times"], graph: RESEARCH_DIAMOND, mode: "dry" })
    const snapshot = structuredClone(run)
    const parent = graphSha256(run.graph)
    const data = sha256Json(packets.map(({ expected: _oracle, ...source }) => source))
    const request = { version: 1, parent, hypothesis: "Offset changes the order", specialist: "timing", fundFrom: "explore_a" }
    const plan = proposeProbe(run, "owner", data, request)
    expect(plan.revision).toBe(proposeProbe(run, "owner", data, request).revision)
    expect(plan.revision).not.toBe(proposeProbe(run, "owner", sha256Json("another"), request).revision)
    expect(plan.graph.nodes.find(n => n.agent === "checker")).toEqual(run.graph.nodes.find(n => n.agent === "checker"))
    for (const graph of [run.graph, plan.graph]) {
      expect(graph.max_global_attempts).toBe(8)
      expect(graph.nodes.reduce((sum, n) => sum + n.loop!.max_attempts, 0)).toBe(8)
    }
    const pairs = packets.map(packet => [exercise(run, run.graph, packet), exercise(run, plan.graph, packet)])
    expect(pairs.map(pair => pair.map(row => row.pass))).toEqual([[false, true], [true, false], [true, true]])
    expect(pairs.map(pair => pair.map(row => row.spent))).toEqual([[4, 5], [5, 1], [4, 5]])
    for (const delta of [{ parent: sha256Json("stale") }, { checker: false }, { depends_on: ["check"] },
      { tools: ["new"] }, { attempts: 2 }, { specialist: "checker" }])
      expect(() => proposeProbe(run, "owner", data, { ...request, ...delta })).toThrow()
    expect(() => proposeProbe(run, "child", data, request)).toThrow()
    expect(() => proposeProbe({ ...run, mode: "live" }, "owner", data, request)).toThrow()
    expect(() => proposeProbe({ ...run, global_attempts: 1 }, "owner", data, request)).toThrow()
    expect(run).toEqual(snapshot)
  } finally { rmSync(projectDirectory, { recursive: true, force: true }) }
})
