import { expect, spyOn, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { decisionChecker, decisionHeader } from "../src/decision-check.ts"
import { decisionScope } from "../src/decision-scope.ts"

const evidence = "Revision B requires independent confirmation."
const sourceQuote = {source: 2, quote: "requires independent confirmation"}
const supported = { outcome: "supports" as const, issue: "none" as const, ...sourceQuote,
  scope: [1] }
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
  expect(request.options.maxTokens).toBe(1536)
  expect(request.messages).toEqual([{ role: "user", content: [{ type: "text", text: JSON.stringify({
    question: {1: "Under revision B, does this require confirmation?", 2: " Answer yes or no."},
    scopeFields: ["$"], proposal, sources: input.sources,
  }) }] }])
  await Promise.all([checker.dispose(), checker.dispose()])
  expect(disposals()).toBe(1)
  await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_STALE")
})

test("accepts grounded challenge and gap results, and rejects malformed or inconsistent results", async () => {
  let reply = valid
  const { checker } = await fixture(async (request, hook) => { hook(request); return reply })
  for (const result of [
    { ...sourceQuote, outcome: "challenges", issue: "method" },
    { outcome: "challenges", issue: "scope", source: 0, quote: "does this require confirmation?" },
    { ...sourceQuote, outcome: "missing", issue: "missing" },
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
    JSON.stringify({ ...sourceQuote, outcome: "challenges", issue: "scope" }),
    JSON.stringify({ ...supported, scope: undefined }),
    JSON.stringify({ ...supported, scope: [["$", "requested", sourceQuote.quote]] }),
    JSON.stringify({ ...supported, outcome: "missing", issue: "unsupported" }),
    JSON.stringify({ ...supported, outcome: "challenges" }),
    " ".repeat(4097) + valid,
  ]) {
    reply = invalid
    await expect(checker.check(input)).rejects.toThrow("DECISION_CHECK_INVALID")
  }
  await checker.dispose()
})

test("clause addresses reproduce the native request exactly and never absorb quoted field names", () => {
  const question = "Was 2.5 sufficient?\r\n\r\n  Was it actually used?\nUse omitted for other fields.  "
  const header = 'ALG-Scope {"pass":"Was 2.5 sufficient?","use":"Was it actually used?"}\r\n'
  const scoped = decisionScope(header + question, '{"pass":true,"use":false}')
  expect(scoped.header).toBe(header)
  expect(Object.values(scoped.clauses).join("")).toBe(question)
  expect(scoped.covers([1, 2])).toBeTrue()
  expect(scoped.covers([2, 1])).toBeFalse()
  expect(scoped.covers([1, 1])).toBeFalse()
  const free = decisionScope(question, '{"pass":true,"cost":"omitted"}')
  expect(free.covers([1, {excluded: 3}])).toBeTrue()
  expect(free.covers([1, {excluded: 2}])).toBeFalse()
  expect(free.covers([1, 4])).toBeFalse()
  expect(free.fault([1, 4])).toBe("reference")
  expect(free.fault([1])).toBe("count")
  expect(free.fault([1, {excluded: 2}])).toBe("placeholder")
  expect(scoped.fault([2, 1])).toBe("contract")
})

test("an impossible cross-clause anchor spends no generation, and scope refusals have fixed reasons", async () => {
  let reply: object = supported
  const {checker, requests} = await fixture(async (request, hook) => { hook(request); return JSON.stringify(reply) })
  const question = 'ALG-Scope {"value":"Question? Answer"}\nQuestion? Answer here.'
  await expect(checker.check({...input, question, proposal: '{"value":true}'})).rejects.toThrow("DECISION_CHECK_INVALID")
  expect(requests).toHaveLength(0)
  reply = {...supported, outcome: "challenges", issue: "format"}
  await expect(checker.check(input)).rejects.toMatchObject({reason: "scope", detail: "unexpected"})
  reply = {...supported, scope: undefined}
  await expect(checker.check(input)).rejects.toMatchObject({reason: "scope", detail: "missing"})
  reply = {...supported, scope: [23]}
  await expect(checker.check(input)).rejects.toMatchObject({reason: "scope", detail: "reference"})
  reply = supported
  await checker.check({...input, retry: {issue: "scope", detail: "unexpected"}})
  expect(requests.at(-1)!.system[0]!.text).toContain("Omit the scope property")
  expect(requests.at(-1)!.messages).toEqual(requests[0]!.messages)
  await expect(checker.check({...input, retry: {issue: "scope", detail: "injected"} as never})).rejects.toThrow("DECISION_CHECK_INVALID")
  expect(requests).toHaveLength(4)
  await checker.dispose()
})

test("question anchors govern coverage, records govern truth, invalid answers never inherit support", async () => {
  const ask = "Was the job authorized?"
  const omit = "Use omitted for anything else."
  const declared = (extra: unknown) => "ALG-Scope " + JSON.stringify({eligible: ask, ran: extra}) + "\n" + ask + " " + omit
  const question = declared({excluded: "omitted"})
  const scope = [1, {excluded: 2}]
  const response = { ...supported, scope }
  const proposal = '{"eligible":true,"ran":"omitted"}'
  let reply = JSON.stringify(response)
  const {checker, requests} = await fixture(async (request, hook) => { hook(request); return reply })
  const check = (text = proposal, prompt = question) => checker.check({...input, question: prompt, proposal: text})
  expect((await check()).scope).toEqual(scope)
  expect((await check(proposal, ask + " " + omit)).scope).toEqual(scope)
  for (const bad of [
    '{"eligible":true,"ran":"refuted"}',
    '{"eligible":true}',
    '{"eligible":true,"ran":"omitted","extra":{"departure":true}}',
    '{"eligible":true,"ran":"omitted","extra":[false]}',
    'Yes and it ran.',
  ]) await expect(check(bad)).rejects.toMatchObject({reason: "scope"})
  await expect(check(proposal, declared(null))).rejects.toMatchObject({reason: "scope"})
  for (const bad of [
    [1], [1, 1], [1, 2], [3, {excluded: 2}], [2, {excluded: 2}], [{excluded: 2}, 1],
  ]) {
    reply = JSON.stringify({ ...supported, scope: bad })
    await expect(check()).rejects.toMatchObject({reason: "scope"})
  }
  reply = JSON.stringify({outcome: "challenges", issue: "scope", source: 0, quote: ask})
  expect((await check('{"eligible":true,"ran":"refuted"}')).outcome).toBe("challenges")
  reply = JSON.stringify({...response, quote: ask})
  await expect(check()).rejects.toMatchObject({reason: "quote"})
  const attempts = requests.length
  for (const invalid of ['{"eligible":true,"eligible":false}', JSON.stringify(Array.from({length: 13}, (_, i) => i)
    .reduce((v, i) => ({...v, [i]: true}), {}))]) await expect(check(invalid)).rejects.toThrow("DECISION_CHECK_INVALID")
  expect(requests).toHaveLength(attempts)
  await checker.dispose()
})

test("blind arithmetic is sealed before disclosure and checks every original decimal at its JSON path", async () => {
  const question = "What was the net mass? Return grams in net[0]."
  const sources = [{reference: "lab.md", content: "Gross 2.3 grams. Tare 2 grams."}]
  const plan = {status: "calculated", steps: [
    {op: "read", source: 1, quote: "Gross 2.3 grams", literal: "2.3"},
    {op: "read", source: 1, quote: "Tare 2 grams", literal: "2"},
    {op: "subtract", inputs: [0, 1]},
  ], results: [{path: ["net", 0], unit: "g", step: 2}]}
  const committed: string[] = []
  let stageOne = JSON.stringify(plan)
  let challenge = false
  let reviews = 0
  const {checker, requests} = await fixture(async (request, hook) => {
    hook(request)
    const packet = JSON.parse(request.messages[0]!.content[0]!.text)
    if (!("proposal" in packet)) {
      expect(request.messages.length).toBe(1)
      expect(request.tools).toEqual({})
      expect(packet).toEqual({question, sources})
      expect(request.system[0]!.text).toStartWith("ALG independent calculation v1")
      return stageOne
    }
    expect(packet.calculationSha256).toBe(committed[reviews++])
    expect(packet.calculation.status).toBe(JSON.parse(stageOne).status)
    if (packet.calculation.status === "calculated") expect(packet.calculation.results[0].value).toBe("0.3")
    return JSON.stringify({source: 1, quote: sources[0]!.content, ...(challenge ?
      {outcome: "challenges", issue: "method"} : {outcome: "supports", issue: "none", scope: packet.scopeFields.map(() => 1)})})
  })
  const check = (proposal: string) => checker.check({...input, question, sources, proposal, attempt: "c".repeat(64),
    commitCalculation: async digest => { committed.push(digest) }})
  expect((await check('{"net":[3e-1]}')).calculation?.comparison).toBe("match")
  expect((await check('{"net":[0.3],"unit":"g"}')).calculation?.comparison).toBe("match")
  await expect(check('{"net":[0.3],"unit":"lb"}')).rejects.toThrow("DECISION_CALCULATION_CONFLICT")
  await expect(check('{"net":[0.3],"citation":{"reference":"lab.md#L1","quote":"Mass 2.3"}}'))
    .rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  expect((await check(JSON.stringify({net:[0.3], citation:{reference:"lab.md#L1", quote:sources[0]!.content}})))
    .calculation?.comparison).toBe("match")
  await expect(check('{"net":[0.3,"USD 900"]}')).rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  for (const value of ["0.30000000000000001", "0.03", "3"])
    await expect(check('{"net":[' + value + ']}')).rejects.toThrow("DECISION_CALCULATION_CONFLICT")
  for (const wrong of ['{"net":[0.3,1]}','{"net":{"0":0.3}}','{"net":["0.3"]}','{"net":[]}',"0.3 grams"])
    await expect(check(wrong)).rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  challenge = true
  expect(await check('{"net":[2]}')).toMatchObject({outcome: "challenges", calculation: {comparison: "conflict"}})
  expect(new Set(committed).size).toBe(1)
  challenge = false
  stageOne = '{"status":"unresolved"}'
  await expect(check('{"net":[0.3]}')).rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  stageOne = '{"status":"none"}'
  await expect(check('{"net":[0.3]}')).rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  await expect(check('{"net":"USD 900"}')).rejects.toThrow("DECISION_CALCULATION_UNRESOLVED")
  expect(requests.length).toBe(reviews * 2)
  expect(committed).toHaveLength(reviews)
  await checker.dispose()
})

test("blank and oversized solver output never reach the draft reviewer", async () => {
  for (const text of ["  ", "é".repeat(2049)]) {
    const {checker, requests} = await fixture(async (request, hook) => { hook(request); return text })
    await expect(checker.check({...input, commitCalculation: async () => {}}))
      .rejects.toMatchObject({issue: "output", message: "DECISION_CALCULATION_INVALID"})
    expect(requests).toHaveLength(1)
    await checker.dispose()
  }
})

test("an invalid plan, failed seal or withdrawn evidence never reaches proposal review", async () => {
  for (const fault of ["plan", "commit", "freshness"] as const) {
    const {checker, requests} = await fixture(async (request, hook) => {
      hook(request)
      return fault === "plan" ? "private provider output" : '{"status":"none"}'
    })
    let committed = false
    await expect(checker.check({...input,
      recheck: async () => { if (committed) throw new Error("stale") },
      commitCalculation: async () => {
        if (fault === "commit") throw new Error("DECISION_CALCULATION_UNBOUND")
        committed = true
      },
    })).rejects.toThrow(fault === "plan" ? "DECISION_CALCULATION_INVALID" :
      fault === "commit" ? "DECISION_CALCULATION_UNBOUND" : "DECISION_CHECK_STALE")
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0]!.messages)).not.toContain(input.proposal)
    await checker.dispose()
  }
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
