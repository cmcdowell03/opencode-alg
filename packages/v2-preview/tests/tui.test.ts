import { expect, test } from "bun:test"
import { activityLine } from "../src/activity.ts"

const owner = "ses_owner"
const worker = (n: number) => "ses_algv2_team_" + n.toString(16).padStart(32, "0")
const tool = (algProgress: unknown, name = "alg_team", status = "running") => ({
  type: "tool", name, state: { status, metadata: { algProgress, title: "private title" } },
})
const assistant = (...parts: ReturnType<typeof tool>[]) => ({ type: "assistant", content: parts })

function host() {
  const messages = new Map<string, { type: string; content?: ReturnType<typeof tool>[] }[]>()
  const parents = new Map<string, string>()
  const running = new Set<string>()
  const session = {
    message: { list: (id: string) => messages.get(id) ?? [] },
    family: () => [owner, ...parents.keys()],
    get: (id: string) => ({ parentID: parents.get(id) }),
    status: (id: string) => running.has(id) ? "running" as const : "idle" as const,
  }
  const show = (id = owner) => activityLine(session, id)
  return { messages, parents, running, show }
}

test("uses the newest running ALG tool's progress in the current session", () => {
  const { messages, running, show } = host()
  running.add(owner)
  running.add("other")
  messages.set(owner, [
    assistant(tool("earlier team progress")),
    assistant(tool("older investigation progress", "alg_investigation"), tool("Research: 2 of 4", "alg_research"),
      tool("private non-ALG metadata", "shell"), tool("settled progress", "alg_team", "completed")),
  ])
  messages.set("other", [assistant(tool("Independent progress"))])
  expect(show()).toBe("Research: 2 of 4")
  expect(show("other")).toBe("Independent progress")
})

test("uses native workers after tool return and clears when the last worker stops", () => {
  const { messages, parents, running, show } = host()
  parents.set(worker(1), owner)
  parents.set(worker(2), owner)
  running.add(owner)
  running.add(worker(1))
  running.add(worker(2))
  messages.set(owner, [assistant(tool("Team: preparing workers"))])
  expect(show()).toBe("Team: preparing workers")

  messages.set(owner, [assistant(tool("old tool progress", "alg_team", "completed"))])
  running.delete(owner)
  expect(show()).toBe("ALG · 2 workers active")
  running.delete(worker(1))
  expect(show()).toBe("ALG · 1 worker active")
  running.delete(worker(2))
  expect(show()).toBeUndefined()
})

test("counts only active direct ALG children with recognized IDs", () => {
  const { parents, running, show } = host()
  const suffix = "a".repeat(32)
  for (const id of ["ses_algv2_" + suffix, "ses_algv2_research_" + suffix, "ses_algrv_12_" + suffix]) {
    parents.set(id, owner)
    running.add(id)
  }
  parents.set(worker(1), owner)
  for (const [id, parent] of [[worker(2), worker(1)], [worker(3), "other"], ["ses_regular", owner],
    ["ses_algv2_unknown_" + suffix, owner], ["ses_algv2_team_wrong", owner]] as const) {
    parents.set(id, parent)
    running.add(id)
  }
  expect(show()).toBe("ALG · 3 workers active")
  expect(show(worker(1))).toBe("ALG · 1 worker active")
})

test("suppresses stale, missing, and unsafe metadata without displaying other fields", () => {
  const { messages, parents, running, show } = host()
  running.add(owner)
  messages.set(owner, [assistant(tool("old progress")), { type: "idle" }, { type: "user" }])
  expect(show()).toBeUndefined()
  messages.set(owner, [assistant(tool("running before disconnect"))])
  running.delete(owner)
  expect(show()).toBeUndefined()
  running.add(owner)
  parents.set(worker(1), owner)
  running.add(worker(1))
  for (const value of [undefined, { text: "private" }, " ", "x".repeat(149), "two\nlines", "\x1b[2J", "a\u202Eb"]) {
    messages.set(owner, [assistant(tool("earlier progress"), tool(value))])
    expect(show()).toBe("earlier progress")
    messages.set(owner, [assistant(tool(value))])
    expect(show()).toBe("ALG · 1 worker active")
  }
  messages.set(owner, [assistant(tool("x".repeat(148)))])
  expect(show()).toBe("x".repeat(148))
})

test("a long-lived session still shows its newest child after hundreds of idle siblings", () => {
  const { parents, running, show } = host()
  for (let i = 0; i < 550; i++) parents.set(worker(i), owner)
  running.add(worker(549))
  expect(show()).toBe("ALG · 1 worker active")
})

test("bounds output for wide teams", () => {
  const { parents, running, show } = host()
  for (let i = 0; i < 25; i++) {
    parents.set(worker(i), owner)
    running.add(worker(i))
  }
  expect(show()).toBe("ALG · 16+ workers active")
})
