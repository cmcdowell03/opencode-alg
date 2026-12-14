import { asObject } from "../acceptance/host.ts"
import { recordTools } from "./scale-tools.ts"

export const scriptedScaleModel = { providerID: "scale-script", id: "fixture" }

type Role = "build" | "owner" | "worker" | "checker"

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  return Array.isArray(content) ? content.flatMap(part => {
    const row = asObject(part)
    return row?.type === "text" && typeof row.text === "string" ? [row.text] : []
  }).join("\n") : ""
}

/**
 * Transport rehearsal only. Each role takes a fixed path through the real host:
 * Build lists and reads; the owner dispatches one range fan-out that the plugin
 * reduces, with a sampled check; each worker reads the first record of its slice
 * and reports how many records the slice holds; the checker passes. The final
 * answer is supplied by the caller, so nothing here measures reasoning.
 */
export function startScaleScript(options: { answer: string; paths: string[]; sliceSize: number }) {
  const requests: { role: Role; turn: number; tools: string[] }[] = []
  let failure: string | null = null
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, development: false, maxRequestBodySize: 4 * 1024 * 1024,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method === "GET" && path === "/v1/models")
        return Response.json({ object: "list", data: [{ id: scriptedScaleModel.id, object: "model", owned_by: "fixture" }] })
      if (request.method !== "POST" || path !== "/v1/chat/completions") return new Response(null, { status: 404 })
      const body = asObject(await request.json())
      if (body?.model !== scriptedScaleModel.id || !Array.isArray(body.messages)) return new Response(null, { status: 400 })
      const tools = (Array.isArray(body.tools) ? body.tools : []).flatMap(tool => {
        const name = asObject(asObject(tool)?.function)?.name
        return typeof name === "string" ? [name] : []
      })
      const messages = body.messages.map(m => asObject(m) ?? {})
      const firstUser = textOf(messages.find(m => m.role === "user")?.content)
      const role: Role = firstUser.includes("checker on an ALG team") ? "checker"
        : firstUser.includes("specialist on an ALG team") ? "worker"
        : tools.includes("alg_team") ? "owner" : "build"
      const turn = messages.filter(m => m.role === "assistant").length
      requests.push({ role, turn, tools })
      if (!tools.includes(recordTools.read)) {
        // Title and summary requests carry no tools; answer them plainly.
        if (tools.length === 0) return respond({ content: "Scale benchmark" })
        failure = "SCRIPTED_TOOL_SCOPE_UNEXPECTED"
        return new Response(null, { status: 400 })
      }
      const slice = /Item assigned to you: (\d+)-(\d+)/.exec(firstUser)
      let step: { tool: string; args: unknown } | { content: string }
      if (role === "build") {
        step = turn === 0 ? { tool: recordTools.list, args: {} }
          : turn === 1 ? { tool: recordTools.read, args: { path: options.paths[0] } }
          : { content: options.answer }
      } else if (role === "owner") {
        step = turn === 0 ? { tool: "alg_team", args: { action: "run", goal: "Find the tool with the highest final reject rate.", tasks: [
          { id: "count", specialist: "counter",
            task: "Your slice is a range of zero-based positions in the order records_list returns paths. Read every record in it and report data {records}.",
            range: { from: 0, to: options.paths.length - 1, size: options.sliceSize }, reduce: "sum",
            check: { specialist: "verifier", sample: 2 } },
        ] } } : { content: options.answer }
      } else if (role === "worker") {
        const first = slice ? options.paths[Number(slice[1])] : undefined
        if (!slice || !first) {
          failure = "SCRIPTED_WORKER_WITHOUT_SLICE"
          return new Response(null, { status: 400 })
        }
        step = turn === 0 ? { tool: recordTools.read, args: { path: first } }
          : { content: "```json\n" + JSON.stringify({ summary: "Counted positions " + slice[1] + " to " + slice[2],
            data: { records: Number(slice[2]) - Number(slice[1]) + 1 },
            findings: [{ claim: "Read the assigned records", evidence: [first], confidence: "high" }],
            lessons: [{ kind: "gotcha", text: "A reject followed by a passing rework row is a pass; count the last row per unit." }],
            open_questions: [], skills_used: [] }) + "\n```" }
      } else {
        step = { content: "```json\n" + JSON.stringify({ summary: "Counts verified", findings: [], open_questions: [], lessons: [],
          skills_used: [], verdict: { result: "pass", failures: [] } }) + "\n```" }
      }
      return respond(step)
    },
  })
  function respond(step: { tool: string; args: unknown } | { content: string }) {
    const base = { id: "scale-" + requests.length, created: 1, model: scriptedScaleModel.id, object: "chat.completion.chunk" }
    const delta = "tool" in step ? { tool_calls: [{ index: 0, id: base.id, type: "function",
      function: { name: step.tool, arguments: JSON.stringify(step.args) } }] } : { content: step.content }
    const chunk = (choices: unknown[], usage?: unknown) => "data: " + JSON.stringify({ ...base, choices, usage }) + "\n\n"
    return new Response(chunk([{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }]) +
      chunk([{ index: 0, delta: {}, finish_reason: "tool" in step ? "tool_calls" : "stop" }]) +
      chunk([], { prompt_tokens: 300, completion_tokens: 30, total_tokens: 330 }) + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } })
  }
  return { url: server.url.origin + "/v1", requests, failure: () => failure, stop: () => server.stop(true) }
}
