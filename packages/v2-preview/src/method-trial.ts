import { z } from "zod"
import { sha256Json } from "../../../src/persistence.ts"
import { procedureDigestSchema } from "../core/procedure-pin.ts"
import { reviewSourceReference } from "./evidence-reads.ts"
import type { MethodProjection } from "./method-memory.ts"

// Trusted trial configuration. The owner cannot create a trial by saving a method.
// Each reference identifies a normalized metadata row, never a cached task answer.
const label = z.string().min(1).max(128).refine(value => value.trim() === value)
const role = z.strictObject({
  reference: z.string().max(385).refine(ref => !!reviewSourceReference(ref)?.rowId),
  name: label, identity: label, basis: label, join: label, clock: label, dependency: procedureDigestSchema,
})
export const methodTrialSchema = z.strictObject({
  version: z.literal(1), project: label, decisionKind: label,
  methodDigest: procedureDigestSchema, approvalSha256: procedureDigestSchema,
  policy: label, tool: z.string().regex(/^[\w-]{1,128}$/),
  roles: z.array(role).min(1).max(12),
}).refine(({ roles }) => new Set(roles.map(r => r.reference)).size === roles.length &&
  new Set(roles.map(r => r.name)).size === roles.length)
export type MethodTrial = z.infer<typeof methodTrialSchema>

const metadata = role.omit({ reference: true }).extend({
  id: label, decisionKind: label, policy: label, unit: label, counterexample: z.boolean(),
})
type Row = { reference: string; tool: string; kind: string; data: unknown }

export function applicability(trial: MethodTrial, method: MethodProjection, rows: readonly Row[]) {
  if (method.digest !== trial.methodDigest || method.decisionKind !== trial.decisionKind ||
      method.requiredRoles.length !== trial.roles.length) return "incompatible"
  const policies = new Set<string>()
  let missing = false, incompatible = false, stale = false
  for (const expected of trial.roles) {
    const required = method.requiredRoles.find(r => r.name === expected.name)
    if (!required) return "incompatible"
    const matches = rows.filter(row => row.reference === expected.reference && row.tool === trial.tool)
    if (matches.length > 1) return "conflict"
    const item = matches[0]
    const result = metadata.safeParse(item?.data)
    if (item?.kind !== "json-row" || !result.success ||
        result.data.id !== reviewSourceReference(expected.reference)?.rowId) {
      missing = true
      continue
    }
    const actual = result.data
    policies.add(actual.policy)
    stale ||= actual.dependency !== expected.dependency
    incompatible ||= actual.counterexample || actual.unit !== required.unit || actual.name !== required.name ||
      actual.identity !== expected.identity || actual.basis !== expected.basis || actual.join !== expected.join ||
      actual.clock !== expected.clock || actual.decisionKind !== method.decisionKind || actual.policy !== trial.policy
  }
  return policies.size > 1 ? "conflict" : stale ? "stale" : incompatible ? "incompatible" :
    missing ? "unknown" : "applicable"
}

export const trialRevision = (trial: MethodTrial) => sha256Json(methodTrialSchema.parse(trial))
