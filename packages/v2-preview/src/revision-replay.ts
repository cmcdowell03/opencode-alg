import { z } from "zod"

export const revisionReplayKind = "revision-replay"
export const revisionReplayVersion = 1
// SHA-256 of this source without a BOM, with LF line endings and this digest replaced by 64 zeroes.
export const revisionReplayImplementationSha256 = "5ca361fd876f2f54719da2b5e7f61df3f51649b0ddb3e20801828e2528a2e223"

const maxChecks = 8
const maxRows = 32
const referencePattern = /^[\w.-]+(?:\/[\w.-]+)*\.json#[\w-]{1,128}$/
const sourceReference = z.string().max(385).regex(referencePattern).refine(reference => {
  const path = reference.split("#", 1)[0]!
  return path.length <= 256 && !path.split("/").some(part => part === "." || part === "..")
})
const fieldName = z.string().min(1).max(128).regex(/^[^\x00-\x1f\x7f#/\\]+$/)
  .refine(field => !["__proto__", "prototype", "constructor"].includes(field))
const selector = z.strictObject({ reference: sourceReference, field: fieldName })
type Selector = z.output<typeof selector>

function oneRow(group: Record<string, Selector | undefined>): boolean {
  const fields = Object.values(group).filter((field): field is Selector => field !== undefined)
  return new Set(fields.map(field => field.reference)).size === 1 &&
    new Set(fields.map(field => field.field)).size === fields.length
}

function roleFields<T extends z.ZodType>(field: T) {
  const rule = {
    revision: field, scope: field, basis: field, unit: field, lower: field, upper: field,
    released: field, effectiveFrom: field, effectiveUntil: field, clock: field, action: field,
    checkKind: field.optional(),
  }
  return {
    oldRule: z.strictObject(rule),
    newRule: z.strictObject({ ...rule, previousRevision: field }),
    measurement: z.strictObject({
      subject: field, scope: field, basis: field, unit: field, value: field,
      loadedRevision: field.optional(), loadedRevisionVerified: field.optional(),
      acquiredAt: field.optional(), clock: field.optional(), inspection: field.optional(), acquisition: field.optional(),
    }),
    timing: z.strictObject({ subject: field, at: field, clock: field }),
    check: z.strictObject({
      subject: field, valid: field, independent: field, passed: field,
      scope: field.optional(), inspection: field.optional(), acquisition: field.optional(), kind: field.optional(),
    }),
    action: z.strictObject({
      subject: field, kind: field, verified: field, occurred: field,
      revision: field.optional(), at: field.optional(), clock: field.optional(),
    }),
  }
}

const selectors = roleFields(selector)
export const revisionReplayBindingsSchema = z.strictObject({
  oldRule: selectors.oldRule.refine(oneRow),
  newRule: selectors.newRule.refine(oneRow),
  measurement: selectors.measurement.refine(oneRow),
  timing: selectors.timing.refine(oneRow).optional(),
  checks: z.array(selectors.check.refine(oneRow)).max(maxChecks),
  action: selectors.action.refine(oneRow).optional(),
})

const names = roleFields(fieldName)
function distinctNames(group: Record<string, string | undefined>): boolean {
  const fields = Object.values(group).filter(field => field !== undefined)
  return new Set(fields).size === fields.length
}

/**
 * A reusable adapter declares field names only. The operator reviews what the mapped fields mean.
 * Rule effectivity uses [effectiveFrom, effectiveUntil), with null denoting an open end.
 * Numeric limits use [lower, upper]. Timestamps compare only on a shared clock.
 * A mapped check kind must match both rules. Mapped inspection IDs must match the measurement,
 * and acquisition IDs must be distinct from the measurement and from the other bound checks.
 */
export const revisionReplayTemplateSchema = z.strictObject({
  oldRule: names.oldRule.refine(distinctNames),
  newRule: names.newRule.refine(distinctNames),
  measurement: names.measurement.refine(distinctNames),
  timing: names.timing.refine(distinctNames).optional(),
  checks: z.array(names.check.refine(distinctNames)).min(1).max(maxChecks),
  action: names.action.refine(distinctNames).optional(),
})

export const revisionReplayRowReferencesSchema = z.strictObject({
  oldRule: sourceReference,
  newRule: sourceReference,
  measurement: sourceReference,
  timing: sourceReference.optional(),
  checks: z.array(sourceReference).max(maxChecks),
  action: sourceReference.optional(),
})

export type RevisionReplayTemplate = z.input<typeof revisionReplayTemplateSchema>
export type RevisionReplayRowReferences = z.input<typeof revisionReplayRowReferencesSchema>
export type RevisionReplayBindings = z.input<typeof revisionReplayBindingsSchema>

/** Bind the saved adapter to current row references. The host still verifies the selected rows. */
export function bindRevisionReplayTemplate(template: unknown, references: unknown): RevisionReplayBindings | undefined {
  if (overCheckLimit(template) || overCheckLimit(references)) return
  const mapping = revisionReplayTemplateSchema.safeParse(template)
  const selected = revisionReplayRowReferencesSchema.safeParse(references)
  if (!mapping.success || !selected.success) return
  const fields = mapping.data
  const refs = selected.data
  if (refs.checks.length !== fields.checks.length || (refs.timing && !fields.timing) || (refs.action && !fields.action)) return
  function bind(group: Record<string, string | undefined>, reference: string) {
    return Object.fromEntries(Object.entries(group).flatMap(([role, field]) =>
      field === undefined ? [] : [[role, { reference, field }]]))
  }
  return parseBindings({
    oldRule: bind(fields.oldRule, refs.oldRule),
    newRule: bind(fields.newRule, refs.newRule),
    measurement: bind(fields.measurement, refs.measurement),
    timing: refs.timing && fields.timing ? bind(fields.timing, refs.timing) : undefined,
    checks: fields.checks.map((check, index) => bind(check, refs.checks[index]!)),
    action: refs.action && fields.action ? bind(fields.action, refs.action) : undefined,
  })
}

/** The caller supplies only its verified current root-read JSON rows to this input. */
export type RevisionReplayCurrentRow = { reference: string; data: unknown }

type Eligibility = "eligible" | "ineligible" | "unknown"
type Comparison = "within" | "outside" | "unknown"
type Timing = "matched" | "missing" | "invalid" | "outside-bound-windows" | "unavailable"
type AcquisitionTiming = "unbound" | "missing" | "invalid" | "clock-matched" | "ordered" | "postdecision"
const replaySemantics = {
  fieldMappings: "operator-review-required",
  effectivity: "start-inclusive-end-exclusive",
  numericBounds: "inclusive",
  checkEvidence: "source-attested-only",
} as const
type Action = "recorded-occurred" | "recorded-not-occurred" | "unknown"
type Check = "pass" | "fail" | "unknown"
type LoadedRevisionComparison = "matches-effective" | "differs-from-effective" | "unrecognized" | "unknown"
type Value = string | number | boolean | null
type Fact = Selector & (
  { status: "read"; value: Value } |
  { status: "missing-row" | "ambiguous-row" | "invalid-row" | "missing-field" | "invalid-field" }
)
type Window = {
  role: "old" | "new"
  revision: string | null
  effectiveFrom: number | null
  effectiveUntil: number | null
  comparison: Comparison
  eligibility: Eligibility
}

export type RevisionReplayResult = {
  kind: typeof revisionReplayKind
  version: typeof revisionReplayVersion
  scope: "bound-inputs-only"
  semantics: typeof replaySemantics
  eligibility: Eligibility
  conditionalEligibility: { scope: "if-decision-within-bound-windows"; eligibility: Exclude<Eligibility, "unknown"> } | null
  effectiveRevision: string | null
  timing: Timing
  acquisitionTiming: AcquisitionTiming
  observedLoadedRevision: string | null
  loadedRevisionComparison: LoadedRevisionComparison
  action: Action
  recordedActionRevision: string | null
  windows: Window[]
  checks: Check[]
  facts: Record<string, Fact>
  issues: { role: string; code: string }[]
  currentReferences: string[]
}

function overCheckLimit(input: unknown): boolean {
  const checks = own(input, "checks")
  return Array.isArray(checks) && checks.length > maxChecks
}

function parseBindings(input: unknown): RevisionReplayBindings | undefined {
  if (overCheckLimit(input)) return
  const parsed = revisionReplayBindingsSchema.safeParse(input)
  if (parsed.success) return parsed.data
}

export function validateRevisionReplayBindings(input: unknown): input is RevisionReplayBindings {
  return parseBindings(input) !== undefined
}

export function revisionReplayReferences(bindings: unknown): string[] {
  const valid = parseBindings(bindings)
  if (!valid) return []
  const groups = [valid.oldRule, valid.newRule, valid.measurement, valid.timing, ...valid.checks, valid.action]
  return [...new Set(groups.flatMap(group => group ? Object.values(group)
    .flatMap((field: Selector | undefined) => field ? [field.reference] : []) : []))].sort()
}

function own(row: unknown, field: string): unknown {
  if (row && typeof row === "object" && !Array.isArray(row)) {
    return Object.getOwnPropertyDescriptor(row, field)?.value
  }
}

const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value &&
  !/[\x00-\x1f\x7f]/.test(value)
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0) &&
  (!Number.isInteger(value) || Number.isSafeInteger(value))
const boolean = (value: unknown): value is boolean => typeof value === "boolean"
const end = (value: unknown): value is number | null => value === null || number(value)

function freshResult(): RevisionReplayResult {
  return {
    kind: revisionReplayKind, version: revisionReplayVersion, scope: "bound-inputs-only", semantics: { ...replaySemantics },
    eligibility: "unknown", conditionalEligibility: null, effectiveRevision: null, timing: "unavailable",
    acquisitionTiming: "unbound",
    observedLoadedRevision: null, loadedRevisionComparison: "unknown", action: "unknown",
    recordedActionRevision: null, windows: [], checks: [], facts: {}, issues: [], currentReferences: [],
  }
}

/**
 * Replay checks and two linked released rules. Subject keys must identify the same case in every
 * subject-bound row. The interpreter uses the adapter's role mapping without inferring field
 * meaning from labels. Check flags report what the source attests. This result is a computation
 * over the mapped inputs and carries no domain, causal, or controller execution attestation.
 */
export function runRevisionReplay(input: unknown, currentRows: readonly RevisionReplayCurrentRow[]): RevisionReplayResult {
  const result = freshResult()
  const issue = (role: string, code: string) => result.issues.push({ role, code })
  const bindings = parseBindings(input)
  if (!bindings || currentRows.length > maxRows) {
    issue("recipe", bindings ? "row-limit" : "invalid-bindings")
    return result
  }

  const seen = new Set<string>()
  const rows = new Map<string, unknown>()
  for (const row of currentRows) {
    if (rows.has(row.reference)) seen.add(row.reference)
    rows.set(row.reference, row.data)
  }
  const currentReferences = new Set<string>()
  function read<T extends Value>(role: string, selector: Selector | undefined,
    valid: (value: unknown) => value is T): T | undefined {
    if (!selector) {
      issue(role, "missing-binding")
      return
    }
    const { reference, field } = selector
    const row = rows.get(reference)
    const value = own(row, field)
    let status: Exclude<Fact["status"], "read">
    if (seen.has(reference)) status = "ambiguous-row"
    else if (!rows.has(reference)) status = "missing-row"
    else if (own(row, "id") !== reference.split("#")[1]) status = "invalid-row"
    else {
      currentReferences.add(reference)
      if (valid(value)) {
        result.facts[role] = { reference, field, status: "read", value }
        return value
      }
      status = value === undefined || value === null ? "missing-field" : "invalid-field"
    }
    result.facts[role] = { reference, field, status }
    issue(role, status)
  }

  function readRule(role: "oldRule" | "newRule", fields: RevisionReplayBindings["oldRule"]) {
    return {
      revision: read(role + ".revision", fields.revision, text),
      scope: read(role + ".scope", fields.scope, text),
      basis: read(role + ".basis", fields.basis, text),
      unit: read(role + ".unit", fields.unit, text),
      lower: read(role + ".lower", fields.lower, number),
      upper: read(role + ".upper", fields.upper, number),
      released: read(role + ".released", fields.released, boolean),
      from: read(role + ".effectiveFrom", fields.effectiveFrom, number),
      until: read(role + ".effectiveUntil", fields.effectiveUntil, end),
      clock: read(role + ".clock", fields.clock, text),
      action: read(role + ".action", fields.action, text),
      checkKind: fields.checkKind && read(role + ".checkKind", fields.checkKind, text),
    }
  }

  const old = readRule("oldRule", bindings.oldRule)
  const next = readRule("newRule", bindings.newRule)
  const previous = read("newRule.previousRevision", bindings.newRule.previousRevision, text)
  const measurement = bindings.measurement
  const subject = read("measurement.subject", measurement.subject, text)
  const scope = read("measurement.scope", measurement.scope, text)
  const basis = read("measurement.basis", measurement.basis, text)
  const unit = read("measurement.unit", measurement.unit, text)
  const value = read("measurement.value", measurement.value, number)
  const ruleRows = [bindings.oldRule.revision.reference, bindings.newRule.revision.reference]
  const distinctRules = ruleRows[0] !== ruleRows[1]
  const observationRows = new Set([...ruleRows, measurement.subject.reference])
  const scopeMatches = scope !== undefined && scope === old.scope && scope === next.scope
  const basisMatches = basis !== undefined && basis === old.basis && basis === next.basis
  const unitMatches = unit !== undefined && unit === old.unit && unit === next.unit
  const actionMatches = old.action !== undefined && old.action === next.action
  if (!distinctRules || !old.revision || !next.revision || old.revision === next.revision || previous !== old.revision) {
    issue("rules", "unlinked-revisions")
  }
  if (!scopeMatches) issue("rules", "scope-mismatch")
  if (!basisMatches) issue("rules", "basis-mismatch")
  if (!unitMatches) issue("rules", "unit-mismatch")
  if (!actionMatches) issue("rules", "action-mismatch")
  if (old.released !== true || next.released !== true) issue("rules", "release-unverified")
  // The two bound half-open effectivity windows must be adjacent. An explicit null end is open.
  const ordered = old.from !== undefined && old.until !== undefined && next.from !== undefined &&
    next.until !== undefined && old.from < next.from && old.until === next.from &&
    (next.until === null || next.from < next.until) && old.clock !== undefined && old.clock === next.clock
  if (!ordered) issue("rules", "unverified-effectivity")
  const linkedWindows = distinctRules && !!old.revision && !!next.revision && old.revision !== next.revision &&
    previous === old.revision && ordered && old.released === true && next.released === true && scopeMatches

  let decisionAt: number | undefined
  result.timing = "missing"
  if (bindings.timing) {
    const fields = bindings.timing
    const target = read("timing.subject", fields.subject, text)
    const at = read("timing.at", fields.at, number)
    const clock = read("timing.clock", fields.clock, text)
    if (invalidFacts("timing.subject", "timing.at", "timing.clock") ||
        (subject && target && target !== subject) || (old.clock && clock && clock !== old.clock)) {
      result.timing = "invalid"
      issue("timing", "incompatible-decision-time")
    } else if (subject && target === subject && at !== undefined && clock) {
      if (linkedWindows) decisionAt = at
      else result.timing = "unavailable"
    }
  }

  function invalidFacts(...roles: string[]): boolean {
    return roles.some(role => {
      const status = result.facts[role]?.status
      return status === "invalid-field" || status === "invalid-row" || status === "ambiguous-row"
    })
  }

  let acquiredAt: number | undefined
  if (measurement.acquiredAt || measurement.clock) {
    acquiredAt = read("measurement.acquiredAt", measurement.acquiredAt, number)
    const clock = read("measurement.clock", measurement.clock, text)
    if (invalidFacts("measurement.acquiredAt", "measurement.clock") ||
        (clock && ((old.clock && clock !== old.clock) || (next.clock && clock !== next.clock)))) {
      result.acquisitionTiming = "invalid"
      issue("measurement", "incompatible-acquisition-time")
    } else if (acquiredAt === undefined || !clock || !old.clock || !next.clock) {
      result.acquisitionTiming = "missing"
    } else if (decisionAt === undefined) {
      result.acquisitionTiming = "clock-matched"
    } else if (acquiredAt > decisionAt) {
      result.acquisitionTiming = "postdecision"
      issue("measurement", "acquired-after-decision")
    } else {
      result.acquisitionTiming = "ordered"
    }
  }
  const acquisitionAllowsReplay = result.acquisitionTiming === "unbound" ||
    result.acquisitionTiming === "ordered" || result.acquisitionTiming === "clock-matched"

  const inspection = measurement.inspection && read("measurement.inspection", measurement.inspection, text)
  const acquisition = measurement.acquisition && read("measurement.acquisition", measurement.acquisition, text)
  const requireKind = !!(bindings.oldRule.checkKind || bindings.newRule.checkKind || bindings.checks.some(check => check.kind))
  const requireInspection = !!(measurement.inspection || bindings.checks.some(check => check.inspection))
  const requireAcquisition = !!(measurement.acquisition || bindings.checks.some(check => check.acquisition))
  const checkRecords = bindings.checks.map((check, index) => {
    const role = "checks." + index
    return {
      role, reference: check.subject.reference,
      subject: read(role + ".subject", check.subject, text),
      valid: read(role + ".valid", check.valid, boolean),
      independent: read(role + ".independent", check.independent, boolean),
      passed: read(role + ".passed", check.passed, boolean),
      scope: check.scope && read(role + ".scope", check.scope, text),
      inspection: requireInspection ? read(role + ".inspection", check.inspection, text) : undefined,
      acquisition: requireAcquisition ? read(role + ".acquisition", check.acquisition, text) : undefined,
      kind: requireKind ? read(role + ".kind", check.kind, text) : undefined,
    }
  })
  if (!checkRecords.length) issue("checks", "missing-checks")
  result.checks = checkRecords.map((check, index) => {
    const { role, reference } = check
    let comparable = true
    if (bindings.checks[index]!.scope && (!scope || check.scope !== scope)) {
      issue(role, "check-scope-mismatch")
      comparable = false
    }
    if (requireInspection && (!inspection || check.inspection !== inspection)) {
      issue(role, "check-inspection-mismatch")
      comparable = false
    }
    if (requireAcquisition && (!acquisition || !check.acquisition || check.acquisition === acquisition ||
        checkRecords.some(other => other !== check && other.acquisition === check.acquisition))) {
      issue(role, "check-acquisition-unverified")
      comparable = false
    }
    if (requireKind && (!old.checkKind || old.checkKind !== next.checkKind || check.kind !== old.checkKind)) {
      issue(role, "check-kind-mismatch")
      comparable = false
    }
    if (!subject || check.subject !== subject || check.valid !== true || check.independent !== true ||
        observationRows.has(reference) || checkRecords.some(other => other !== check && other.reference === reference)) {
      issue(role, "unverified-independent-check")
      comparable = false
    }
    if (!comparable || check.passed === undefined) return "unknown"
    return check.passed ? "pass" : "fail"
  })
  const checksKnown = result.checks.length > 0 && !result.checks.includes("unknown")
  function window(role: Window["role"], rule: typeof old): Window {
    let comparison: Comparison = "unknown"
    if (rule.lower === undefined || rule.upper === undefined || rule.lower > rule.upper) {
      issue(role + "Rule", "invalid-interval")
    } else if (value !== undefined && scopeMatches && basisMatches && unitMatches) {
      comparison = value >= rule.lower && value <= rule.upper ? "within" : "outside"
    }
    const eligibility: Eligibility = !linkedWindows || !actionMatches || !subject || !acquisitionAllowsReplay ||
      comparison === "unknown" || !checksKnown ? "unknown" :
      comparison === "within" && !result.checks.includes("fail") ? "eligible" : "ineligible"
    return { role, revision: rule.revision ?? null, effectiveFrom: rule.from ?? null,
      effectiveUntil: rule.until ?? null, comparison, eligibility }
  }
  const oldWindow = window("old", old)
  const newWindow = window("new", next)
  result.windows = [oldWindow, newWindow]

  function windowAt(at: number): Window | undefined {
    if (!linkedWindows || old.from === undefined || next.from === undefined || next.until === undefined) return
    if (at >= next.from && (next.until === null || at < next.until)) return newWindow
    if (at >= old.from && at < next.from) return oldWindow
  }

  if (decisionAt !== undefined) {
    const active = windowAt(decisionAt)
    result.effectiveRevision = active?.revision ?? null
    result.timing = active ? "matched" : "outside-bound-windows"
    if (!active) issue("timing", "outside-bound-windows")
    else if (oldWindow.eligibility !== "unknown" && newWindow.eligibility !== "unknown") {
      result.eligibility = active.eligibility
    }
  } else if (result.timing === "missing" && oldWindow.eligibility !== "unknown" && newWindow.eligibility !== "unknown") {
    if (acquiredAt !== undefined && typeof next.until === "number" && acquiredAt >= next.until) {
      issue("timing", "acquisition-at-or-after-window-expiry")
    } else if (oldWindow.eligibility === newWindow.eligibility) {
      result.conditionalEligibility = { scope: "if-decision-within-bound-windows", eligibility: oldWindow.eligibility }
    } else {
      issue("timing", "decision-changing-time-missing")
    }
  }

  if (measurement.loadedRevision || measurement.loadedRevisionVerified) {
    const revision = read("measurement.loadedRevision", measurement.loadedRevision, text)
    const verified = read("measurement.loadedRevisionVerified", measurement.loadedRevisionVerified, boolean)
    if (subject && revision && verified === true) {
      result.observedLoadedRevision = revision
      if (linkedWindows && revision !== old.revision && revision !== next.revision) {
        result.loadedRevisionComparison = "unrecognized"
        issue("measurement.loadedRevision", "outside-bound-revisions")
      } else if (result.effectiveRevision) {
        result.loadedRevisionComparison = revision === result.effectiveRevision
          ? "matches-effective" : "differs-from-effective"
      }
    } else issue("measurement.loadedRevision", "unverified-loaded-revision")
  }

  if (bindings.action) {
    const fields = bindings.action
    const target = read("action.subject", fields.subject, text)
    const kind = read("action.kind", fields.kind, text)
    const verified = read("action.verified", fields.verified, boolean)
    const occurred = read("action.occurred", fields.occurred, boolean)
    if (subject && target === subject && scopeMatches && actionMatches && kind === old.action &&
        verified === true && occurred !== undefined && !observationRows.has(fields.subject.reference)) {
      result.action = occurred ? "recorded-occurred" : "recorded-not-occurred"
      if (occurred) {
        const revision = read("action.revision", fields.revision, text)
        const at = read("action.at", fields.at, number)
        const clock = read("action.clock", fields.clock, text)
        const active = at !== undefined && clock !== undefined && clock === old.clock ? windowAt(at) : undefined
        if (revision && revision === active?.revision) result.recordedActionRevision = revision
        else issue("action", "revision-trace-unverified")
      }
    } else issue("action", "unverified-action-record")
  } else issue("action", "missing-action-record")

  result.currentReferences = [...currentReferences].sort()
  return result
}
