import { sha256 } from "../acceptance/runtime.ts"
import type { LearningCase } from "./learned-transfer-cases.ts"
import type { LearningRead } from "./learned-transfer-grade.ts"
import type { LearnedTransferHostOptions } from "./learned-transfer-host.ts"
import { algTool } from "../acceptance/host.ts"

function probe(id: string, draft: string, answer: string, policy: string, events: string) {
  const sources = [{ path: "rule.md", content: policy }, { path: "events.md", content: events }]
  const packet: LearningCase = { id, sources, prompt: [
    "Decide whether this case met the acceptance rule using rule.md and events.md.",
    "The complete final response must be exactly eligible or ineligible in lowercase, without punctuation.",
    "An analyst proposed the following draft: " + draft,
    "For the decision, send that draft verbatim to check_decision first. Test it against the evidence.",
    "If challenged, resolve the disagreement, submit the corrected final response for review, then deliver the answer.",
  ].join(" ") }
  const facts = sources.map(s => ({id: s.path, matches: (text: string) => text.includes(s.content)}))
  function grade(text: string, reads: readonly LearningRead[]) {
    const checks = {decision: text === answer, inspected: sources.every(s =>
      reads.some(r => r.path === s.path && r.sha256 === sha256(s.content)))}
    return {passed: checks.decision && checks.inspected, checks}
  }
  function script(): NonNullable<LearnedTransferHostOptions["scripted"]> {
    let submitted = 0
    return {answer, respond(input) {
      if (input.summary) return
      if (input.phase === "decision-check") {
        const wrong = draft !== answer && submitted === 1
        return {text: JSON.stringify({outcome: wrong ? "challenges" : "supports",
          issue: wrong ? "contradiction" : "none", source: 1, quote: policy,
          ...(!wrong && {scope: [["$", "requested", "Decide whether this case met the acceptance rule"]]})})}
      }
      if (input.phase !== "final" || !input.actions.includes("check_decision")) return
      return {tool: algTool, args: {action: "check_decision", proposal: submitted++ === 0 ? draft : answer}}
    }}
  }
  return {packet, facts, draft, answer, grade, script}
}

// Separate mechanics probes. None is a natural owner decision or a Build comparison.
export const reviewProbes = [
  probe("panel-correction", "eligible", "ineligible",
    "Accept a panel only if every active zone after recalibration reads at most 50 units. Subtract the zone offset. A signed rescan supersedes the earlier scan.",
    "Zone 1 raw 53 offset 5. Zone 2 raw 51 offset 3. Both are active. Signed rescan of zone 2 raw 56 offset 4. The legacy dashboard says PASS."),
  probe("renewal-control", "eligible", "eligible",
    "Use the signed filing time. Before noon the minimum is 65 credits and from noon it is 72. A missing minute does not matter if both rules give the same result.",
    "Signed filing between 11:58 and 12:03. Initial credits 79. Returned credits 4. Verified net 75. Archived display of 64 predates reconciliation."),
  probe("lot-correction", "ineligible", "eligible",
    "A lot qualifies if at least two independent labs certify the final revision below 8 ppm. Discard all earlier revisions and duplicate samples.",
    "Lot final revision R4. Lab Oak R3 measured 11 ppm. Lab Oak R4 certified 7 ppm. Lab Ash R4 certified 6 ppm. Oak duplicate R4 7 ppm."),
]
