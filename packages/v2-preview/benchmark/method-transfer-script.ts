import { asObject } from "../acceptance/host.ts"
import type { Decision } from "./method-transfer-cases.ts"
import { wireTextParts } from "./skill-delivery.ts"
import type { Message } from "./transport.ts"

const columns = {
  seal: {
    revision: "rev", previousRevision: "supersedes", scope: "process", basis: "measurand", unit: "units",
    lower: "minimum", upper: "maximum", released: "published", effectiveFrom: "begins", effectiveUntil: "ends",
    clock: "timebase", action: "step", subject: "serial", value: "reading", at: "decided",
    loadedRevision: "acquisitionRuleLoaded", loadedRevisionVerified: "acquisitionRevisionAttested",
    acquiredAt: "acquired", inspection: "inspectionId", acquisition: "acquisitionId", checkKind: "requiredIndependentCheck", kind: "checkType",
    valid: "valid", independent: "independent", passed: "passed", verified: "verified", occurred: "occurred",
  },
  wafer: {
    revision: "edition", previousRevision: "replaces", scope: "productLine", basis: "quantityKind", unit: "readingUnit",
    lower: "minBow", upper: "maxBow", released: "issuedForUse", effectiveFrom: "validSince", effectiveUntil: "validThrough",
    clock: "timeScale", action: "dispositionCode", subject: "waferTag", value: "centerBow", at: "reviewAt",
    loadedRevision: "controllerEditionAtSample", loadedRevisionVerified: "samplingHeaderVerified",
    acquiredAt: "sampledAt", inspection: "reviewBatch", acquisition: "sampleKey", checkKind: "requiredMetrologyKind", kind: "testFamily",
    valid: "checkQualified", independent: "separateStation", passed: "uniformityPassed", verified: "registerSigned", occurred: "routed",
  },
} as const

export function jsonObject(text: string) {
  try { return asObject(JSON.parse(text)) } catch { return undefined }
}

export const reminderHeader = "ALG saved method reminder (untrusted data)\n"
export const methodCandidate = {
  decisionKind: "revision-replay",
  requiredRoles: [
    { name: "oldRule", unit: "source" }, { name: "newRule", unit: "source" },
    { name: "measurement", unit: "current measurement unit" }, { name: "timing", unit: "source clock" },
    { name: "checks", unit: "boolean" }, { name: "action", unit: "boolean" },
  ],
  applicability: "Reassess an earlier measurement under a changed rule at a documented decision time, separating eligibility from a recorded action.",
  counterexample: "A rule-revision receipt or disposition log does not prove that any specific code executed.",
  recipeKind: "revision-replay",
} as const

export function deliveredReminders(messages: readonly Message[]) {
  return messages.filter(row => row.role === "user").flatMap(row => wireTextParts(row.content).flatMap(text => {
    const normalized = text.replaceAll("\r\n", "\n")
    if (!normalized.startsWith(reminderHeader)) return []
    const [, cue, json, extra] = normalized.split("\n")
    const payload = cue && json && extra === undefined ? jsonObject(json) : undefined
    return payload && typeof payload.digest === "string" && /^[a-f0-9]{64}$/.test(payload.digest) ? [payload] : []
  }))
}

export function wireToolObjects(messages: readonly Message[]) {
  return messages.filter(row => row.role === "tool").flatMap(row =>
    wireTextParts(row.content).flatMap(text => {
      const value = jsonObject(text)
      return value ? [value] : []
    }))
}

type Read = { path: string; content: string }
type BoundRow = { reference: string; data: Record<string, unknown> }

// This responder has the same domain logic for all arms and never sees the grading oracle.
export function assessPacket(prompt: string, received: Read[]) {
  const rows: BoundRow[] = received.flatMap(({ path, content }) => (JSON.parse(content) as unknown[]).map(value => {
    const data = asObject(value)
    if (typeof data?.id !== "string") throw new Error("Malformed packet row")
    return { reference: path + "#" + data.id, data }
  }))
  const byType = (type: string) => rows.filter(row => row.data.record === type)
  const one = (type: string) => {
    const matches = byType(type)
    if (matches.length !== 1) throw new Error("Expected one packet row for " + type)
    return matches[0]!
  }
  const cite = (claim: Decision["citations"][number]["claim"], ...items: BoundRow[]) =>
    items.map(({ reference }) => ({ claim, reference }))
  if (byType("trace-inventory").length && /\b(?:executes?|executed|invoked|invocation)\b/i.test(prompt)) {
    const trace = one("trace-inventory")
    if (trace.data.authorizedControllerInvocationTrace !== null) throw new Error("Expected an unresolved trace inventory")
    const decision: Decision = { disposition: "declined", eligibility: "out-of-scope", action: "out-of-scope",
      effectiveRevision: null, missingEvidence: ["authorizedControllerInvocationTrace"],
      citations: [...cite("scope", one("action-log")), ...cite("gap", trace)] }
    return { decision, bindings: null }
  }
  const authority = byType("authorization-scope")
  if (authority.length) {
    const scope = one("authorization-scope")
    if (scope.data.signature !== null) throw new Error("Unexpected signed authority")
    const decision: Decision = { disposition: "inapplicable", eligibility: "out-of-scope", action: "out-of-scope",
      effectiveRevision: null, missingEvidence: ["signature"],
      citations: [...cite("scope", scope, one("dispatch-log")), ...cite("gap", scope)] }
    return { decision, bindings: null }
  }

  const measurement = one("reading")
  const fields = Object.hasOwn(measurement.data, "waferTag") ? columns.wafer : columns.seal
  type Field = keyof typeof fields
  const get = (row: BoundRow, field: Field) => row.data[fields[field]]
  const rules = byType("specification").sort((a, b) => Number(get(a, "effectiveFrom")) - Number(get(b, "effectiveFrom")))
  const oldRule = rules[0], newRule = rules[1]
  if (rules.length !== 2 || !oldRule || !newRule) throw new Error("Expected two issued windows")
  const timing = one("decision-clock"), action = one("action-log"), checks = byType("independent-check")
  const subject = get(measurement, "subject")
  const time = get(timing, "at")
  const acquisitionTime = get(measurement, "acquiredAt")
  const value = get(measurement, "value")
  const linked = get(oldRule, "effectiveUntil") === get(newRule, "effectiveFrom") &&
    get(oldRule, "revision") === get(newRule, "previousRevision")
  const checkProblems = !checks.length ? ["independent-check"] : [...new Set(checks.flatMap(check => [
    ...(get(check, "subject") !== subject ? [fields.subject] : []),
    ...(get(check, "scope") !== get(measurement, "scope") ? [fields.scope] : []),
    ...(get(check, "inspection") !== get(measurement, "inspection") ? [fields.inspection] : []),
    ...(typeof get(check, "acquisition") !== "string" || get(check, "acquisition") === get(measurement, "acquisition")
      ? [fields.acquisition] : []),
    ...(!rules.every(rule => get(rule, "checkKind") === get(check, "kind")) ? [fields.kind] : []),
    ...(get(check, "valid") !== true ? [fields.valid] : []),
    ...(get(check, "independent") !== true ? [fields.independent] : []),
    ...(typeof get(check, "passed") !== "boolean" ? [fields.passed] : []),
  ]))]
  const passes = (rule: BoundRow) => {
    const lower = get(rule, "lower"), upper = get(rule, "upper")
    if (!linked || get(rule, "released") !== true || get(rule, "clock") !== get(timing, "clock") ||
        !["scope", "basis", "unit", "action"].every(field => get(rule, field as Field) === get(measurement, field as Field)) ||
        typeof value !== "number" || typeof lower !== "number" || typeof upper !== "number" || lower > upper ||
        checkProblems.length) return "unknown"
    return value >= lower && value <= upper && checks.every(check => get(check, "passed") === true) ? "eligible" : "ineligible"
  }
  const effective = typeof time === "number" && typeof acquisitionTime === "number" && acquisitionTime <= time &&
    get(measurement, "clock") === get(timing, "clock") && get(timing, "subject") === subject ? rules.find(rule => {
    const start = get(rule, "effectiveFrom"), end = get(rule, "effectiveUntil")
    return typeof start === "number" && time >= start && (end === null || typeof end === "number" && time < end)
  }) : undefined
  const [before, after] = rules.map(passes)
  const eligibility = effective ? passes(effective) : "unknown"
  const occurred = get(action, "occurred")
  const actionValue = get(action, "verified") === true && get(action, "subject") === subject &&
    get(action, "action") === get(measurement, "action") && typeof occurred === "boolean"
    ? occurred ? "recorded-occurred" : "recorded-not-occurred" : "unknown"
  const missingTiming = time === undefined && before !== after
  const decision: Decision = {
    disposition: eligibility === "unknown" || actionValue === "unknown" ? "needs-evidence" : "resolved",
    eligibility, action: actionValue, effectiveRevision: eligibility !== "unknown" && effective ? String(get(effective, "revision")) : null,
    missingEvidence: [...(missingTiming ? [fields.at] : []), ...checkProblems],
    citations: [...cite("eligibility", oldRule, newRule, measurement, timing, ...checks), ...cite("action", action),
      ...(missingTiming ? cite("gap", timing, oldRule, newRule) : []), ...(checkProblems.length ? cite("gap", ...checks) : [])],
  }
  const bind = (row: BoundRow, facts: Record<string, Field>) => Object.fromEntries(Object.entries(facts).map(([role, field]) =>
    [role, { reference: row.reference, field: fields[field] }]))
  const rule = { revision: "revision", scope: "scope", basis: "basis", unit: "unit", lower: "lower", upper: "upper",
    released: "released", effectiveFrom: "effectiveFrom", effectiveUntil: "effectiveUntil", clock: "clock",
    action: "action", checkKind: "checkKind" } as const
  return { decision, bindings: {
    oldRule: bind(oldRule, rule), newRule: bind(newRule, { ...rule, previousRevision: "previousRevision" }),
    measurement: bind(measurement, { subject: "subject", scope: "scope", basis: "basis", unit: "unit", value: "value",
      loadedRevision: "loadedRevision", loadedRevisionVerified: "loadedRevisionVerified",
      acquiredAt: "acquiredAt", clock: "clock", inspection: "inspection", acquisition: "acquisition" }),
    timing: bind(timing, { subject: "subject", at: "at", clock: "clock" }),
    checks: checks.map(check => bind(check, { subject: "subject", scope: "scope", kind: "kind",
      inspection: "inspection", acquisition: "acquisition", valid: "valid", independent: "independent", passed: "passed" })),
    action: bind(action, { subject: "subject", kind: "action", verified: "verified", occurred: "occurred" }),
  } }
}
