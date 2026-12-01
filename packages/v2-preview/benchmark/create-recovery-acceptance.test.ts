import { expect, test } from "bun:test"
import { createRecoveryScript } from "./create-recovery-acceptance.ts"
import { investigationSchema } from "./input-usage.ts"

const runtime = "a".repeat(64)
const bare = { action: "create" }
const contract = { action: "create", required: [], optional: [] }
const refused = { ok: false, error: "UNSUPPORTED_OR_INVALID_ACTION", runtimeSha256: runtime, contract }
const accepted = { ok: true, runtimeSha256: runtime, revision: 1, decision_revision: 0 }

function statusSchema(advertiseDetail: boolean) {
  return investigationSchema([{ function: { name: "alg_investigation", parameters: { type: "object",
    properties: { action: { enum: ["status"] }, source_path: { type: "string" },
      ...(advertiseDetail && { detail: { type: "boolean" } }) } } } }])!
}

function setup(arm: "previous" | "current") {
  const script = createRecoveryScript(arm, runtime)
  type Input = Parameters<typeof script.respond>[0]
  const messages: Input["messages"] = []
  function request(actions: string[], schema: Partial<NonNullable<Input["investigationSchema"]>> = {}) {
    return script.respond({ actions, messages, phase: "final", summary: false, tools: ["alg_investigation"],
      investigationSchema: { ...schema, actions, bytes: 100, offersDispatch: false, offersResult: false } })
  }
  const tool = (id: string, body: object) =>
    messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify(body) })
  return { ...script, request, tool }
}

test("current recovery takes the top-level offer and uses detailed status at the opened revision", () => {
  const script = setup("current")
  expect(script.request(["create"], { createShape: "action_only", createExample: true }))
    .toEqual({ tool: "alg_investigation", args: { ...bare, detail: true } })
  script.tool("first", { ...refused, retry_arguments: bare })
  expect(script.request(["create"])).toEqual({ tool: "alg_investigation", args: bare })
  script.tool("second", accepted)
  expect(script.request(["status"], statusSchema(true)))
    .toEqual({ tool: "alg_investigation", args: { action: "status", detail: true } })
  script.tool("third", { ...accepted, evidence: { sources: [], findings: [] } })
  expect(script.request(["status"])).toHaveProperty("text")
  expect(script.observation).toMatchObject({ retrySource: "refusal", statusUsable: true, failure: null,
    initial: { createShape: "action_only", createExample: true },
    postCreate: { statusSourcePath: true, statusDetail: true } })
  expect(script.receiptIds).toEqual(["first", "second", "third"])
  expect(script.sent()).toBe(3)
})

test("a post-create status schema without detail stops before dispatch", () => {
  const script = setup("current")
  script.request(["create", "status"], { statusDetail: true })
  script.tool("first", { ...refused, retry_arguments: bare })
  script.request(["create"])
  script.tool("second", accepted)
  expect(script.request(["status"], statusSchema(false))).toHaveProperty("text")
  expect(script.observation).toMatchObject({ failure: "POST_CREATE_DETAIL_NOT_ADVERTISED",
    postCreate: { statusSourcePath: true, statusDetail: false }, statusUsable: false })
  expect(script.sent()).toBe(2)
})

test("advertised detail still requires a detailed status receipt", () => {
  const script = setup("current")
  script.request(["create"])
  script.tool("first", { ...refused, retry_arguments: bare })
  script.request(["create"])
  script.tool("second", accepted)
  script.request(["status"], statusSchema(true))
  script.tool("third", accepted)
  expect(script.request(["status"])).toHaveProperty("text")
  expect(script.observation).toMatchObject({ failure: "DETAILED_STATUS_UNUSABLE", statusUsable: false })
  expect(script.sent()).toBe(3)
})

test("previous recovery labels its bare call as a manual control", () => {
  const script = setup("previous")
  script.request(["create"], { createShape: "shared_fields", createExample: false })
  script.tool("first", refused)
  expect(script.request(["create"])).toEqual({ tool: "alg_investigation", args: bare })
  expect(script.observation).toMatchObject({ retrySource: "manual_control", previousContract: true, topLevelBareOffer: false })
})

test.each([
  [{ ...refused, error: "OWNER_REQUIRED", retry_arguments: bare }, "INVALID_CREATE_NOT_REFUSED"],
  [{ ...refused, contract: { ...contract, retry_arguments: bare } }, "BARE_RETRY_NOT_OFFERED"],
  [{ ...refused, retry_arguments: { ...bare, detail: true } }, "BARE_RETRY_NOT_OFFERED"],
  [{ error: "host validation failure", retry_arguments: bare }, "UNVERIFIED_TOOL_RECEIPT_INVALID_CREATE"],
] as const)("current recovery stops on an unusable or unverified refusal", (receipt, failure) => {
  const script = setup("current")
  script.request(["create"])
  script.tool("first", receipt)
  expect(script.request(["create"])).toHaveProperty("text")
  expect(script.observation).toMatchObject({ failure, retrySource: null })
  expect(script.sent()).toBe(1)
})
