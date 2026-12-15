/** Worker report contract. Capture is part of the output, not a voluntary save. */

export const LESSON_KINDS = ["method", "gotcha", "skill_gap", "environment"] as const
export type LessonKind = typeof LESSON_KINDS[number]
export const CONFIDENCE = ["high", "medium", "low"] as const
export const VERDICTS = ["pass", "fail", "inconclusive"] as const
export type VerdictResult = typeof VERDICTS[number]

export type Finding = { claim: string; evidence: string[]; confidence: typeof CONFIDENCE[number] }
export type Lesson = { kind: LessonKind; text: string; applies_to?: string }
export type Verdict = { result: VerdictResult; failures: string[] }
/** Numbers a worker reports for the host to combine: a flat map, or one level of named groups. */
export type Data = { [key: string]: number | { [key: string]: number } }
export type Report = {
  summary: string
  answer?: string
  data?: Data
  findings: Finding[]
  open_questions: string[]
  lessons: Lesson[]
  skills_used: string[]
  verdict?: Verdict
}

export const LIMITS = {
  summary: 600, answer: 1200, findings: 12, claim: 400, evidence: 8, evidenceRef: 200,
  questions: 6, question: 300, lessons: 5, lesson: 400, appliesTo: 80, skills: 8, skill: 128,
  failures: 8, failure: 400, dataKeys: 64, dataInner: 32, dataKey: 48,
} as const

export const REPORT_SHAPE = JSON.stringify({
  summary: "what you did and concluded, at most 600 characters",
  answer: "direct answer to the task question, if it has one",
  findings: [{ claim: "one checked fact", evidence: ["path:line, tool(args) or URL"], confidence: "high|medium|low" }],
  open_questions: ["what remains unknown"],
  lessons: [{ kind: "method|gotcha|skill_gap|environment", text: "one reusable rule for a future worker, in one sentence", applies_to: "kind of task" }],
  skills_used: ["skill IDs you relied on"],
})

const VERDICT_SHAPE = JSON.stringify({ result: "pass|fail|inconclusive", failures: ["each specific problem found"] })

const DATA_SHAPE = JSON.stringify({ errors: 3, by_region: { east: 2, west: 1 } })
export const DATA_REQUIRED = "This task needs \"data\": a JSON object of numbers with the keys the task names."

export function reportInstructions(kind: "worker" | "checker", options: { data?: boolean } = {}): string {
  return [
    "Finish with exactly one JSON report in a ```json fenced block and nothing after it. Shape:",
    REPORT_SHAPE,
    ...(kind === "checker" ? ["Include \"verdict\": " + VERDICT_SHAPE + ". Use fail only for specific, evidenced problems."] : []),
    ...(options.data ? ["Also include \"data\": the numbers the task asks for, as a JSON object of numbers with exactly the keys the task names",
      "(one level of named groups is allowed), for example " + DATA_SHAPE + ". Report only your own slice: the host adds the slices together,",
      "so a number left out of data is lost. Give 0 for a key that has nothing to count."] : []),
    "Record a lesson only when it would help a future worker on a similar task: a method that worked, a gotcha,",
    "a skill you were missing, or a fact about this environment. Each lesson is one rule in one sentence of at most",
    "25 words: write two lessons rather than join two rules, and leave out what your task already told you.",
    "Use [] when there is nothing reusable.",
  ].join("\n")
}

const clip = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\s+/g, " ").trim()
  if (!text) return undefined
  return text.length > max ? text.slice(0, max - 1) + "…" : text
}

const strings = (value: unknown, count: number, max: number): string[] =>
  Array.isArray(value) ? value.flatMap(item => clip(item, max) ?? []).slice(0, count) : []

/** Find the last fenced JSON block, or else the last balanced top-level object. */
export function lastJsonObject(text: string): string | undefined {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)]
  for (let i = fences.length - 1; i >= 0; i--) {
    const body = fences[i]![1]!.trim()
    if (body.startsWith("{")) return body
  }
  // Scan backwards for a closing brace and its matching opener, respecting strings.
  for (let end = text.lastIndexOf("}"); end >= 0; end = text.lastIndexOf("}", end - 1)) {
    let depth = 0
    let inString = false
    for (let i = end; i >= 0; i--) {
      const ch = text[i]!
      if (inString) {
        if (ch === "\"" && !escaped(text, i)) inString = false
        continue
      }
      if (ch === "\"") inString = true
      else if (ch === "}") depth++
      else if (ch === "{" && --depth === 0) {
        const candidate = text.slice(i, end + 1)
        try { JSON.parse(candidate); return candidate } catch { break }
      }
    }
  }
  return undefined
}

function escaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++
  return slashes % 2 === 1
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])
const dataKey = (key: string) => {
  const text = key.replace(/\s+/g, " ").trim().slice(0, LIMITS.dataKey)
  return text && !UNSAFE_KEYS.has(text) ? text : undefined
}
const dataNumber = (value: unknown) =>
  typeof value === "number" ? (Number.isFinite(value) ? value : undefined)
    : typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : undefined

/** Keep finite numbers under bounded keys; anything else is dropped. */
export function parseData(value: unknown): Data | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const out: Data = {}
  for (const [rawKey, raw] of Object.entries(value)) {
    if (Object.keys(out).length >= LIMITS.dataKeys) break
    const key = dataKey(rawKey)
    if (!key) continue
    const direct = dataNumber(raw)
    if (direct !== undefined) { out[key] = direct; continue }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
    const inner: Record<string, number> = {}
    for (const [rawInner, innerValue] of Object.entries(raw).slice(0, LIMITS.dataInner)) {
      const innerKey = dataKey(rawInner)
      const number = dataNumber(innerValue)
      if (innerKey && number !== undefined) inner[innerKey] = number
    }
    if (Object.keys(inner).length) out[key] = inner
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Add reports' numbers key by key. A key that is a number in one report and a group in another is a conflict.
 * `uneven` names the keys only some reports gave: a sign that workers did not use the same keys.
 */
export function sumData(rows: readonly Data[]): { totals: Data; conflicts: string[]; uneven: string[] } {
  const totals: Data = {}
  const conflicts = new Set<string>()
  const seen = new Map<string, number>()
  for (const row of rows) for (const [key, value] of Object.entries(row)) {
    seen.set(key, (seen.get(key) ?? 0) + 1)
    const current = totals[key]
    if (typeof value === "number") {
      if (current === undefined) totals[key] = value
      else if (typeof current === "number") totals[key] = current + value
      else conflicts.add(key)
      continue
    }
    if (current === undefined) totals[key] = { ...value }
    else if (typeof current === "number") conflicts.add(key)
    else for (const [inner, number] of Object.entries(value)) current[inner] = (current[inner] ?? 0) + number
  }
  return { totals, conflicts: [...conflicts], uneven: [...seen].filter(([, count]) => count < rows.length).map(([key]) => key) }
}

export type ParsedReport = { ok: true; report: Report } | { ok: false; error: string }

/** Parse and normalize. Over-long values are clipped; only missing structure is an error. */
export function parseReport(text: string, kind: "worker" | "checker"): ParsedReport {
  const json = lastJsonObject(text)
  if (!json) return { ok: false, error: "No JSON report object was found at the end of your reply." }
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return { ok: false, error: "The report is not valid JSON." } }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The report must be a JSON object." }
  const value = raw as Record<string, unknown>
  const summary = clip(value.summary, LIMITS.summary)
  if (!summary) return { ok: false, error: "The report needs a non-empty \"summary\" string." }
  const findings: Finding[] = Array.isArray(value.findings) ? value.findings.flatMap(item => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const claim = clip(row.claim, LIMITS.claim)
    if (!claim) return []
    const confidence = CONFIDENCE.includes(row.confidence as never) ? row.confidence as Finding["confidence"] : "medium"
    return [{ claim, evidence: strings(row.evidence, LIMITS.evidence, LIMITS.evidenceRef), confidence }]
  }).slice(0, LIMITS.findings) : []
  const lessons: Lesson[] = Array.isArray(value.lessons) ? value.lessons.flatMap(item => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const text = clip(row.text, LIMITS.lesson)
    if (!text || !LESSON_KINDS.includes(row.kind as never)) return []
    const applies = clip(row.applies_to, LIMITS.appliesTo)
    return [{ kind: row.kind as LessonKind, text, ...(applies ? { applies_to: applies } : {}) }]
  }).slice(0, LIMITS.lessons) : []
  const answer = clip(typeof value.answer === "string" ? value.answer : value.answer === undefined ? undefined : JSON.stringify(value.answer), LIMITS.answer)
  const data = parseData(value.data)
  const report: Report = {
    summary,
    ...(answer ? { answer } : {}),
    ...(data ? { data } : {}),
    findings,
    open_questions: strings(value.open_questions, LIMITS.questions, LIMITS.question),
    lessons,
    skills_used: strings(value.skills_used, LIMITS.skills, LIMITS.skill),
  }
  if (kind === "checker") {
    const verdict = value.verdict as Record<string, unknown> | undefined
    if (!verdict || typeof verdict !== "object" || !VERDICTS.includes(verdict.result as never)) {
      return { ok: false, error: "A checker report needs \"verdict\": {\"result\": \"pass|fail|inconclusive\", \"failures\": [...]}." }
    }
    const failures = strings(verdict.failures, LIMITS.failures, LIMITS.failure)
    if (verdict.result === "fail" && failures.length === 0) {
      return { ok: false, error: "A fail verdict must list at least one specific failure." }
    }
    report.verdict = { result: verdict.result as VerdictResult, failures }
  }
  return { ok: true, report }
}

/**
 * Which of `count` listed notes a worker's reply confirms: entries that name a listed note and say how the worker's own
 * work showed it. A malformed reply confirms none.
 */
export function parseConfirms(text: string, count: number): number[] {
  const json = lastJsonObject(text)
  if (!json) return []
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return [] }
  const list = raw && typeof raw === "object" && Array.isArray((raw as { confirms?: unknown }).confirms) ? (raw as { confirms: unknown[] }).confirms : []
  const found = new Set<number>()
  for (const item of list.slice(0, count)) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const note = typeof row.note === "string" ? /^\s*n?(\d+)\s*$/i.exec(row.note) : null
    const because = typeof row.because === "string" ? row.because.trim() : ""
    if (!note || because.length < 8) continue
    const index = Number(note[1]) - 1
    if (index >= 0 && index < count) found.add(index)
  }
  return [...found].sort((a, b) => a - b)
}

export function repairPrompt(error: string, kind: "worker" | "checker", options: { data?: boolean } = {}): string {
  return [
    "Your final report could not be accepted: " + error,
    "Do not redo the work. Reply with only the corrected report.",
    reportInstructions(kind, options),
  ].join("\n")
}

/** Normalize an answer for agreement checks: case, whitespace and trailing punctuation. */
export function normalizedAnswer(answer: string | undefined): string | undefined {
  if (!answer) return undefined
  return answer.toLowerCase().replace(/[\s"'`]+/g, " ").replace(/[.;,:!]+(\s|$)/g, "$1").trim()
}
