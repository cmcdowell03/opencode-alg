import { randomUUID } from "node:crypto"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { MAX_SCALE_SIZE, type ScaleRecord } from "./scale-cases.ts"

/** MCP server name; OpenCode exposes the tools as records_list, records_read and records_read_many. */
export const RECORDS_SERVER = "records"
export const recordTools = { list: RECORDS_SERVER + "_list", read: RECORDS_SERVER + "_read", readMany: RECORDS_SERVER + "_read_many" }
export const LIST_PAGE = 100
export const READ_MANY = 20

const definitions = [
  { name: "list", description: "List record paths, " + LIST_PAGE + " per page. Pass offset to continue.",
    inputSchema: { type: "object" as const, properties: { offset: { type: "integer", minimum: 0 } }, required: [], additionalProperties: false } },
  { name: "read", description: "Read one whole record at an exact path returned by list.",
    inputSchema: { type: "object" as const, properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false } },
  { name: "read_many", description: "Read up to " + READ_MANY + " whole records at exact paths returned by list.",
    inputSchema: { type: "object" as const, properties: { paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: READ_MANY } },
      required: ["paths"], additionalProperties: false } },
]

/** Same read-only tools for every arm and every worker. Counts calls and distinct reads. */
export function startRecords(records: readonly ScaleRecord[]) {
  if (!records.length || records.length > MAX_SCALE_SIZE) throw new Error("Expected 1 to " + MAX_SCALE_SIZE + " records")
  const contents = new Map(records.map(r => {
    if (!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(r.path) || Buffer.byteLength(r.content) > 16 * 1024)
      throw new Error("Invalid record")
    return [r.path, r.content]
  }))
  const paths = [...contents.keys()].sort()
  const endpoint = "/" + randomUUID()
  const reads = new Map<string, number>()
  const counts = { list: 0, read: 0, denied: 0 }
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, development: false, maxRequestBodySize: 16 * 1024,
    async fetch(request) {
      if (new URL(request.url).pathname !== endpoint || request.method !== "POST") return new Response(null, { status: 404 })
      const mcp = new Server({ name: "scale-records", version: "1.0" }, { capabilities: { tools: {} } })
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitions }))
      mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const args = params.arguments ?? {}
        if (params.name === "list") {
          counts.list++
          const offset = typeof args.offset === "number" && Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
          const page = paths.slice(offset, offset + LIST_PAGE)
          const next = offset + LIST_PAGE < paths.length ? offset + LIST_PAGE : null
          return { content: [{ type: "text", text: JSON.stringify({ total: paths.length, offset, paths: page, next_offset: next }) }] }
        }
        if (params.name === "read_many") {
          const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === "string").slice(0, READ_MANY) : []
          const found = paths.flatMap(path => {
            const content = contents.get(path)
            if (content === undefined) { counts.denied++; return [] }
            counts.read++
            reads.set(path, (reads.get(path) ?? 0) + 1)
            return ["=== " + path + " ===\n" + content]
          })
          if (!found.length) return { isError: true, content: [{ type: "text", text: "Record paths unavailable" }] }
          return { content: [{ type: "text", text: found.join("\n") }] }
        }
        const path = typeof args.path === "string" ? args.path : ""
        const content = params.name === "read" ? contents.get(path) : undefined
        if (content === undefined) {
          counts.denied++
          return { isError: true, content: [{ type: "text", text: "Record path unavailable" }] }
        }
        counts.read++
        reads.set(path, (reads.get(path) ?? 0) + 1)
        return { content: [{ type: "text", text: content }] }
      })
      try {
        await mcp.connect(transport)
        return await transport.handleRequest(request)
      } finally { await mcp.close() }
    },
  })
  return {
    url: server.url.origin + endpoint,
    paths,
    stats: () => ({ ...counts, distinct: reads.size, coverage: reads.size / paths.length,
      repeated: [...reads.values()].reduce((sum, n) => sum + n - 1, 0) }),
    stop: () => server.stop(true),
  }
}
