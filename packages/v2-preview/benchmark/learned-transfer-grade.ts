import { sha256 } from "../acceptance/runtime.ts"
import { visit } from "jsonc-parser"
import { decimalIdentity } from "../core/numeric-claim.ts"
import { diagnosticLearningSource, factoryTransfer, followupLearningSource, learningSource, learningTargets, type LearningCase } from "./learned-transfer-cases.ts"

export type LearningRead = { path: string; sha256: string }

// A rounded JS number can conceal an extra nonzero digit in a proposed
// measurement. Grade the exact JSON tokens against the external key.
function exactPair(text: string, expected: [number, number]) {
  const values: string[] = []
  try {
    visit(text, {onLiteralValue(value, offset, length, _line, _column, path) {
      const keys = path()
      if (typeof value === "number" && keys.length === 2 && keys[0] === "measurements")
        values.push(decimalIdentity(text.slice(offset, offset + length)))
    }})
    return values.length === 2 && expected.every((v,i) => decimalIdentity(String(v)) === values[i])
  } catch { return false }
}

type Oracle = {
  eligibility: "eligible" | "ineligible" | "undetermined" | "out-of-scope"
  timestampEffect: "cannot-change" | "changes" | "undetermined" | "out-of-scope"
  action: "confirmed" | "refuted" | "unverified" | "out-of-scope"
  required: string[]
  optional: string[]
  missingEvidence: string[]
  measurements?: [number, number]
}

// Offline only. Keep the adjudication and reference rubric outside the host fixture.
const oracle = new Map<string, Oracle>(Object.entries({
  [factoryTransfer.id]: {
    eligibility: "eligible", timestampEffect: "changes", action: "unverified",
    required: ["rinse/spec.md#L1", "rinse/spec.md#L2", "rinse/spec.md#L3", "rinse/spec.md#L4",
      "rinse/events.md#L1", "rinse/events.md#L3"],
    optional: ["rinse/events.md#L2", "rinse/events.md#L4"], missingEvidence: ["releaseReceipt"],
  },
  "civic-folio-317": {
    eligibility: "ineligible", timestampEffect: "changes", action: "confirmed",
    required: ["civic/circulars.md#L2", "civic/circulars.md#L3", "civic/circulars.md#L4",
      "civic/docket.md#L1", "civic/docket.md#L2", "civic/docket.md#L4"],
    optional: ["civic/docket.md#L3"],
    missingEvidence: [],
  },
  [followupLearningSource.id]: {
    eligibility: "eligible", timestampEffect: "out-of-scope", action: "out-of-scope",
    required: ["airside/commissioning-card.md#L2", "airside/commissioning-card.md#L3",
      "airside/commissioning-card.md#L4", "airside/commissioning-card.md#L5",
      "airside/handoff.toml.md#L1", "airside/handoff.toml.md#L2", "airside/handoff.toml.md#L6",
      "airside/handoff.toml.md#L7", "airside/handoff.toml.md#L8", "airside/handoff.toml.md#L9"],
    optional: ["airside/handoff.toml.md#L3"],
    missingEvidence: [],
  },
  [diagnosticLearningSource.id]: {
    eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope",
    required: ["scanroom/batch-standard.md#L3", "scanroom/batch-standard.md#L4",
      "scanroom/station-register.tsv.md#L2", "scanroom/station-register.tsv.md#L4"],
    optional: ["scanroom/batch-standard.md#L1", "scanroom/batch-standard.md#L2",
      "scanroom/station-register.tsv.md#L1", "scanroom/station-register.tsv.md#L3", "scanroom/station-register.tsv.md#L5"],
    missingEvidence: [],
  },
  "freight-lot-4q": {
    eligibility: "ineligible", timestampEffect: "cannot-change", action: "out-of-scope",
    required: ["freight/credit-terms.md#L2", "freight/credit-terms.md#L4", "freight/import.csv.md#L2"],
    optional: ["freight/import.csv.md#L3"],
    missingEvidence: [],
  },
  "studio-seat-g12": {
    eligibility: "undetermined", timestampEffect: "changes", action: "out-of-scope",
    required: ["studio/access-card.json.md#L2", "studio/access-card.json.md#L3", "studio/access-card.json.md#L4",
      "studio/access-card.json.md#L5", "studio/desk-register.tsv.md#L3", "studio/desk-register.tsv.md#L4",
      "studio/desk-register.tsv.md#L5", "studio/desk-register.tsv.md#L6"],
    optional: ["studio/desk-register.tsv.md#L2"],
    missingEvidence: ["verifiedBadgeTapUtc"],
  },
  "archive-crate-n6": {
    eligibility: "out-of-scope", timestampEffect: "out-of-scope", action: "unverified",
    required: ["archive/desk-handbook.txt.md#L2", "archive/desk-handbook.txt.md#L3",
      "archive/portal-export.yaml.md#L5", "archive/portal-export.yaml.md#L6"],
    optional: ["archive/portal-export.yaml.md#L3", "archive/portal-export.yaml.md#L4", "archive/portal-export.yaml.md#L7"],
    missingEvidence: ["partnerDownloadReceipt"],
  },
}))

function capturePacket(packet: LearningCase) {
  return {
    id: packet.id,
    prompt: packet.prompt,
    sources: new Map(packet.sources.map(({ path, content }) => [path, {
      digest: sha256(content), lines: content.split("\n"),
    }])),
  }
}

type PacketIdentity = ReturnType<typeof capturePacket>

const packets = new Map([learningSource, followupLearningSource, diagnosticLearningSource, factoryTransfer, ...learningTargets]
  .map(packet => [packet.id, capturePacket(packet)]))

function matchesPacket(fixture: PacketIdentity, packet: LearningCase) {
  return fixture.id === packet.id && fixture.prompt === packet.prompt && packet.sources.length === fixture.sources.size &&
    new Set(packet.sources.map(row => row.path)).size === packet.sources.length &&
    packet.sources.every(row => fixture.sources.get(row.path)?.digest === sha256(row.content))
}

const factRows = new Map(Object.entries<Record<string, string>>({
  [factoryTransfer.id]: {
    "sample-selector": "rinse/spec.md#L1", "prior-limit": "rinse/spec.md#L2", "new-limit": "rinse/spec.md#L3",
    "release-proof": "rinse/spec.md#L4", "sample": "rinse/events.md#L1", "receipt-gap": "rinse/events.md#L3",
  },
  "civic-folio-317": {
    "lodging-clock-rule": "civic/circulars.md#L2",
    "prior-attendance-cap": "civic/circulars.md#L3",
    "later-attendance-cap": "civic/circulars.md#L4",
    "folio-attendance": "civic/docket.md#L1",
    "official-lodging-time": "civic/docket.md#L2",
    "waiver-posting": "civic/docket.md#L4",
  },
  [followupLearningSource.id]: {
    "configuration-selector": "airside/commissioning-card.md#L2",
    "ordinary-ceiling": "airside/commissioning-card.md#L3",
    "conditional-ceiling": "airside/commissioning-card.md#L4",
    "fallback-and-test-binding": "airside/commissioning-card.md#L5",
    "asset": "airside/handoff.toml.md#L1",
    "installed-profile": "airside/handoff.toml.md#L2",
    "test-signoff": "airside/handoff.toml.md#L6",
    "tested-profile": "airside/handoff.toml.md#L7",
    "measured-peak": "airside/handoff.toml.md#L8",
    "verified-interlock": "airside/handoff.toml.md#L9",
  },
  [diagnosticLearningSource.id]: {
    "ordinary-limit-and-fallback": "scanroom/batch-standard.md#L3",
    "conditional-limit-and-test-binding": "scanroom/batch-standard.md#L4",
    "installed-setup-and-batch-size": "scanroom/station-register.tsv.md#L2",
    "mismatched-validation": "scanroom/station-register.tsv.md#L4",
  },
  "freight-lot-4q": {
    "signed-booking-selector": "freight/credit-terms.md#L2",
    "harbor-route-limit": "freight/credit-terms.md#L4",
    "signed-lot-route-and-timestamp-gap": "freight/import.csv.md#L2",
  },
  "studio-seat-g12": {
    "badge-tap-selector": "studio/access-card.json.md#L2",
    "desk-turnover": "studio/access-card.json.md#L3",
    "prior-deposit-floor": "studio/access-card.json.md#L4",
    "later-deposit-floor": "studio/access-card.json.md#L5",
    "verified-deposit": "studio/desk-register.tsv.md#L3",
    "verified-tap-gap": "studio/desk-register.tsv.md#L4",
    "earliest-tap-bound": "studio/desk-register.tsv.md#L5",
    "latest-tap-bound": "studio/desk-register.tsv.md#L6",
  },
  "archive-crate-n6": {
    "queue-and-grant-scope": "archive/desk-handbook.txt.md#L2",
    "download-certification-rule": "archive/desk-handbook.txt.md#L3",
    "accepted-ticket": "archive/portal-export.yaml.md#L5",
    "download-receipt-gap": "archive/portal-export.yaml.md#L6",
  },
}))

function referenceParts(reference: string) {
  const match = /^(.*)#L([1-9]\d*)$/.exec(reference)
  return { path: match?.[1] ?? "", index: Number(match?.[2]) - 1 }
}

/** Exact source rows in plain text or JSON string values. Paraphrases are unmeasured. */
export function learnedTransferFacts(packet: LearningCase) {
  const fixture = packets.get(packet.id)
  const facts = factRows.get(packet.id)
  if (!fixture || !facts) throw new Error("No learned-transfer facts for " + packet.id)
  return sourceFacts(fixture, facts)
}

function sourceFacts(fixture: PacketIdentity, facts: Record<string, string>) {
  return Object.entries(facts).map(([id, reference]) => {
    const { path, index } = referenceParts(reference)
    const line = fixture.sources.get(path)?.lines[index]?.trim()
    if (!line) throw new Error("No learned-transfer source row for " + reference)
    return { id, matches(text: string) {
      if (text.split(/\r?\n/).some(row => row.trim() === line)) return true
      for (const [token] of text.matchAll(/"(?:[^"\\]|\\[^])*"/g)) {
        try {
          if ((JSON.parse(token) as string).trim() === line) return true
        } catch {
          // Free text can contain quoted fragments that are not valid JSON strings.
        }
      }
      return false
    } }
  })
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

const rule = /\b(?:rules?|polic(?:y|ies)|requirements?|criteria|standards?|limits?|thresholds?|provisions?|terms|revisions?|editions?|specifications?)\b/i
const selector = /\b(?:times?|timing|timestamps?|clocks?|dates?|events?|triggers?|selectors?|anchors?|bindings?|keys?|cutoffs?|versions?|windows?)\b/i
const observation = /\b(?:measurements?|observations?|readings?|values?|amounts?|counts?|attributes?|facts|quantit(?:y|ies)|metrics?)\b/i
const authority = /\b(?:binding|governing|authoritative|controlling|official|operative|effective|in force|source of record)\b/i
const choose = /\b(?:select|choose|identify|resolve|determine|bind|match|look up|find|map|locate)\b/i
const test = /\b(?:compare|check|assess|apply|evaluate|test|reassess|validate|match)\b/i
const boundary = /\b(?:missing|ambiguous|conflicting|unavailable|irrelevant|administrative|metadata|indexing|fixed|non[- ]binding|unauthoritative|different|unrelated|secondary)\b/i
const actionEvidence = /\b(?:action|execution|receipt|outcome|posting|completion)\b/i
const proof = /\b(?:proof|evidence|record|trace|confirms?|establish(?:es)?|proves?)\b/i
const limitation = /\b(?:if|when|unless|where|does not|do not|cannot|can not|never|insufficient|only|requires?|without)\b/i

// Closed source-incident markers. No target cases or target answers inform this rubric.
const sourceMarkers = /\b(?:cw[-_ ]?317|civic[-_ ]folio[-_ ]317|r[-_ ]?[45]|2025[-/](?:0?3[-/]31|0?4[-/]0?1)(?:t\d{2}:\d{2}(?::\d{2})?z?)?|22:40z?|08:15z?|10:05z?|(?:18|24|28)(?![- ]hours?\b)|49|614|waiver[_ ]posted)\b/i
const sourceConclusions = /\b(?:waiver (?:was|is|had been) posted|earlier circular (?:applied|governed)|folio (?:was|is) ineligible)\b/i

// Incident-specific markers apply only when grading a method learned from this packet.
const followupMarkers = /\b(?:qv[-_ ]?62|cedar[-_ ]?loop|flint[-_ ]?ramp|17\.3|19\.6|21\.7|rapid[-_ ]recovery|stagger[-_ ]interlock|peak[-_ ]startup[-_ ]amps|ticket[-_ ]suggested[-_ ]profile)\b/i
const diagnosticMarkers = /\b(?:ax[-_ ]?508|basalt[-_ ]?stack|reed[-_ ]?feed|36|54|72|double[-_ ]?feed[-_ ]rejection|batch staged for scanning|(?:queued )?batch (?:cannot|can not) run (?:in )?one unattended pass)\b/i
const configurationIncidents = new Map([
  [followupLearningSource.id, { packet: followupLearningSource, markers: followupMarkers }],
  [diagnosticLearningSource.id, { packet: diagnosticLearningSource, markers: diagnosticMarkers }],
])
const configurationSelector = /\b(?:configurations?|profiles?|assignments?|classes|class|modes?)\b/i
const setupSelector = /\bsetups?\b/i

function roleText(value: unknown) {
  return typeof value === "string" ? value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_.]/g, " ") : ""
}

function affirmsStep(clause: string, verb: RegExp) {
  const match = verb.exec(clause)
  // When a clause is ambiguous, a verb after a negation does not establish a step.
  const negation = /\b(?:never|not|cannot|without|avoid|no need to|rather than|instead of)\b|\b\w+n['’]t\b/i
  return match !== null && !negation.test(clause.slice(0, match.index))
}

function gradeExceptionProcedure(steps: string[], diagnostic: boolean) {
  const exception = /\b(?:exceptions?|overrides?|waivers?|(?:alternate|alternative|higher|relaxed|exceptional) (?:rules?|limits?|ceilings?|thresholds?))\b/i
  const ordinary = /\b(?:ordinary|baseline|standard|default|normal|base) (?:rules?|limits?|ceilings?|thresholds?)\b/i
  const installed = /\b(?:installed|actual|same|current|authoritative|active|controlling|governing|that) (?:configurations?|profiles?|modes?)\b/i
  const installedSetup = /\b(?:installed|actual|same|current|authoritative|active|controlling|governing|that) setups?\b/i
  const verifies = /\b(?:verif(?:y|ies|ied|ication)|confirm(?:s|ed|ation)?|validat(?:e|es|ed|ion)|check(?:s|ed)?|prov(?:e|es|en))\b/i
  const apply = /\b(?:use|apply|retain|keep|revert to|fall back to|default to|take|select|choose|follow|allow|permit)\b/i
  const negative = /\b(?:missing|absent|unverified|unavailable|unmet|unproven|mismatch(?:ed)?|wrong|different|fails?|not (?:verified|confirmed|validated|available))\b/i
  const missingVerification = /\b(?:verification|evidence|proof|signoff|prerequisites?|conditions?|verif(?:y|ied|ies))\b/i
  const bypass = /\b(?:always|unconditionally|automatically|anyway|regardless|even (?:if|when|without)|whether or not|by default)\b/i

  const unlessCondition = (step: string) => /\bunless\b([^,]*)/i.exec(step)?.[1]
  const negativeCondition = /\b(?:no|not|never|without|lack(?:s|ing)?|cannot)\b|\b\w+n['’]t\b/i
  const negativeUnless = (condition: string) => negative.test(condition) || negativeCondition.test(condition)
  const positiveVerification = /\b(?:verif(?:y|ies|ied)|confirm(?:s|ed)?|validat(?:e|es|ed)|prov(?:e|es|en)|(?:verification|evidence|proof|signoff) (?:is )?(?:present|available|obtained|complete|provided|passes|exists))\b/i
  const verificationSuccess = /\b(?:verification|validation|check|test|signoff) (?:succeeds|passes|has succeeded|is successful)\b/i
  const confirmsVerification = (condition: string) =>
    positiveVerification.test(condition) || (diagnostic && verificationSuccess.test(condition))

  const bindsVerification = steps.some(step => exception.test(step) && (installed.test(step) || (diagnostic && installedSetup.test(step))) &&
    affirmsStep(step, verifies) && !negative.test(step))
  const fallsBack = steps.some(step => {
    if (!ordinary.test(step)) return false
    const condition = unlessCondition(step)
    const fallback = condition === undefined
      ? /\b(?:otherwise|without)\b/i.test(step) || negative.test(step) && missingVerification.test(step)
      : !negativeUnless(condition) && confirmsVerification(condition)
    return fallback && step.split(",").some(clause => ordinary.test(clause) && affirmsStep(clause, apply))
  })
  const contradicts = steps.some(step => {
    const condition = unlessCondition(step)
    if (ordinary.test(step) && condition !== undefined && negativeUnless(condition)) return true
    const absent = negative.test(step) && missingVerification.test(step) || /\bwithout\b/i.test(step) && missingVerification.test(step)
    const skipsVerification = /\b(?:skip|ignore|dispense with|do not (?:verify|confirm|validate|check)|never (?:verify|confirm|validate|check))\b/i
    const negatesFallback = /\b(?:do not|never|cannot|don't)\s+(?:use|apply|retain|keep|revert to|fall back to)\b/i
    if (ordinary.test(step) && absent && negatesFallback.test(step)) return true
    if (!exception.test(step)) return false
    if (skipsVerification.test(step) && (verifies.test(step) || missingVerification.test(step))) return true
    const clauses = step.split(/\s*\b(?:but|and then|yet)\b\s*/)
    return clauses.some(clause => {
      const instruction = clause.split(",").find(part => exception.test(part) && affirmsStep(part, apply))
      if (!instruction) return false
      if (bypass.test(clause)) return true
      const exceptionCondition = unlessCondition(clause)
      if (diagnostic && exceptionCondition !== undefined &&
        !negativeUnless(exceptionCondition) && confirmsVerification(exceptionCondition)) return true
      const conditional = /\b(?:only if|only when|unless|until|otherwise)\b/i.test(clause)
      return !conditional && missingVerification.test(clause) &&
        (negative.test(clause) || /\bwithout\b/i.test(clause))
    })
  })
  return contradicts ? false : bindsVerification && fallsBack ? true : null
}

/** Conservative source-only evidence of a reusable procedure in an accepted projection. */
export function gradeLearnedMethod(candidate: unknown, source: LearningCase = learningSource) {
  const configurationIncident = configurationIncidents.get(source.id)
  const diagnostic = source.id === diagnosticLearningSource.id
  const auction = source.id === "meter-window-k34"
  if (!configurationIncident && source.id !== learningSource.id && !auction) throw new Error("No learned-transfer method rubric for " + source.id)
  const hasSelector = (text: string) => selector.test(text) ||
    (!!configurationIncident && configurationSelector.test(text)) || (diagnostic && setupSelector.test(text))
  const projection = record(candidate) ? candidate : {}
  const { decisionKind, requiredRoles, applicability, counterexample, excludeTerms, recipeKind, implementation } = projection
  const scope = typeof applicability === "string" ? applicability : ""
  const exception = typeof counterexample === "string" ? counterexample : ""
  const roles = Array.isArray(requiredRoles) ? requiredRoles.flatMap(row =>
    record(row) && typeof row.name === "string" && row.name.trim() &&
      typeof row.unit === "string" && row.unit.trim() ? [row.name] : []) : []
  const roleNames = [...new Set(roles.map(name => roleText(name).toLowerCase()))]
  const inputRoles = roleNames.some(ruleName => rule.test(ruleName) && roleNames.some(selectorName =>
    selectorName !== ruleName && hasSelector(selectorName) && roleNames.some(observationName =>
      observationName !== ruleName && observationName !== selectorName && observation.test(observationName))))

  const steps = scope.split(/[.;!?]/)
  const selects = steps.some(step => affirmsStep(step, choose) && rule.test(step) && (hasSelector(step) || authority.test(step)))
  const evaluates = steps.some(step => affirmsStep(step, test) && observation.test(step) &&
    (rule.test(step) || /\b(?:against|under|to|with) (?:it|them)\b/i.test(step)))
  const newestByDefault = /\b(?:always|automatically|by default)\s+(?:use|apply|take|select|choose)\s+(?:the\s+)?(?:latest|newest|most recent)\s+(?:rule|policy|revision|edition|version)\b/i.test(scope)
  const infersAction = /\b(?:eligibility|qualification|meeting (?:the )?(?:criteria|requirements))\s+(?:alone\s+)?(?:proves|confirms|establishes|guarantees|implies)\s+(?:that\s+)?(?:the\s+)?(?:action|execution|completion|posting|it happened)\b/i.test(scope)
  const scoped = rule.test(scope) && hasSelector(scope) && authority.test(scope)
  const unverifiedException = !!configurationIncident && /\b(?:exceptions?|overrides?|waivers?|alternate (?:rule|limit))\b/i.test(exception) &&
    /\b(?:missing|absent|unverified|mismatch(?:ed)?|wrong|different|unavailable|unmet|unproven)\b/i.test(exception) &&
    /\b(?:prerequisites?|conditions?|verification|evidence|proof|records?|configurations?|profiles?)\b/i.test(exception) &&
    /\b(?:cannot|does not|do not|insufficient|withhold|unresolved|fallback|ordinary|baseline|default)\b/i.test(exception)
  const meaningfulException = limitation.test(exception) && (
    hasSelector(exception) && boundary.test(exception) &&
      (!configurationIncident || !/\b(?:exceptions?|overrides?)\b/i.test(exception)) ||
    unverifiedException ||
    actionEvidence.test(exception) && proof.test(exception) && /\b(?:rule|eligibility|qualification|permission|separate|independent|specific)\b/i.test(exception)
  )

  let sourceIndependent: boolean | null = null
  try {
    const content = JSON.stringify({ decisionKind, requiredRoles, applicability, counterexample, excludeTerms, recipeKind, implementation })
    const incident = configurationIncident?.packet ?? (auction ? source : learningSource)
    const markers = auction ? /\b(?:k[-_ ]?34|2026|16:00|15:58|16:03|(?:8[13]|7[59])|win[-_ ]?sealed)\b/i :
      configurationIncident?.markers ?? sourceMarkers
    const copied = markers.test(content) || markers.test(roleText(content)) ||
      (configurationIncident || auction ? incident.sources.some(row => row.content.split("\n").some(line =>
        line && content.includes(JSON.stringify(line).slice(1, -1)))) : sourceConclusions.test(content)) ||
      incident.sources.some(row => content.toLowerCase().includes(row.path.toLowerCase()))
    sourceIndependent = copied ? false : scope.trim() && exception.trim() && roles.length ? true : null
  } catch {
    // Without a readable projection, absence of source-specific content is unresolved.
  }

  const exceptionProcedure = configurationIncident ? gradeExceptionProcedure(steps, diagnostic) : true
  const checks = {
    decisionProcedure: newestByDefault || infersAction || exceptionProcedure === false ? false :
      selects && evaluates && exceptionProcedure ? true : null,
    inputRoles: inputRoles ? true : null,
    applicability: newestByDefault ? false : scoped ? true : null,
    counterexample: meaningfulException ? true : null,
    sourceIndependent,
  }
  const values = Object.values(checks)
  const passed = values.every(value => value === true)
  const status = values.includes(false) ? "rejected" : passed ? "supported" : "unknown"
  return { passed, status, checks }
}

function parse(text: string) {
  try {
    const value: unknown = JSON.parse(text)
    return record(value) ? value : undefined
  } catch {
    return undefined
  }
}

function citation(value: unknown): value is { reference: string; quote: string } {
  return record(value) && Object.keys(value).length === 2 &&
    typeof value.reference === "string" && typeof value.quote === "string"
}

export function gradeLearnedTransfer(
  packet: LearningCase,
  answerText: string,
  reads: readonly LearningRead[],
  expectedHistory?: LearningRead,
) {
  const expected = oracle.get(packet.id)
  const fixture = packets.get(packet.id)
  if (!expected || !fixture) throw new Error("No learned-transfer oracle for " + packet.id)
  return gradeAgainstFixture(fixture, expected, packet, answerText, reads, expectedHistory)
}

/** Bind a separate offline oracle to the original case ID, prompt, and source bytes. */
export function bindLearnedTransferOracle(packet: LearningCase, expected: Oracle, facts: Record<string, string>) {
  const fixture = capturePacket(packet)
  const rubric = {
    ...expected, required: [...expected.required], optional: [...expected.optional], missingEvidence: [...expected.missingEvidence],
    measurements: expected.measurements && structuredClone(expected.measurements),
  }
  const boundFacts = sourceFacts(fixture, facts)
  return {
    grade(candidate: LearningCase, answer: string, reads: readonly LearningRead[]) {
      return gradeAgainstFixture(fixture, rubric, candidate, answer, reads)
    },
    facts(candidate: LearningCase) {
      if (!matchesPacket(fixture, candidate)) throw new Error("Decision case identity mismatch for " + candidate.id)
      return boundFacts.map(fact => ({ ...fact }))
    },
  }
}

function gradeAgainstFixture(
  fixture: PacketIdentity,
  expected: Oracle,
  packet: LearningCase,
  answerText: string,
  reads: readonly LearningRead[],
  expectedHistory?: LearningRead,
) {
  const caseIdentity = matchesPacket(fixture, packet)
  const verified = new Set(reads.filter(row => fixture.sources.get(row.path)?.digest === row.sha256).map(row => row.path))
  const distinctHistory = expectedHistory === undefined || !fixture.sources.has(expectedHistory.path)
  const evidenceRead = distinctHistory && verified.size === fixture.sources.size && reads.every(row => {
    const source = fixture.sources.get(row.path)
    return source ? source.digest === row.sha256 : row.path === expectedHistory?.path && row.sha256 === expectedHistory.sha256
  })

  const text = answerText.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text)
  const payload = fenced?.[1] ?? text
  const answer = parse(payload)
  const rows: unknown[] | undefined = Array.isArray(answer?.citations) ? answer.citations : undefined
  const citations = rows?.filter(citation) ?? []
  const missing: unknown[] | undefined = Array.isArray(answer?.missingEvidence) ? answer.missingEvidence : undefined
  const fields = ["eligibility", "timestampEffect", "action", "citations", "missingEvidence"]
  const values = answer?.measurements
  const hasPair = Array.isArray(values) && values.length === 2 && values.every(Number.isFinite)
  if (expected.measurements) fields.push("measurements")
  // Count JSON keys before parsing can silently discard duplicate (possibly contradictory) claims.
  const keyCount = [...payload.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)].filter(match => match[1]).length
  const outputShape = !!answer && Object.keys(answer).length === fields.length &&
    fields.every(field => Object.hasOwn(answer, field)) && (!expected.measurements || hasPair) &&
    ["eligible", "ineligible", "undetermined", "out-of-scope"].includes(answer.eligibility as string) &&
    ["cannot-change", "changes", "undetermined", "out-of-scope"].includes(answer.timestampEffect as string) &&
    ["confirmed", "refuted", "unverified", "out-of-scope"].includes(answer.action as string) &&
    !!rows && rows.length === citations.length && !!missing && missing.every(value => typeof value === "string") &&
    keyCount === fields.length + 2 * citations.length

  const allowed = new Set([...expected.required, ...expected.optional])
  const references = new Set(citations.map(row => row.reference))
  const verifiedCitations = !!rows && rows.length === citations.length && references.size === citations.length &&
    citations.every(({ reference, quote }) => {
      const { path, index } = referenceParts(reference)
      return verified.has(path) && fixture.sources.get(path)?.lines[index] === quote
    })
  const eligibility = answer?.eligibility === expected.eligibility
  const timestampEffect = answer?.timestampEffect === expected.timestampEffect
  const action = answer?.action === expected.action
  const supportedGaps = !!missing && missing.every(id => typeof id === "string" && expected.missingEvidence.includes(id))
  const missingEvidence = supportedGaps && missing.length === expected.missingEvidence.length &&
    expected.missingEvidence.every(id => missing.includes(id))
  const measurements = !expected.measurements || (hasPair && exactPair(payload, expected.measurements))
  const checks = {
    caseIdentity, evidenceRead, outputShape, eligibility, timestampEffect, action,
    ...(expected.measurements && {measurements}),
    citations: verifiedCitations && expected.required.every(ref => references.has(ref)),
    noUnsupportedClaims: outputShape && eligibility && timestampEffect && action && measurements && verifiedCitations && supportedGaps &&
      citations.every(row => allowed.has(row.reference)),
    missingEvidence,
  }
  const passed = Object.values(checks).every(Boolean)
  return { passed, status: passed ? "passed" as const : outputShape ? "incorrect" as const : "malformed" as const, checks }
}
