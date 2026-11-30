import { sha256 } from "../acceptance/runtime.ts"
import { learningSource, learningTargets, type LearningCase } from "./learned-transfer-cases.ts"

export type LearningRead = { path: string; sha256: string }

type Oracle = {
  eligibility: "ineligible" | "undetermined" | "out-of-scope"
  timestampEffect: "cannot-change" | "changes" | "out-of-scope"
  action: "confirmed" | "unverified" | "out-of-scope"
  required: string[]
  optional: string[]
  missingEvidence: string[]
}

// Offline only. Keep the adjudication and reference rubric outside the host fixture.
const oracle = new Map<string, Oracle>(Object.entries({
  "civic-folio-317": {
    eligibility: "ineligible", timestampEffect: "changes", action: "confirmed",
    required: ["civic/circulars.md#L2", "civic/circulars.md#L3", "civic/circulars.md#L4",
      "civic/docket.md#L1", "civic/docket.md#L2", "civic/docket.md#L4"],
    optional: ["civic/docket.md#L3"],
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

const packets = new Map([learningSource, ...learningTargets].map(packet => [packet.id, {
  prompt: packet.prompt,
  sources: new Map(packet.sources.map(({ path, content }) => [path, {
    digest: sha256(content), lines: content.split("\n"),
  }])),
}]))

const factRows = new Map(Object.entries<Record<string, string>>({
  "civic-folio-317": {
    "lodging-clock-rule": "civic/circulars.md#L2",
    "prior-attendance-cap": "civic/circulars.md#L3",
    "later-attendance-cap": "civic/circulars.md#L4",
    "folio-attendance": "civic/docket.md#L1",
    "official-lodging-time": "civic/docket.md#L2",
    "waiver-posting": "civic/docket.md#L4",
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

function roleText(value: unknown) {
  return typeof value === "string" ? value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_.]/g, " ") : ""
}

function affirmsStep(clause: string, verb: RegExp) {
  const match = verb.exec(clause)
  // When a clause is ambiguous, a verb after a negation does not establish a step.
  const negation = /\b(?:never|not|cannot|without|avoid|no need to|rather than|instead of)\b|\b\w+n['’]t\b/i
  return match !== null && !negation.test(clause.slice(0, match.index))
}

/** Conservative source-only evidence of a reusable procedure in an accepted projection. */
export function gradeLearnedMethod(candidate: unknown) {
  const projection = record(candidate) ? candidate : {}
  const { decisionKind, requiredRoles, applicability, counterexample, excludeTerms, recipeKind, implementation } = projection
  const scope = typeof applicability === "string" ? applicability : ""
  const exception = typeof counterexample === "string" ? counterexample : ""
  const roles = Array.isArray(requiredRoles) ? requiredRoles.flatMap(row =>
    record(row) && typeof row.name === "string" && row.name.trim() &&
      typeof row.unit === "string" && row.unit.trim() ? [row.name] : []) : []
  const roleNames = [...new Set(roles.map(name => roleText(name).toLowerCase()))]
  const inputRoles = roleNames.some(ruleName => rule.test(ruleName) && roleNames.some(selectorName =>
    selectorName !== ruleName && selector.test(selectorName) && roleNames.some(observationName =>
      observationName !== ruleName && observationName !== selectorName && observation.test(observationName))))

  const steps = scope.split(/[.;!?]/)
  const selects = steps.some(step => affirmsStep(step, choose) && rule.test(step) && (selector.test(step) || authority.test(step)))
  const evaluates = steps.some(step => affirmsStep(step, test) && observation.test(step) &&
    (rule.test(step) || /\b(?:against|under|to|with) (?:it|them)\b/i.test(step)))
  const newestByDefault = /\b(?:always|automatically|by default)\s+(?:use|apply|take|select|choose)\s+(?:the\s+)?(?:latest|newest|most recent)\s+(?:rule|policy|revision|edition|version)\b/i.test(scope)
  const infersAction = /\b(?:eligibility|qualification|meeting (?:the )?(?:criteria|requirements))\s+(?:alone\s+)?(?:proves|confirms|establishes|guarantees|implies)\s+(?:that\s+)?(?:the\s+)?(?:action|execution|completion|posting|it happened)\b/i.test(scope)
  const scoped = rule.test(scope) && selector.test(scope) && authority.test(scope)
  const meaningfulException = limitation.test(exception) && (
    selector.test(exception) && boundary.test(exception) ||
    actionEvidence.test(exception) && proof.test(exception) && /\b(?:rule|eligibility|qualification|permission|separate|independent|specific)\b/i.test(exception)
  )

  let sourceIndependent: boolean | null = null
  try {
    const content = JSON.stringify({ decisionKind, requiredRoles, applicability, counterexample, excludeTerms, recipeKind, implementation })
    const paths = learningSource.sources.map(source => source.path.toLowerCase())
    const copied = sourceMarkers.test(content) || sourceMarkers.test(roleText(content)) || sourceConclusions.test(content) ||
      paths.some(path => content.toLowerCase().includes(path))
    sourceIndependent = copied ? false : scope.trim() && exception.trim() && roles.length ? true : null
  } catch {
    // Without a readable projection, absence of source-specific content is unresolved.
  }

  const checks = {
    decisionProcedure: newestByDefault || infersAction ? false : selects && evaluates ? true : null,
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

  const caseIdentity = fixture.prompt === packet.prompt && packet.sources.length === fixture.sources.size &&
    new Set(packet.sources.map(row => row.path)).size === packet.sources.length &&
    packet.sources.every(row => fixture.sources.get(row.path)?.digest === sha256(row.content))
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
  // Count JSON keys before parsing can silently discard duplicate (possibly contradictory) claims.
  const keyCount = [...payload.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)].filter(match => match[1]).length
  const outputShape = !!answer && Object.keys(answer).length === fields.length &&
    fields.every(field => Object.hasOwn(answer, field)) &&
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
  const checks = {
    caseIdentity, evidenceRead, outputShape, eligibility, timestampEffect, action,
    citations: verifiedCitations && expected.required.every(ref => references.has(ref)),
    noUnsupportedClaims: outputShape && eligibility && timestampEffect && action && verifiedCitations && supportedGaps &&
      citations.every(row => allowed.has(row.reference)),
    missingEvidence,
  }
  const passed = Object.values(checks).every(Boolean)
  return { passed, status: passed ? "passed" as const : outputShape ? "incorrect" as const : "malformed" as const, checks }
}
