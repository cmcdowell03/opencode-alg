import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import plugin from "./scoped-stub.ts"

test("the benchmark fixture removes only the exact skill tool from session offers", async () => {
  const hooks = new Map<string, (request: Pick<SessionContext, "tools">) => void>()
  const cleanup = await plugin.setup({
    session: { async hook(name: string, run: (request: Pick<SessionContext, "tools">) => void) {
      hooks.set(name, run)
      return { async dispose() { hooks.delete(name) } }
    } },
  } as unknown as Plugin.Context)
  expect([...hooks.keys()]).toEqual(["context", "compaction"])

  const definition = { description: "Fixture tool", input: { type: "object" } } as const
  const other = { sources_read: definition, investigation: definition, sources_skill: definition }
  const original: SessionContext["tools"] = { ...other, skill: definition }
  for (const filter of hooks.values()) {
    const request = { tools: original, system: ["fixture instructions"], messages: ["fixture message"] }
    filter(request)
    expect(request).toEqual({ tools: other, system: ["fixture instructions"], messages: ["fixture message"] })
    expect(request.tools.sources_read).toBe(definition)
    expect(original.skill).toBe(definition)
    const filtered = request.tools
    filter(request)
    expect(request.tools).toBe(filtered)
  }
  await cleanup()
  expect(hooks.size).toBe(0)
})
