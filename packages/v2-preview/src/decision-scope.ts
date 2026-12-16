import { z } from "zod"
import { parseEvidenceObject } from "./child-audit.ts"

const field = z.string().min(1).max(128)
const anchor = z.string().min(1).max(256).refine(s => !!s.trim())
const clause = z.number().int().positive().max(128)
export const scopeWitnesses = z.array(z.union([clause, z.strictObject({excluded: clause})])).min(1).max(12)
export const scopeFault = z.enum(["missing", "unexpected", "count", "reference", "contract", "placeholder"])
type Witnesses = z.infer<typeof scopeWitnesses>

// Optional user-authored contract on the first native line only. Never read
// declarations from sources, tool arguments or a previous turn's summary.
const prefix = "ALG-Scope "
const role = z.union([anchor, z.strictObject({excluded: z.string().min(1).max(128)}), z.null()])

export function proposalText(proposal: string) {
  return proposal.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1").trim()
}

function fieldsOf(proposal: string) {
  const text = proposalText(proposal)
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
      contract.set(field.parse(key), rule)
    }
    if (!contract.size || contract.size > 12) throw new Error("DECISION_SCOPE_INVALID")
  }

  // Split for addressing only. Preserve all whitespace and never derive
  // permissions, questions or answers by interpreting punctuation.
  const pieces = request.split(/(?<=\n)|(?<=[?!;.])(?=\s)/u)
  const clauses: Record<number, string> = {}
  let count = 0, space = ""
  for (const piece of pieces) {
    if (!piece.trim()) { space += piece; continue }
    if (++count > 128) throw new Error("DECISION_SCOPE_LIMIT")
    clauses[count] = space + piece
    space = ""
  }
  if (!count) throw new Error("DECISION_SCOPE_INVALID")
  clauses[count] = clauses[count]! + space
  for (const rule of contract.values()) {
    if (typeof rule === "string" && !Object.values(clauses).some(text => text.includes(rule)))
      throw new Error("DECISION_SCOPE_INVALID")
  }
  const header = declared ? question.slice(0, end + 1) : undefined

  function fault(witnesses: Witnesses): z.infer<typeof scopeFault> | undefined {
    if (declared && (!structured || contract.size !== fields.length)) return "contract"
    if (structured && witnesses.length !== fields.length) return "count"
    for (const [i, witness] of witnesses.entries()) {
      const name = structured ? fields[i]! : "$"
      const excluded = typeof witness !== "number"
      const quote = clauses[excluded ? witness.excluded : witness]
      if (!quote) return "reference"
      const rule = contract.get(name)
      if (declared && (rule == null || (typeof rule === "string"
        ? excluded || !quote.includes(rule)
        : !excluded || structured?.object[name] !== rule.excluded))) return "contract"
      if (excluded) {
        const value = structured?.object[name]
        if (typeof value !== "string" || !value.trim() || (!declared && !quote.includes(value))) return "placeholder"
      }
    }
  }
  return {fields, request, clauses, header, fault, covers: (witnesses: Witnesses) => !fault(witnesses)}
}
