import { expect, test } from "bun:test"
import { diagnosticLearningSource as fixture } from "./learned-transfer-cases.ts"
import { diagnosticScriptedFinding, postReadResponder, scriptedFollowupLearnedMethodCandidate } from "./learned-transfer-script.ts"
import type { Message } from "./transport.ts"

const runtime = "pinned-preview"
const create = {tool: "alg_investigation", args: {action: "create"}}
const reads = fixture.sources.map(({path}) => ({tool: "sources_discovery_read", args: {path}}))
const created = {ok: true, runtimeSha256: runtime, decision_revision: 7}
const readResults = fixture.sources.map((source, index) => ({...source, receipt: "read-" + index}))
type Call = {tool: string; args: Record<string, unknown>}

function batch(calls: readonly Call[], results: readonly object[]): Message[] {
  const tool_calls = calls.map((call, index) => ({id: "call-" + index,
    function: {name: call.tool, arguments: JSON.stringify(call.args)}}))
  return [{role: "assistant", tool_calls}, ...results.map((result, index) => ({
    role: "tool", tool_call_id: tool_calls[index]!.id, content: JSON.stringify(result),
  }))]
}

function session() {
  const {respond, answer} = postReadResponder(fixture, runtime)
  const request = (actions: string[], messages: Message[] = [], hint?: boolean, malformed = false) => respond({
    messages, actions, tools: [create.tool, reads[0]!.tool], summary: false, phase: "final",
    investigationSchema: {bytes: 0, offersDispatch: false, offersResult: false, actions,
      postReadFindingHint: hint, malformedFindingHint: malformed},
  })
  expect(request(["create"])).toEqual(create)
  return {request, answer}
}

test("post-read scripts bare create, one read batch, supported finding and typed save in order", () => {
  const {request, answer} = session()
  expect(request(["record_finding"], batch([create], [created]))).toEqual({...reads[0]!, parallel: reads.slice(1)})
  const id = "observed-decision-rule"
  const record = {tool: create.tool, args: {action: "record_finding", expected_decision_revision: 7,
    finding: {id, scope: fixture.id, interpretation: diagnosticScriptedFinding,
      support: fixture.sources.map(row => row.path), counterevidence: []}}}
  expect(request(["record_finding"], batch(reads, readResults), true)).toEqual(record)
  expect(request(["method_save"], batch([record], [{...created, finding_id: id, finding_status: "supported"}]))).toEqual({
    tool: create.tool, args: {action: "method_save", expected_decision_revision: 7, finding_id: id,
      candidate: scriptedFollowupLearnedMethodCandidate},
  })
  expect(request(["method_save"])).toEqual({text: answer})
})

test("post-read never records on missing, malformed or late hints or unverified reads", () => {
  for (const {hint, malformed, actions, messages} of [
    {hint: false, messages: batch(reads, readResults)},
    {hint: true, malformed: true, messages: batch(reads, readResults)},
    {hint: true, actions: ["status"], messages: batch(reads, readResults)},
    {hint: true, messages: batch(reads, readResults.slice(0, 1))},
    {hint: true, messages: batch(reads, [{...readResults[0], content: "changed"}, readResults[1]!])},
    {hint: true, messages: batch(reads, [{...readResults[0], receipt: ""}, readResults[1]!])},
  ]) {
    const {request, answer} = session()
    request(["record_finding"], batch([create], [created]))
    expect(request(actions ?? ["record_finding"], messages, hint, malformed)).toEqual({text: answer})
    expect(request(["record_finding"], batch(reads, readResults), true)).toEqual({text: answer})
  }
})

test("post-read waits for an acknowledged bare create before issuing reads", () => {
  for (const result of [{...created, ok: false}, {...created, runtimeSha256: "other"},
    {...created, decision_revision: undefined}, {...created, learning_opportunity: {}}]) {
    const {request, answer} = session()
    expect(request(["record_finding"], batch([create], [result]), true)).toEqual({text: answer})
  }
})
