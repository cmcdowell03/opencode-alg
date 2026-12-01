import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import {
  bindRevisionReplayTemplate, revisionReplayImplementationSha256, revisionReplayReferences, revisionReplayTemplateSchema,
  runRevisionReplay, validateRevisionReplayBindings,
  type RevisionReplayRowReferences, type RevisionReplayTemplate,
} from "../src/revision-replay.ts"

const rule = {
  revision: "spec revision", scope: "article_class", basis: "protocol", unit: "reporting unit",
  lower: "bottom", upper: "top", released: "published", effectiveFrom: "starts",
  effectiveUntil: "expires", clock: "timescale", action: "disposition type",
}

function fixture() {
  const template: RevisionReplayTemplate = {
    oldRule: rule,
    newRule: { ...rule, previousRevision: "replaces" },
    measurement: { subject: "batch label", scope: "family", basis: "method", unit: "scale", value: "measured" },
    timing: { subject: "target", at: "decision minute", clock: "minutes basis" },
    checks: [{ subject: "sample", valid: "credible", independent: "separate", passed: "pass" }],
    action: {
      subject: "item", kind: "type", verified: "attested", occurred: "posted",
      revision: "version on record", at: "event minute", clock: "time basis",
    },
  }
  const refs = {
    oldRule: "specs.json#archive", newRule: "specs.json#current", measurement: "readings.json#reading",
    timing: "dispositions.json#stamp", checks: ["quality.json#qc"], action: "ledger.json#posted",
  } satisfies RevisionReplayRowReferences
  const common = { article_class: "G7", protocol: "PZ", "reporting unit": "mΩ",
    published: true, timescale: "utc-epoch-minutes", "disposition type": "qualify" }
  const old = { ...common, id: "archive", "spec revision": "A", bottom: 4, top: 8, starts: 10, expires: 20 }
  const next = { ...common, id: "current", "spec revision": "B", bottom: 2, top: 6,
    starts: 20, expires: null as number | null, replaces: "A" }
  const measurement = { id: "reading", "batch label": "lot-14", family: "G7", method: "PZ", scale: "mΩ",
    measured: 3 as number | string | null }
  const timing = { id: "stamp", target: "lot-14", "decision minute": 20 as number | string | null,
    "minutes basis": common.timescale }
  const check = { id: "qc", sample: "lot-14", credible: true, separate: true, pass: true }
  const action = { id: "posted", item: "lot-14", type: "qualify", attested: true, posted: true,
    "version on record": "B", "event minute": 21, "time basis": common.timescale }
  const rows = [
    { reference: refs.oldRule, data: old }, { reference: refs.newRule, data: next },
    { reference: refs.measurement, data: measurement }, { reference: refs.timing, data: timing },
    { reference: refs.checks[0]!, data: check }, { reference: refs.action, data: action },
  ]
  const bindings = bindRevisionReplayTemplate(template, refs)!
  return { template, refs, rows, bindings, old, next, measurement, timing, check, action,
    run: () => runRevisionReplay(bindings, rows) }
}

describe("deterministic revision replay", () => {
  test("replays changed limits and returns inspectable evidence from the current rows", () => {
    const f = fixture()
    const result = f.run()
    expect(result).toMatchObject({
      kind: "revision-replay", version: 1, scope: "bound-inputs-only",
      semantics: {
        fieldMappings: "operator-review-required", effectivity: "start-inclusive-end-exclusive",
        numericBounds: "inclusive", checkEvidence: "source-attested-only",
      },
      eligibility: "eligible", timing: "matched", effectiveRevision: "B",
      conditionalEligibility: null, acquisitionTiming: "unbound",
      action: "recorded-occurred", recordedActionRevision: "B", checks: ["pass"], issues: [],
      windows: [
        { role: "old", revision: "A", effectiveFrom: 10, effectiveUntil: 20, comparison: "outside", eligibility: "ineligible" },
        { role: "new", revision: "B", effectiveFrom: 20, effectiveUntil: null, comparison: "within", eligibility: "eligible" },
      ],
    })
    expect(result.facts["measurement.value"]).toEqual({
      reference: f.refs.measurement, field: "measured", status: "read", value: 3,
    })
    expect(result.currentReferences).toEqual(revisionReplayReferences(f.bindings))
    expect(runRevisionReplay(f.bindings, [...f.rows].reverse())).toEqual(result)
  })

  test.each([[10, 4, "A"], [19, 8, "A"], [20, 2, "B"], [21, 6, "B"]] as const)(
    "at time %s includes measurement boundary %s", (at, value, revision) => {
      const f = fixture()
      f.timing["decision minute"] = at
      f.measurement.measured = value
      expect(f.run()).toMatchObject({ eligibility: "eligible", effectiveRevision: revision })
    },
  )

  test("missing decision time permits only a conditional result when the bound windows agree", () => {
    const f = fixture()
    f.timing["decision minute"] = null
    expect(f.run()).toMatchObject({
      timing: "missing", eligibility: "unknown", conditionalEligibility: null,
      effectiveRevision: null, action: "recorded-occurred",
      issues: [{ role: "timing.at", code: "missing-field" }, { role: "timing", code: "decision-changing-time-missing" }],
    })
    f.measurement.measured = 5
    expect(f.run()).toMatchObject({
      timing: "missing", eligibility: "unknown", effectiveRevision: null,
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "eligible" },
    })
    f.measurement.measured = 1
    expect(f.run()).toMatchObject({
      timing: "missing", eligibility: "unknown", effectiveRevision: null,
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "ineligible" },
    })
    f.measurement.measured = 3
    f.check.pass = false
    expect(f.run()).toMatchObject({
      timing: "missing", eligibility: "unknown", checks: ["fail"],
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "ineligible" },
    })
  })

  test("uses the declared acquisition clock and rejects a postdecision observation", () => {
    const f = fixture()
    const template = { ...f.template, measurement: {
      ...f.template.measurement, acquiredAt: "sample minute", clock: "sample frame",
    } }
    const bindings = bindRevisionReplayTemplate(template, f.refs)!
    Object.assign(f.measurement, { "sample minute": 20, "sample frame": "utc-epoch-minutes" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "ordered", effectiveRevision: "B", eligibility: "eligible",
      facts: { "measurement.acquiredAt": { status: "read", value: 20, reference: f.refs.measurement } },
    })
    Object.assign(f.measurement, { "sample minute": 21 })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "postdecision", eligibility: "unknown", conditionalEligibility: null,
      issues: [{ role: "measurement", code: "acquired-after-decision" }],
    })
    Object.assign(f.measurement, { "sample minute": 19, "sample frame": "utc-epoch-seconds" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "invalid", eligibility: "unknown", conditionalEligibility: null,
      issues: [{ role: "measurement", code: "incompatible-acquisition-time" }],
    })
    Object.assign(f.measurement, { "sample minute": "19", "sample frame": "utc-epoch-minutes" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "invalid", eligibility: "unknown",
    })
    Reflect.deleteProperty(f.measurement, "sample frame")
    Object.assign(f.measurement, { "sample minute": 19 })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "missing", eligibility: "unknown",
    })
  })

  test("requires a possible qualified window for missing-time agreement", () => {
    const f = fixture()
    const template = { ...f.template, measurement: {
      ...f.template.measurement, acquiredAt: "sample minute", clock: "sample frame",
    } }
    const bindings = bindRevisionReplayTemplate(template, f.refs)!
    f.measurement.measured = 5
    f.timing["decision minute"] = null
    f.next.expires = 24
    Object.assign(f.measurement, { "sample minute": 23, "sample frame": "utc-epoch-minutes" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "clock-matched", eligibility: "unknown",
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "eligible" },
    })
    Object.assign(f.measurement, { "sample minute": 24 })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "clock-matched", eligibility: "unknown", conditionalEligibility: null,
      issues: [{ role: "timing.at", code: "missing-field" }, { role: "timing", code: "acquisition-at-or-after-window-expiry" }],
    })
    Object.assign(f.measurement, { "sample minute": 23, "sample frame": "local-offset" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      acquisitionTiming: "invalid", eligibility: "unknown", conditionalEligibility: null,
    })
  })

  test("uses no rule before the first release or at or after known expiry", () => {
    const f = fixture()
    f.next.expires = 24
    for (const at of [9, 24, 25]) {
      f.timing["decision minute"] = at
      expect(f.run()).toMatchObject({
        eligibility: "unknown", timing: "outside-bound-windows", effectiveRevision: null,
      })
    }
    f.timing["decision minute"] = 23
    expect(f.run().eligibility).toBe("eligible")
  })

  test.each([
    ["unlinked", (f: ReturnType<typeof fixture>) => { f.next.replaces = "unbound-revision" }],
    ["overlapped", (f: ReturnType<typeof fixture>) => { f.old.expires = 21 }],
    ["gap", (f: ReturnType<typeof fixture>) => { f.old.expires = 19 }],
    ["unreleased", (f: ReturnType<typeof fixture>) => { f.next.published = false }],
    ["missing expiry", (f: ReturnType<typeof fixture>) => { Reflect.deleteProperty(f.next, "expires") }],
    ["incompatible clock", (f: ReturnType<typeof fixture>) => { f.next.timescale = "local-minutes" }],
    ["reversed old limits", (f: ReturnType<typeof fixture>) => { f.old.bottom = 9 }],
    ["reversed new limits", (f: ReturnType<typeof fixture>) => { f.next.top = 0 }],
  ] as const)("cannot decide with %s bound rule evidence", (_, change) => {
    const f = fixture()
    change(f)
    expect(f.run().eligibility).toBe("unknown")
  })

  test("missing or ambiguous alternatives cannot be treated as a clear", () => {
    const f = fixture()
    const onlyNew = f.rows.filter(row => row.reference !== f.refs.oldRule)
    const omitted = runRevisionReplay(f.bindings, onlyNew)
    expect(omitted).toMatchObject({ eligibility: "unknown", effectiveRevision: null })
    expect(omitted.currentReferences).not.toContain(f.refs.oldRule)
    expect(omitted.facts["oldRule.lower"]?.status).toBe("missing-row")
    const duplicated = runRevisionReplay(f.bindings, [...f.rows, f.rows[0]!])
    expect(duplicated.eligibility).toBe("unknown")
    expect(duplicated.facts["oldRule.lower"]?.status).toBe("ambiguous-row")
    expect(bindRevisionReplayTemplate(f.template, { ...f.refs, oldRule: undefined })).toBeUndefined()
  })

  test.each([
    ["different scope", (f: ReturnType<typeof fixture>) => { f.measurement.family = "G9" }, "scope-mismatch"],
    ["different unit", (f: ReturnType<typeof fixture>) => { f.measurement.scale = "Ω" }, "unit-mismatch"],
    ["different method", (f: ReturnType<typeof fixture>) => { f.measurement.method = "other" }, "basis-mismatch"],
    ["string measurement", (f: ReturnType<typeof fixture>) => { f.measurement.measured = "3" }, "invalid-field"],
    ["null measurement", (f: ReturnType<typeof fixture>) => { f.measurement.measured = null }, "missing-field"],
    ["unsafe number", (f: ReturnType<typeof fixture>) => { f.measurement.measured = Number.MAX_SAFE_INTEGER + 1 }, "invalid-field"],
    ["invalid JSON-row identity", (f: ReturnType<typeof fixture>) => { f.measurement.id = "another-row" }, "invalid-row"],
  ] as const)("preserves unknown for %s", (_, change, issue) => {
    const f = fixture()
    change(f)
    const result = f.run()
    expect(result.eligibility).toBe("unknown")
    expect(result.issues.map(row => row.code)).toContain(issue)
  })

  test("unrelated timing, missing checks and unrelated or unverified checks cannot clear", () => {
    const f = fixture()
    f.timing.target = "unrelated"
    f.measurement.measured = 5
    expect(f.run()).toMatchObject({ timing: "invalid", eligibility: "unknown" })
    f.timing.target = f.measurement["batch label"]
    f.timing["decision minute"] = "20"
    expect(f.run()).toMatchObject({ timing: "invalid", eligibility: "unknown" })
    f.timing["decision minute"] = 20
    const noChecks = runRevisionReplay({ ...f.bindings, checks: [] }, f.rows)
    expect(noChecks).toMatchObject({ eligibility: "unknown", checks: [] })
    expect(runRevisionReplay({ ...f.bindings, checks: [...f.bindings.checks, ...f.bindings.checks] }, f.rows))
      .toMatchObject({ eligibility: "unknown", checks: ["unknown", "unknown"] })
    f.check.sample = "another-lot"
    expect(f.run()).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
    f.check.sample = f.timing.target
    f.check.separate = false
    expect(f.run()).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
    f.check.separate = true
    f.check.credible = false
    expect(f.run()).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
    f.check.credible = true
    Reflect.deleteProperty(f.check, "pass")
    expect(f.run()).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
  })

  test("checks mapped scope, inspection, acquisition and source-declared check kind", () => {
    const f = fixture()
    const check = {
      ...f.template.checks[0]!, scope: "checked family", inspection: "checked ticket",
      acquisition: "scan ID", kind: "quality procedure",
    }
    const template = {
      ...f.template,
      oldRule: { ...f.template.oldRule, checkKind: "required audit" },
      newRule: { ...f.template.newRule, checkKind: "revised required audit" },
      measurement: { ...f.template.measurement, inspection: "ticket", acquisition: "run ID" },
      checks: [check],
    }
    Object.assign(f.old, { "required audit": "verification-scan" })
    Object.assign(f.next, { "revised required audit": "verification-scan" })
    Object.assign(f.measurement, { ticket: "I4", "run ID": "scan-original" })
    const correct = {
      "checked family": "G7", "checked ticket": "I4", "scan ID": "scan-independent",
      "quality procedure": "verification-scan",
    }
    Object.assign(f.check, correct)
    const bindings = bindRevisionReplayTemplate(template, f.refs)!
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      eligibility: "eligible", checks: ["pass"], semantics: { checkEvidence: "source-attested-only" },
      facts: { "checks.0.scope": { status: "read", value: "G7", reference: f.refs.checks[0] } },
    })
    for (const [field, value, code] of [
      ["checked family", "G9", "check-scope-mismatch"],
      ["checked ticket", "I8", "check-inspection-mismatch"],
      ["scan ID", "scan-original", "check-acquisition-unverified"],
      ["quality procedure", "document-review", "check-kind-mismatch"],
      ["quality procedure", undefined, "check-kind-mismatch"],
    ] as const) {
      Object.assign(f.check, correct, { [field]: value })
      const result = runRevisionReplay(bindings, f.rows)
      expect(result).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
      expect(result.issues).toContainEqual({ role: "checks.0", code })
    }
    Object.assign(f.check, correct)
    const refs = { ...f.refs, checks: [...f.refs.checks, "quality.json#double"] }
    const twoChecks = bindRevisionReplayTemplate({ ...template, checks: [check, check] }, refs)!
    const rows = [...f.rows, { reference: "quality.json#double", data: { ...f.check, id: "double" } }]
    expect(runRevisionReplay(twoChecks, rows)).toMatchObject({ eligibility: "unknown", checks: ["unknown", "unknown"] })
    Object.assign(f.next, { "revised required audit": "document-review" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({ eligibility: "unknown", checks: ["unknown"] })
  })

  test("separates the action record from both rule eligibility and revision trace", () => {
    const f = fixture()
    f.measurement.measured = 9
    expect(f.run()).toMatchObject({ eligibility: "ineligible", action: "recorded-occurred", recordedActionRevision: "B" })
    f.measurement.measured = 3
    f.action["version on record"] = "A"
    expect(f.run()).toMatchObject({ eligibility: "eligible", action: "recorded-occurred", recordedActionRevision: null })
    f.action["version on record"] = "B"
    Reflect.deleteProperty(f.action, "event minute")
    expect(f.run()).toMatchObject({ eligibility: "eligible", action: "recorded-occurred", recordedActionRevision: null })
    f.action.posted = false
    expect(f.run()).toMatchObject({ eligibility: "eligible", action: "recorded-not-occurred", recordedActionRevision: null })
    f.action.attested = false
    expect(f.run()).toMatchObject({ eligibility: "eligible", action: "unknown", recordedActionRevision: null })
    f.action.attested = true
    f.action.item = "unrelated"
    expect(f.run()).toMatchObject({ eligibility: "eligible", action: "unknown", recordedActionRevision: null })
    expect(runRevisionReplay({ ...f.bindings, action: undefined }, f.rows))
      .toMatchObject({ eligibility: "eligible", action: "unknown", recordedActionRevision: null })
  })

  test("rejects literal inputs, cross-row fact splices and unbounded adapters", () => {
    const f = fixture()
    expect(validateRevisionReplayBindings(f.bindings)).toBe(true)
    for (const value of [
      { reference: f.refs.measurement, field: "measured", value: 3 },
      { reference: "readings.json#different-lot", field: "measured" },
      { reference: f.refs.measurement, field: f.template.measurement.subject },
      3,
    ]) {
      const bindings = { ...f.bindings, measurement: { ...f.bindings.measurement, value } }
      expect(validateRevisionReplayBindings(bindings)).toBe(false)
      expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
        eligibility: "unknown", issues: [{ role: "recipe", code: "invalid-bindings" }],
      })
    }
    expect(revisionReplayTemplateSchema.safeParse({ ...f.template, checks: Array(9).fill(f.template.checks[0]) }).success)
      .toBe(false)
    expect(revisionReplayTemplateSchema.safeParse({
      ...f.template, measurement: { ...f.template.measurement, value: "some.json#incident" },
    }).success).toBe(false)
    expect(bindRevisionReplayTemplate(f.template, { ...f.refs, checks: [] })).toBeUndefined()
  })

  test("rebinds the same saved adapter to another incident and supports renamed fields", () => {
    const f = fixture()
    const refs = { ...f.refs, measurement: "readings.json#replacement", timing: undefined, action: undefined }
    const value = { ...f.measurement, id: "replacement", measured: 5 }
    const rows = [...f.rows, { reference: refs.measurement, data: value }]
    const rebound = bindRevisionReplayTemplate(JSON.parse(JSON.stringify(f.template)), refs)!
    const renamed = { ...f.template, measurement: { ...f.template.measurement, value: "new datum" } }
    const adapted = bindRevisionReplayTemplate(renamed, refs)!
    expect(runRevisionReplay(rebound, rows)).toMatchObject({
      eligibility: "unknown", timing: "missing", effectiveRevision: null, action: "unknown",
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "eligible" },
    })
    Object.assign(value, { "new datum": 1 })
    const result = runRevisionReplay(adapted, rows)
    expect(result).toMatchObject({
      eligibility: "unknown", timing: "missing",
      conditionalEligibility: { scope: "if-decision-within-bound-windows", eligibility: "ineligible" },
    })
    expect(result.facts["measurement.value"]).toMatchObject({ field: "new datum", reference: refs.measurement, value: 1 })
    expect(result.currentReferences).not.toContain(f.refs.measurement)
    expect(result.currentReferences).not.toContain(f.refs.action)
  })

  test("compares a verified loaded revision from the measurement with the effective revision", () => {
    const f = fixture()
    const template = { ...f.template, measurement: {
      ...f.template.measurement, loadedRevision: "edition in controller", loadedRevisionVerified: "controller attested",
    } }
    const bindings = bindRevisionReplayTemplate(template, f.refs)!
    Object.assign(f.measurement, { "edition in controller": "A", "controller attested": true })
    const result = runRevisionReplay(bindings, f.rows)
    expect(result).toMatchObject({
      observedLoadedRevision: "A", loadedRevisionComparison: "differs-from-effective",
      effectiveRevision: "B", eligibility: "eligible",
    })
    expect(result.facts["measurement.loadedRevision"]).toEqual({
      reference: f.refs.measurement, field: "edition in controller", status: "read", value: "A",
    })
    f.timing["decision minute"] = 19
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      observedLoadedRevision: "A", loadedRevisionComparison: "matches-effective",
      effectiveRevision: "A", eligibility: "ineligible",
    })
    f.timing["decision minute"] = null
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      observedLoadedRevision: "A", loadedRevisionComparison: "unknown",
      effectiveRevision: null, eligibility: "unknown",
    })
  })

  test("missing, unverified and unrecognized loaded revisions leave the replay independent", () => {
    const f = fixture()
    const template = { ...f.template, measurement: {
      ...f.template.measurement, loadedRevision: "readback", loadedRevisionVerified: "confirmed readback",
    } }
    const bindings = bindRevisionReplayTemplate(template, f.refs)!
    const unknownLoaded = {
      observedLoadedRevision: null, loadedRevisionComparison: "unknown",
      effectiveRevision: "B", eligibility: "eligible",
    }
    expect(f.run()).toMatchObject(unknownLoaded)
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject(unknownLoaded)
    Object.assign(f.measurement, { readback: "A", "confirmed readback": false })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject(unknownLoaded)
    Object.assign(f.measurement, { "confirmed readback": "true" })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject(unknownLoaded)
    Object.assign(f.measurement, { readback: "outside", "confirmed readback": true })
    expect(runRevisionReplay(bindings, f.rows)).toMatchObject({
      observedLoadedRevision: "outside", loadedRevisionComparison: "unrecognized",
      effectiveRevision: "B", eligibility: "eligible",
    })
  })

  test("matches the pinned normalized interpreter source hash", () => {
    const source = readFileSync(new URL("../src/revision-replay.ts", import.meta.url), "utf8")
      .replace(/^\uFEFF/, "").replaceAll("\r\n", "\n")
    const declaration = 'export const revisionReplayImplementationSha256 = "'
    const unpinned = source.replace(declaration + revisionReplayImplementationSha256, declaration + "0".repeat(64))
    expect(createHash("sha256").update(unpinned).digest("hex")).toBe(revisionReplayImplementationSha256)
  })
})
