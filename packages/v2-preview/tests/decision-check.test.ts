import { expect, spyOn, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { decisionChecker, decisionHeader } from "../src/decision-check.ts"

const evidence = "Revision B requires independent confirmation."
const supported = { outcome: "supports", issue: "none", source: 2, quote: "requires independent confirmation" } as const
const valid = JSON.stringify(supported)
const input = {
  sessionID: "owner",
  agent: "orchestrator",
  question: "Under revision B, does this require confirmation? Answer yes or no.",
  proposal: "Yes.",
  sources: [
    { reference: "prior", content: "Revision A allowed self-attestation." },
    { reference: "current", content: evidence },
  ],
  recheck: async () => {},
}

type Request = {
  sessionID: string
  agent: string
  options: { maxTokens?: number }
  tools: Record<string, unknown>
  system: { type: string; text: string }[]
  messages: { role: string; content: { type: string; text: string }[] }[]
}

async function fixture(run?: (request: Request, hook: (request: Request) => void, signal: AbortSignal) => Promise<string>) {
  let hook!: (request: Request) => void
  let disposals = 0
  const requests: Request[] = []
  const generate = async ({ sessionID, prompt }: { sessionID: string; prompt: string }, { signal }: { signal: AbortSignal }) => {
    const request = {
      sessionID, agent: input.agent, options: {},
      tools: { private: true },
      system: [{ type: "text", text: "private system instructions" }],
      messages: [
        { role: "assistant", content: [{ type: "text", text: "private prior turn" }] },
        { role: "user", content: [{ type: "text", text: prompt }] },
      ],
    }
    requests.push(request)
    if (run) return { text: await run(request, hook, signal) }
    hook(request)
    return { text: valid }
  }
  const ctx = { session: {
    hook: async (name: string, callback: typeof hook) => {
      expect(name).toBe("generate")
      hook = callback
      return { dispose: () => { disposals++ } }
    },
    generate,
  } } as unknown as Plugin.Context
  return { checker: await decisionChecker(ctx), requests, disposals: () => disposals }
}

test("reviews the exact response in a fresh tool-free packet between authorization checks", async () => {
  const { checker, requests, disposals } = await fixture((request, hook) => {
    const unrelated = structuredClone(request)
    unrelated.messages.at(-1)!.content[0]!.text = "different request"
    const before = structuredClone(unrelated)
    hook(unrelated)
    expect(unrelated).toEqual(before)
    hook(request)
    return Promise.resolve(valid)
  })
  const checks: number[] = []
  const proposal = "\nYes.\n"
  const result = await checker.check({ ...input, proposal, recheck: async () => { checks.push(requests.length) } })
  expect(result).toEqual(supported)
  expect(checks).toEqual([0, 1])
  expect(requests).toHaveLength(1)
  const request = requests[0]!
  expect(request.tools).toEqual({})
  expect(request.system).toHaveLength(1)
  expect(request.system[0]?.text.split("\n")[0]).toBe("ALG independent decision check v1")
  expect(decisionHeader).toBe("ALG independent decision check v1")
  expect(request.options.maxTokens).toBeGreaterThan(0)
  expect(request.messages).toEqual([{ role: "user", content: [{ type: "text", text: JSON.stringify({
    question: input.question, proposal, sources: input.sources,
  }) }] }])
  await Promise.all([checker.dispose(), checker.dispose()])
  expect(disposals()).toBe(1)
  await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_STALE")
})

test("accepts grounded challenge and gap results, and rejects malformed or inconsistent results", async () => {
  let reply = valid
  const { checker } = await fixture(async (request, hook) => { hook(request); return reply })
  for (const result of [
    { ...supported, outcome: "challenges", issue: "method" },
    { ...supported, outcome: "challenges", issue: "scope" },
    { ...supported, outcome: "missing", issue: "missing" },
  ] as const) {
    reply = JSON.stringify(result)
    expect(await checker.check(input)).toEqual(result)
  }
  for (const invalid of [
    "Review: " + valid, valid + "\nextra", "[ " + valid + " ]",
    valid.replace('"source":2', '"source":1,"\\u0073ource":2'),
    JSON.stringify({ ...supported, extra: true }),
    JSON.stringify({ ...supported, source: 1 }),
    JSON.stringify({ ...supported, source: 0 }),
    JSON.stringify({ ...supported, source: 2.5 }),
    JSON.stringify({ ...supported, quote: "Requires independent confirmation" }),
    JSON.stringify({ ...supported, quote: "confirm" }),
    JSON.stringify({ ...supported, issue: "contradiction" }),
    JSON.stringify({ ...supported, issue: "scope" }),
    JSON.stringify({ ...supported, outcome: "missing", issue: "unsupported" }),
    JSON.stringify({ ...supported, outcome: "challenges" }),
    " ".repeat(4097) + valid,
  ]) {
    reply = invalid
    await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_INVALID")
  }
  await checker.dispose()
})

test("requires exact session, agent and marker binding with one hook use", async () => {
  for (const mode of ["session", "agent", "marker", "extra-part", "duplicate", "skipped"] as const) {
    const { checker, requests } = await fixture(async (request, hook) => {
      const replay = structuredClone(request)
      if (mode === "session") request.sessionID = "other"
      if (mode === "agent") request.agent = "other"
      if (mode === "marker") request.messages.at(-1)!.content[0]!.text += "wrong"
      if (mode === "extra-part") request.messages.at(-1)!.content.push({ type: "text", text: "extra" })
      if (mode !== "skipped") hook(request)
      if (mode === "duplicate") hook(replay)
      return valid
    })
    await expect(checker.check(input)).rejects.toThrow(
      mode === "session" || mode === "marker" ? "DECISION_CHECK_UNAVAILABLE" : "DECISION_CHECK_UNBOUND",
    )
    expect(requests).toHaveLength(1)
    await checker.dispose()
  }
})

test("bounds input, obscures provider failures, and rejects stale checks before and after dispatch", async () => {
  let failProvider = false
  const { checker, requests } = await fixture(async (request, hook) => {
    hook(request)
    if (failProvider) throw new Error("private provider detail")
    return valid
  })
  const revoke = async () => { throw new Error("private permission detail") }
  for (const invalid of [{ ...input, sources: [] }, { ...input, proposal: " " }, { ...input, question: "é".repeat(7000) }]) {
    await expect(checker.check(invalid)).rejects.toThrow("DECISION_CHECK_INVALID")
  }
  await expect(checker.check({ ...input, recheck: revoke })).rejects.toThrow("DECISION_CHECK_STALE")
  expect(requests).toHaveLength(0)

  await expect(checker.check({
    ...input, recheck: async () => { if (requests.length) await revoke() },
  })).rejects.toThrow("DECISION_CHECK_STALE")
  expect(requests).toHaveLength(1)
  failProvider = true
  await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_UNAVAILABLE")
  expect(requests).toHaveLength(2)
  await checker.dispose()
})

test("reserves a session while authorization is pending and invalidates it on disposal", async () => {
  const { checker, requests } = await fixture()
  let resume!: () => void
  const blocked = new Promise<void>(resolve => { resume = resolve })
  const checking = checker.check({ ...input, recheck: () => blocked })
  await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_CONCURRENT")
  const disposed = checker.dispose()
  await expect(checking).rejects.toThrow("DECISION_CHECK_STALE")
  await disposed
  resume()
  await Promise.resolve()
  expect(requests).toHaveLength(0)
})

test("times out a stalled generation, aborts transport and rejects a late hook", async () => {
  let lateHook!: () => void
  let signal!: AbortSignal
  const { checker, requests } = await fixture((request, hook, requestSignal) => {
    lateHook = () => hook(request)
    signal = requestSignal
    return new Promise(() => {})
  })
  const setTimer = globalThis.setTimeout
  const fastTimer = ((callback: () => void, delay?: number) =>
    setTimer(callback, delay === 60_000 ? 0 : delay)) as typeof setTimeout
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(fastTimer)
  try {
    await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_TIMEOUT")
    expect(requests).toHaveLength(1)
    expect(signal.aborted).toBe(true)
    expect(lateHook).toThrow("DECISION_CHECK_UNBOUND")
  } finally {
    timers.mockRestore()
    await checker.dispose()
  }
})
