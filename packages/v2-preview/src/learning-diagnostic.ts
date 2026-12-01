// Fixed description suffix. Evidence values never enter the tool's instructions.
export const learningRequestHint = "You have verified source evidence. If it supports a useful finding, use record_finding with its references. After a supported finding, method_save can preserve a reusable method. You may also answer directly."

const commonOpportunityOmissionReasons = [
  "inactive_decision",
  "missing_decision_revision",
  "no_native_prompt",
  "receipt_scan_limit",
  "no_current_assistant",
  "already_claimed",
  "can_save",
  "no_support",
  "offer_too_large",
  "claim_conflict",
  "decision_changed",
] as const

const routedOpportunityOmissionReasons = ["routed_cut", "finding_hidden"] as const

export type OpportunityOmissionReason = typeof commonOpportunityOmissionReasons[number]
  | typeof routedOpportunityOmissionReasons[number]

const evaluatingReasons = [
  "methods_disabled",
  "base_too_large",
  "check_unavailable",
  "offered",
  ...commonOpportunityOmissionReasons,
] as const

export const learningReasons = Object.freeze([
  ...evaluatingReasons,
  ...routedOpportunityOmissionReasons,
  "status_variant",
  "no_investigation",
] as const)

export const learningVariants = Object.freeze([
  "create",
  "uninitialized",
  "routed_plain",
  "routed_snapshot",
  "routed_finding",
  "routed_synthesis",
  "graph_plain",
  "graph_snapshot",
  "detailed",
  "evidence",
  "legacy",
] as const)

export type LearningReason = typeof learningReasons[number]
export type LearningVariant = typeof learningVariants[number]
export type LearningDiagnostic = { variant: LearningVariant; reason: LearningReason }

const reasonsByVariant = {
  create: [...evaluatingReasons, "routed_cut"],
  uninitialized: ["no_investigation"],
  routed_plain: [...evaluatingReasons, ...routedOpportunityOmissionReasons],
  routed_snapshot: ["status_variant"],
  routed_finding: ["status_variant"],
  routed_synthesis: ["status_variant"],
  graph_plain: evaluatingReasons,
  graph_snapshot: ["status_variant"],
  detailed: ["status_variant"],
  evidence: ["status_variant"],
  legacy: ["status_variant"],
} as const satisfies Record<LearningVariant, readonly LearningReason[]>

export function parseLearningDiagnostic(value: unknown): LearningDiagnostic | undefined {
  if (typeof value !== "object" || value === null) return
  try {
    if (Array.isArray(value)) return
    const variantValue: unknown = Object.getOwnPropertyDescriptor(value, "variant")?.value
    const reasonValue: unknown = Object.getOwnPropertyDescriptor(value, "reason")?.value
    const variant = learningVariants.find(candidate => candidate === variantValue)
    if (variant === undefined) return
    const reason = reasonsByVariant[variant].find(candidate => candidate === reasonValue)
    if (reason !== undefined) return { variant, reason }
  } catch {
    return undefined
  }
}
