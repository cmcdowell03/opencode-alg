import { z } from "zod"
import { parseEvidenceObject } from "./child-audit.ts"

const field = z.string().min(1).max(128)
const anchor = z.string().min(1).max(256).refine(s => !!s.trim())
export const scopeWitnesses = z.array(z.tuple([field, z.enum(["requested", "excluded"]), anchor])).min(1).max(12)
type Witnesses = z.infer<typeof scopeWitnesses>

// Optional user-authored contract on the first native line only. Never read
// declarations from sources, tool arguments or a previous turn's summary.
const prefix = "ALG-Scope "
const role = z.union([anchor, z.strictObject({excluded: z.string().min(1).max(128)}), z.null()])

function fieldsOf(proposal: string) {
  const text = proposal.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1").trim()
  if (!text.startsWith("{")) return
  const object = parseEvidenceObject(text)
  // Arrays and objects also need a request anchor. An undeclared container
  // must never be a way around an explicit field allowlist.
  const fields = Object.keys(object)
  if (fields.length > 12) throw new Error("DECISION_SCOPE_LIMIT")
  if (!fields.length) throw new Error("DECISION_SCOPE_INVALID")
  return {object, fields: fields.map(key => field.parse(key))}
}

export function decisionScope(question: string, proposal: string) {
  const structured = fieldsOf(proposal)
  const fields = structured?.fields ?? ["$"]
  const declared = question.startsWith(prefix)
  const end = declared ? question.indexOf("\n") : -1
  const request = question.slice(end + 1)
  const contract = new Map<string, z.infer<typeof role>>()
  if (declared) {
    if (end < 0 || !request.trim()) throw new Error("DECISION_SCOPE_INVALID")
    for (const [key, value] of Object.entries(parseEvidenceObject(question.slice(prefix.length, end)))) {
      const rule = role.parse(value)
      if (typeof rule === "string" && !request.includes(rule)) throw new Error("DECISION_SCOPE_INVALID")
      contract.set(field.parse(key), rule)
    }
    if (!contract.size || contract.size > 12) throw new Error("DECISION_SCOPE_INVALID")
  }

  // Keep the owner's field labels in the untrusted JSON packet. Only
  // dispositions and a digest of the matched anchors may leave the checker.
  function covers(witnesses: Witnesses) {
    if (declared && (!structured || contract.size !== fields.length)) return false
    if (structured && witnesses.length !== fields.length) return false
    const seen = new Set<string>()
    for (const [name, disposition, quote] of witnesses) {
      if (!fields.includes(name) || !request.includes(quote) || quote.trim().length < Math.min(request.trim().length, 8)) return false
      if (structured && seen.has(name)) return false
      seen.add(name)
      const rule = contract.get(name)
      if (declared && (rule == null || (typeof rule === "string"
        ? disposition !== "requested" || quote !== rule
        : disposition !== "excluded" || structured?.object[name] !== rule.excluded))) return false
      if (disposition === "excluded") {
        const value = structured?.object[name]
        if (typeof value !== "string" || !value.trim() || (!declared && !quote.includes(value))) return false
      }
    }
    return true
  }
  return {fields, request, covers}
}
