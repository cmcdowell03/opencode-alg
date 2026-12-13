import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import type { SessionHooks } from "@opencode/plugin/promise/session"
import observerPlugin, { nativeSummaryHash, startNativeObserver } from "./native-observer.ts"
import { accessOnlyCredential, nativeLimits, nativeModel, nativeProviderConfig, parseNativeAuthImport } from "./native-provider.ts"

const model = nativeModel("openai/gpt-6-luna")
const modelRef = model as SessionHooks["http.request"]["model"]

test("stages a fresh OpenAI access credential without carrying a refresh token or another provider", () => {
  const expires = 1_000_000
  const signedIn = {
    openai: { type: "oauth", access: "offline-test", refresh: "never-copy", accountId: "workspace_1", expires },
    other: { type: "api", key: "never-copy-either" },
  }
  expect(accessOnlyCredential(signedIn, 0)).toEqual({
    openai: { type: "oauth", access: "offline-test", refresh: "", accountId: "workspace_1", expires },
  })
  expect(() => accessOnlyCredential(signedIn, 100_000)).toThrow("too close to expiry")
  expect(() => nativeModel("other/gpt-6-luna")).toThrow("openai/")
  expect(nativeModel("openai/gpt-6-sol").id).toBe("gpt-6-sol")
  expect(nativeProviderConfig(16384, model.id).openai).toMatchObject({
    settings: { transport: "http", encoding: "none", compaction: { type: "summary" } },
    models: { [model.id]: { limit: { context: 16384, output: nativeLimits.outputTokens } } },
  })
  expect(nativeProviderConfig(16384, model.id).openai.settings).not.toHaveProperty("baseURL")
})

test("stdin OAuth import keeps only the active OpenAI row and required fields", () => {
  const row = { id: "cred_fixture", integrationID: "openai", active: true, label: "discard-label", extra: "discard",
    value: { type: "oauth", methodID: "chatgpt", access: "fixture-access", expires: 1_000_000,
      refresh: "discard-refresh", accountId: "discard-account",
      metadata: { clientID: "fixture-client", scopes: ["openid", "profile"], extra: "discard-metadata" } } }
  expect(parseNativeAuthImport(JSON.stringify([{ ...row, integrationID: "other" }, { ...row, active: false }, row]), 0))
    .toEqual({ id: row.id, integrationID: "openai", active: true, label: "OpenAI",
      value: { type: "oauth", methodID: "chatgpt", access: "fixture-access", expires: 1_000_000, refresh: "",
        metadata: { clientID: "fixture-client", scopes: ["openid", "profile"] } } })
  for (const input of ["malformed-json fixture-secret", JSON.stringify([row, row]),
    JSON.stringify([{ ...row, active: false }]), JSON.stringify([{ ...row, value: { ...row.value, methodID: "" } }]),
    JSON.stringify([{ ...row, value: { ...row.value, metadata: { clientID: "fixture-client" } } }])]) {
    expect(() => parseNativeAuthImport(input, 0)).toThrow(/^Expected one active OpenAI OAuth credential with import metadata$/)
  }
  expect(() => parseNativeAuthImport(JSON.stringify([row]), 100_000)).toThrow("too close to expiry")
})

async function fixture(profile?: "research-long-v1" | "learned-transfer-v1", deferSummaryHold = false,
  terminal?: () => Promise<void>) {
  const observer = startNativeObserver({
    profile, deferSummaryHold,
    async onReceipt(_row, stage) { if (stage === "terminal") await terminal?.() },
    id: model.id, classify: messages => ({
      phase: messages.some(message => String(message.content).includes("revise")) ? "revision" : null, role: "other",
    }), stale: "stale-evidence", correction: "corrected-evidence", skill: () => "skill payload",
  })
  const hooks: Partial<{ [Name in keyof SessionHooks]: (input: SessionHooks[Name]) => Promise<void> }> = {}
  const cleanup = await observerPlugin.setup({
    app: { version: "2.3.2" }, options: observer.setupOptions,
    session: { async hook(name: keyof SessionHooks, run: unknown) {
      Object.assign(hooks, { [name]: run })
      return { async dispose() {} }
    } },
  } as unknown as Plugin.Context)
  observer.bindRoot("root")
  observer.bindChecker("checker")
  const request = (kind: "primary" | "compaction", text: string, sessionID = "root",
    url = "https://chatgpt.com/backend-api/codex/responses") => {
    const input = {
      sessionID, model: modelRef, kind,
      request: new Request(url, {
        method: "POST", headers: { authorization: "Bearer test-only" },
        body: JSON.stringify({ model: model.id, stream: true, input: [{ role: "user", content: [{ type: "input_text", text }] }] }),
      }),
    } as SessionHooks["http.request"]
    return { input, admission: hooks["http.request"]!(input) }
  }
  const response = async (input: SessionHooks["http.request"], text: string, output = 23, mime = "text/event-stream") => {
    const event = { type: "response.completed", response: {
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
      usage: { input_tokens: 42, output_tokens: output, total_tokens: 42 + output },
    } }
    const frame = "data: " + JSON.stringify(event) + "\r\n\r\n"
    const wire = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(frame.slice(0, 37)))
      controller.enqueue(new TextEncoder().encode(frame.slice(37)))
      controller.close()
    } })
    const result = { ...input, response: new Response(wire, { headers: { "content-type": mime } }) }
    await hooks["http.response"]!(result)
    return result.response.text()
  }
  return { observer, hooks, request, response, async stop() { await cleanup?.(); observer.stop() } }
}

test("a streamed owner tool call cannot start calculation before terminal usage is durable", async () => {
  for (const reject of [false, true]) {
    let resolve!: () => void
    const promise = new Promise<void>(release => { resolve = release })
    let finishing = false, exposed = false
    const f = await fixture("learned-transfer-v1", false, async () => {
      finishing = true
      await promise
      if (reject) throw new Error("unavailable")
    })
    try {
      const owner = f.request("primary", "final decision")
      await owner.admission
      const call = 'data: {"type":"response.function_call_arguments.done","arguments":"{}"}\n\n'
      const end = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":16,"output_tokens":8,"total_tokens":24}}}\n\n'
      const parts = new TransformStream<Uint8Array, Uint8Array>()
      const writer = parts.writable.getWriter()
      const wire = {...owner.input, response: new Response(parts.readable, {headers: {"content-type":"text/event-stream"}})}
      const body = f.hooks["http.response"]!(wire).then(async () => {
        const reader = wire.response.body!.getReader()
        const first = await reader.read()
        exposed = !!first.value
        let text = new TextDecoder().decode(first.value)
        for (;;) {
          const next = await reader.read()
          if (next.done) return text
          text += new TextDecoder().decode(next.value)
        }
      })
      await writer.write(new TextEncoder().encode(call))
      await writer.write(new TextEncoder().encode(end))
      await admissionReady(() => finishing)
      const premature = exposed
      resolve()
      if (reject) {
        await expect(body).rejects.toThrow()
        expect(f.observer.failure()).toBe("NATIVE_TERMINAL_RECEIPT_FAILED")
        expect(exposed).toBeFalse()
      } else {
        expect(await body).toBe(call + end)
        expect(f.observer.usage()).toBe(24)
      }
      expect(premature).toBeFalse()
      expect(f.observer.requests).toHaveLength(1)
    } finally { resolve(); await f.stop() }
  }
})

test("the alternate native Responses route requires an exact match", async () => {
  const f = await fixture()
  try {
    const url = "https://api.openai.com/v1/responses"
    const allowed = f.request("primary", "first", "root", url)
    await allowed.admission
    await f.response(allowed.input, "result")
    expect(f.observer.requests[0]?.status).toBe(200)
    await expect(f.request("primary", "second", "root", url + "?unexpected=yes").admission).rejects.toThrow()
    expect(f.observer.failure()).toBe("NATIVE_OAUTH_RESPONSES_REQUIRED")
    expect(f.observer.requests).toHaveLength(1)
  } finally { await f.stop() }
})

test("long research counts the bound checker's own summary without using it as the root race", async () => {
  const f = await fixture("research-long-v1")
  try {
    const child = f.request("compaction", "stale-evidence", "checker")
    await child.admission
    await f.response(child.input, "checker summary")
    expect(f.observer.held()).toBeUndefined()
    expect(f.observer.requests[0]).toMatchObject({ kind: "summary", role: "checker", status: 200 })
    expect(f.observer.usage()).toBe(65)
    await expect(f.request("compaction", "stale-evidence", "unknown").admission).rejects.toThrow()
    expect(f.observer.failure()).toBe("NATIVE_UNBOUND_SESSION")
  } finally { await f.stop() }
})

test("early root compaction cannot block the checkpoint before the pressure test starts", async () => {
  const f = await fixture("research-long-v1", true)
  try {
    const early = f.request("compaction", "stale-evidence")
    await early.admission
    await f.response(early.input, "pre-checkpoint summary")
    expect(f.observer.held()).toBeUndefined()
    f.observer.armSummaryHold()
    const pressure = f.request("compaction", "stale-evidence")
    await admissionReady(() => f.observer.held())
    expect(f.observer.held()?.id).toBe(2)
    f.observer.releaseSummary()
    await pressure.admission
    await f.response(pressure.input, "pressure summary")
  } finally { await f.stop() }
})

test("holds an old root summary, records real terminal receipts, and recognizes the archived text on first revision", async () => {
  const f = await fixture()
  try {
    expect(f.observer.ready(process.pid)).toBe(true)
    expect(f.observer.ready(process.pid + 1)).toBe(false)
    const old = f.request("compaction", "stale-evidence")
    await admissionReady(() => f.observer.held())
    expect(f.observer.held()?.dispatchAtMs).toBeNull()
    const progress = f.request("primary", "current response with skill payload")
    await progress.admission
    expect(f.observer.usage()).toBeNull()
    await f.response(progress.input, "sent while held")
    expect(f.observer.requests[1]).toMatchObject({ role: "root", status: 200, skill: true })
    expect(f.observer.held()?.finishedAtMs).toBeNull()
    f.observer.releaseSummary()
    await old.admission
    await f.response(old.input, "Archived stale-evidence")
    expect(f.observer.held()).toMatchObject({ role: "root", kind: "summary", stale: true, correction: false,
      summaryResponseSha256: nativeSummaryHash("Archived stale-evidence"), usage: { input: 42, output: 23, total: 65 } })
    const revision = f.request("primary", "revise: Archived  stale-evidence; corrected-evidence")
    await revision.admission
    expect(f.observer.requests[2]).toMatchObject({ phase: "revision", oldSummary: true, correction: true })
    await f.response(revision.input, "corrected")
    expect(f.observer.usage()).toBe(195)
  } finally { await f.stop() }
})

test("grades native responses by framing and terminal usage and records only a bounded media label", async () => {
  const f = await fixture()
  try {
    const valid = f.request("primary", "first")
    await valid.admission
    await f.response(valid.input, "result", 8, "application/octet-stream")
    expect(f.observer.requests[0]).toMatchObject({ httpStatus: 200, media: "binary", status: 200, usage: { output: 8 } })
    const invalid = f.request("primary", "second")
    await invalid.admission
    const wire = { ...invalid.input, response: new Response("<html></html>", { headers: { "content-type": "text/html" } }) }
    await f.hooks["http.response"]!(wire)
    await expect(wire.response.text()).rejects.toThrow()
    expect(f.observer.requests[1]).toMatchObject({ httpStatus: 200, media: "html", status: 502, usage: null })
    expect(f.observer.failure()).toBe("NATIVE_RESPONSES_STREAM_REQUIRED")
  } finally { await f.stop() }
})

test("fatally blocks auxiliary work and keeps measured over-limit usage visible", async () => {
  const over = await fixture()
  try {
    const step = over.request("primary", "ordinary")
    await step.admission
    await expect(over.response(step.input, "overspent", nativeLimits.outputTokens + 1)).rejects.toThrow()
    expect(over.observer.failure()).toBe("NATIVE_PROVIDER_OUTPUT_LIMIT_VIOLATED")
    expect(over.observer.requests[0]?.usage?.output).toBe(nativeLimits.outputTokens + 1)
    const next = over.request("primary", "retry")
    await expect(next.admission).rejects.toThrow()
    expect(over.observer.requests).toHaveLength(1)
  } finally { await over.stop() }

  const aux = await fixture()
  try {
    const unbound = aux.request("primary", "unbound", "unexpected-child")
    await expect(unbound.admission).rejects.toThrow()
    expect(aux.observer.failure()).toBe("NATIVE_UNBOUND_SESSION")
    expect(aux.observer.requests).toHaveLength(0)
  } finally { await aux.stop() }
})

test("reserves outstanding output against completed usage before dispatch", async () => {
  const f = await fixture()
  try {
    for (let i = 0; i < 10; i++) {
      const step = f.request("primary", "ordinary")
      await step.admission
      await f.response(step.input, "answer", 1000)
    }
    const inFlight = f.request("primary", "ordinary")
    await inFlight.admission
    const blocked = f.request("primary", "would exceed the reservation", "checker")
    await expect(blocked.admission).rejects.toThrow()
    expect(f.observer.failure()).toBe("NATIVE_OUTPUT_RESERVATION_EXCEEDED")
    expect(f.observer.requests).toHaveLength(11)
    expect(f.observer.usage()).toBeNull()
  } finally { await f.stop() }
})

async function admissionReady(read: () => unknown) {
  const end = performance.now() + 3000
  while (!read() && performance.now() < end) await Bun.sleep(10)
  expect(read()).toBeDefined()
}
