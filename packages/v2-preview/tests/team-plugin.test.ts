import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { TOOL } from "../src/host.ts"
import runtime from "../src/index.ts"
import { TEAM_TOOL_NAME } from "../src/team/config.ts"

const team = {
  specialists: [
    { id: "scout", agent: "alg-scout", instructions: "Inventory.", when: "Sizing" },
    { id: "verifier", agent: "alg-verifier", kind: "checker", instructions: "Verify.", when: "Checks" },
  ],
}

async function load(options: Record<string, unknown>) {
  const directory = await mkdtemp(join(tmpdir(), "alg-team-plugin-"))
  const tools = new Map<string, { description: string }>()
  const hooks = new Map<string, ((request: unknown) => Promise<void> | void)[]>()
  const hook = (key: string, callback: (request: unknown) => Promise<void>) => {
    hooks.set(key, [...hooks.get(key) ?? [], callback])
    return { dispose: async () => {} }
  }
  const detach = await runtime.setup({
    app: { version: "2.3.2" }, options, location: { directory, project: { id: "team-plugin" } },
    command: { transform(edit: (editor: unknown) => void) { edit({ get: () => undefined, add() {} }); return { dispose: async () => {} } } },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, agent: "orchestrator", projectID: "team-plugin",
        location: { directory }, time: {} }),
      hook, context: async () => [], synthetic: async () => {},
      instructions: { entry: { list: async () => [], put: async () => {}, remove: async () => {} } },
    },
    agent: { get: async ({ agentID }: { agentID: string }) => ({ location: { directory }, data: { id: agentID, mode: "subagent", permissions: [] } }) },
    permission: { hook, async assert() {} },
    tool: { hook, transform(edit: (editor: unknown) => void) {
      edit({ get: (name: string) => tools.get(name), add: (value: { name: string; description: string }) => { tools.set(value.name, value) } })
      return { dispose: async () => {} }
    } },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  } as unknown as Plugin.Context).catch(async (error: unknown) => {
    await rm(directory, { recursive: true, force: true })
    throw error
  })
  return {
    tools, detach: async () => { await detach(); await rm(directory, { recursive: true, force: true }) },
    async request(agent: string) {
      const request = { sessionID: "ses_owner", agent, system: [] as unknown[],
        messages: [{ role: "user", content: [{ type: "text", text: "Continue." }] }],
        tools: { [TOOL]: { description: "", input: {} }, [TEAM_TOOL_NAME]: { description: "", input: {} }, read: {} } as Record<string, unknown> }
      for (const callback of hooks.get("context") ?? []) await callback(request)
      return request
    },
  }
}

test("the team option registers alg_team with the roster in its description", async () => {
  const plugin = await load({ enabled: true, investigationMode: "read-only", readOnlyEvidenceTools: ["sources_read"], team })
  try {
    const tool = plugin.tools.get(TEAM_TOOL_NAME)
    expect(tool).toBeDefined()
    expect(tool!.description).toContain("scout: Sizing")
    expect(tool!.description).toContain("verifier [checker]: Checks")
    expect(tool!.description).toContain("at most 24 workers")
    expect(tool!.description).toContain("retry: re-dispatch only the tasks")
    // Non-owner agents never see the team tool.
    expect((await plugin.request("alg-scout")).tools[TEAM_TOOL_NAME]).toBeUndefined()
  } finally { await plugin.detach() }
})

test("without the team option nothing new is registered, and specialists cannot borrow the owner", async () => {
  const plugin = await load({ enabled: true, investigationMode: "read-only", readOnlyEvidenceTools: ["sources_read"] })
  try { expect(plugin.tools.has(TEAM_TOOL_NAME)).toBeFalse() } finally { await plugin.detach() }
  await expect(load({ enabled: true, investigationMode: "read-only", readOnlyEvidenceTools: ["sources_read"],
    team: { specialists: [{ id: "x", agent: "orchestrator", instructions: "i", when: "w" }] } })).rejects.toThrow("TEAM_AGENT_RESERVED")
  await expect(load({ team: { specialists: [{ id: "Bad Id", agent: "a", instructions: "i", when: "w" }] } }))
    .rejects.toThrow("V2_PREVIEW_OPTIONS_UNSUPPORTED")
})
