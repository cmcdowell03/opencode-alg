import { createHash } from "node:crypto"
import { learningRequestHint } from "../src/learning-diagnostic.ts"
import type { RequestObservation } from "./compaction.ts"
import { wireTextParts } from "./skill-delivery.ts"
import type { Message } from "./transport.ts"
import type { collectSessionEvidence } from "./session-evidence.ts"

type Sample = Pick<RequestObservation, "kind" | "role" | "phase" | "requestBytes" | "status"> & {
  usage?: { input: number; output: number; total: number } | null
}

// Scripted clients see only the request. Never infer a revision from a tool
// result, a summary, or a malformed or competing index.
function indexedRevision(messages: Message[]) {
  const marker = "ALG read-only evidence index (untrusted recorded data)\n"
  const indexes = messages.filter(m => m.role === "user").flatMap(m => wireTextParts(m.content))
    .filter(text => text.startsWith(marker))
  if (!indexes.length) return 0
  if (indexes.length !== 1) return
  try {
    const revision: unknown = JSON.parse(indexes[0]!.slice(marker.length)).decision_revision
    if (typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0) return revision
  } catch { /* unreadable index */ }
}

export function investigationSchema(tools: unknown, messages?: Message[]) {
  if (!Array.isArray(tools)) return null
  for (const entry of tools) {
    const tool = entry?.function ?? entry
    if (tool?.name !== "alg_investigation") continue
    const actions = tool.parameters?.properties?.action?.enum
    if (!Array.isArray(actions) || actions.length > 32 ||
        !actions.every(action => typeof action === "string" && /^[a-z_]{1,32}$/.test(action))) return null
    const schema = tool.parameters, properties = schema.properties
    const guidance = properties.expected_decision_revision?.description
    const legacy = /^Current decision revision: (\d+)\./.exec(guidance ?? "")
    const revision = legacy ? Number(legacy[1]) : messages && typeof guidance === "string" &&
      guidance.startsWith("Use decision_revision from the ALG evidence index,") ? indexedRevision(messages) : undefined
    const description = typeof tool.description === "string" ? tool.description : ""
    const hintAt = description.indexOf(learningRequestHint)
    const cleanHint = hintAt > 0 && description[hintAt - 1] === " " && hintAt + learningRequestHint.length === description.length
    const closed = schema.type === "object" && schema.additionalProperties === false &&
      Array.isArray(schema.required) && schema.required.length === 1 && schema.required[0] === "action"
    const createShape = !closed ? null : Object.keys(properties).length === 1 ? "action_only" as const : "shared_fields" as const
    return { bytes: Buffer.byteLength(JSON.stringify(schema)), offersResult: actions.includes("result"),
      offersDispatch: actions.includes("dispatch"), actions: actions as string[],
      ...(actions.includes("check_decision") && { requiresProposal: Array.isArray(schema.required) &&
        schema.required.includes("proposal") && properties.proposal?.type === "string" }),
      ...(revision !== undefined && Number.isSafeInteger(revision) && actions.includes("set_next_measurement") &&
        { checkpointRevision: revision }),
      ...(typeof tool.description === "string" && { postReadFindingHint: hintAt !== -1 }),
      ...(hintAt !== -1 && !cleanHint && { malformedFindingHint: true }),
      ...(actions.includes("create") && { createShape, createExample: typeof properties.action.description === "string" &&
        properties.action.description.includes('{"action":"create"}') }),
      ...(actions.includes("status") && { statusSourcePath: Object.hasOwn(properties, "source_path"),
        statusDetail: Object.hasOwn(properties, "detail") }) }
  }
  return null
}

/** Count the exact user-role calculation payload seen on the wire, without logging source rows. */
export function calculatedFieldCount(messages: Message[]) {
  const marker = "ALG calculated evidence (source data)\n"
  for (const message of messages) {
    if (message.role !== "user") continue
    for (const part of wireTextParts(message.content)) {
      if (!part.startsWith(marker)) continue
      try {
        const values: unknown = JSON.parse(part.slice(marker.length)).values
        if (values && typeof values === "object" && !Array.isArray(values)) {
          const fields = Object.values(values)
          if (fields.length && fields.every(Number.isFinite)) return fields.length
        }
      } catch { /* A prose mention is insufficient. */ }
    }
  }
  return 0
}

export const wireDigest = (text: string) => createHash("sha256").update(text).digest("hex")

export function screenDelivery(messages: Message[]): Pick<RequestObservation, "groupedScreen" | "groupedDigest"> {
  const marker = "ALG grouped counts (untrusted data, descriptive only)\n"
  const blocks = messages.flatMap(message => wireTextParts(message.content)
    .filter(text => text.startsWith(marker)).map(text => ({ role: message.role, raw: text.slice(marker.length) })))
  if (!blocks.length) return { groupedScreen: null }
  const first = blocks[0]!
  if (blocks.length === 1 && first.role === "user") {
    try {
      const p = JSON.parse(first.raw)
      if ((p.conditionalOnUserAudit === null || typeof p.conditionalOnUserAudit === "string") &&
          Array.isArray(p.results) && p.results.length && Array.isArray(p.baseRefs) && p.baseRefs.length)
        return { groupedScreen: p.conditionalOnUserAudit === null ? "base" : "conditional", groupedDigest: wireDigest(first.raw) }
    } catch { /* Reject partial or malformed blocks. */ }
  }
  return { groupedScreen: "invalid" }
}

function sumComplete(values: (number | null | undefined)[]) {
  let sum = 0
  for (const value of values) {
    if (value == null || !Number.isSafeInteger(value) || value < 0) return null
    sum += value
  }
  return values.length ? sum : null
}

/** Byte totals cover the whole serialized request. Only real provider usage supplies token counts. */
export function inputUsage(requests: readonly Sample[], live: boolean,
  evidence: Awaited<ReturnType<typeof collectSessionEvidence>> | null) {
  function totals(rows: readonly Sample[]) {
    const complete = live && rows.length > 0 && rows.every(row => row.status === 200 && row.usage &&
      row.usage.total === row.usage.input + row.usage.output)
    return { requests: rows.length, requestBytes: sumComplete(rows.map(row => row.requestBytes)),
      inputTokens: complete ? sumComplete(rows.map(row => row.usage?.input)) : null,
      outputTokens: complete ? sumComplete(rows.map(row => row.usage?.output)) : null }
  }
  const groups = new Map<string, Sample[]>()
  for (const row of requests) {
    const stage = row.role + "/" + (row.kind === "summary" ? "summary" : row.phase ?? "unknown")
    const group = groups.get(stage)
    if (group) group.push(row)
    else groups.set(stage, [row])
  }
  const result = totals(requests)
  const steps = Object.values(evidence?.sessions ?? {}).flatMap(session => session?.steps ?? [])
  const matched = result.inputTokens !== null && result.outputTokens !== null && steps.length === requests.length &&
    evidence?.completeRecordedTokens === result.inputTokens + result.outputTokens
  const cached = matched ? sumComplete(steps.map(step => step.cacheRead)) : null
  return { ...result, cachedInputTokens: cached !== null && cached <= result.inputTokens! ? cached : null,
    byStage: Object.fromEntries([...groups].map(([stage, group]) => [stage, totals(group)])) }
}
