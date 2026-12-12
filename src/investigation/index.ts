import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { z } from "zod"
import { acquireFilesystemMutex, acquireFilesystemMutexAsync } from "../filesystem-mutex.ts"
import { canonicalJson } from "../persistence.ts"
import { atomicWriteFile, ensureDir, runContainedPath } from "../store.ts"

const MAX_WORK = 2_000
const MAX_ATTACHMENTS = 32
const MAX_HISTORY = 256
const MAX_METADATA_BYTES = 16_384
const MAX_BUDGET = 1_000_000_000
const MAX_LEDGER_BYTES = 32 * 1024 * 1024
const MAX_SNAPSHOT_BYTES = 2_000_000
// The result schema permits ~85 KiB of version references, coverage and metadata.
const TERMINAL_RECEIPT_RESERVE_BYTES = 100_000
const DEFAULT_MAX_ADMISSIONS = 100
export const MAX_CONCURRENT_EXPENSIVE_JOBS = 2

// API amounts retain their existing units; arithmetic uses exact millionths.
// Reject unsupported precision before reserving anything. Never compare float sums.
const COST_SCALE = 1_000_000
export function investigationCostUnits(value: number): number {
  const scaled = value * COST_SCALE, units = Math.round(scaled)
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(units) ||
    Math.abs(scaled - units) > Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4)
    throw new Error("investigation cost requires nonnegative safe millionth units")
  return units
}
// Service billing may have finer precision than reservation units. Preserve its
// raw amount on the work receipt and conservatively round only the charged ledger.
function settledCost(value: number): number {
  const scaled = value * COST_SCALE, nearest = Math.round(scaled)
  const units = Math.abs(scaled - nearest) <= Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4
    ? nearest : Math.ceil(scaled)
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(units))
    throw new Error("reported investigation cost exceeds safe accounting units")
  return units / COST_SCALE
}
const CostSchema = z.number().finite().nonnegative().refine((value) => {
  try { investigationCostUnits(value); return true } catch { return false }
}, "cost requires safe millionth units")
function sumCost(...amounts: number[]): number {
  const units = amounts.reduce((sum, value) => sum + investigationCostUnits(value), 0)
  if (!Number.isSafeInteger(units)) throw new Error("investigation cost total exceeds safe units")
  return units / COST_SCALE
}
export class InvestigationTransportError extends Error {
  constructor(readonly code: "profile_expired" | "credential_unavailable" | "operation_not_allowed" |
    "request_invalid" | "qualification_failed" | "remote_outcome_unknown" | "response_invalid",
    readonly submission: "not_submitted" | "possibly_submitted") {
    super(`MCP operation unavailable: ${code}`)
  }
}

export const InvestigationStatusSchema = z.enum([
  "reserved", "submitting", "running", "result_recorded", "reusable", "failed_known",
  "outcome_unknown", "cancel_requested", "stale", "abandoned",
])
export type InvestigationStatus = z.infer<typeof InvestigationStatusSchema>

function hasCredentialMaterial(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasCredentialMaterial)
  if (!value || typeof value !== "object") return typeof value === "string" &&
    /\bBearer\s+\S+|(?:access[_-]?token|api[_-]?key|client[_-]?secret|password|credential)=\S+/i.test(value)
  return Object.entries(value).some(([key, child]) =>
    /(?:password|secret|credential|authorization|access[_-]?token|api[_-]?key)/i.test(key) || hasCredentialMaterial(child))
}
const JsonObjectSchema = z.record(z.string().max(128), z.unknown()).refine((v) =>
  Buffer.byteLength(JSON.stringify(v)) <= MAX_METADATA_BYTES, "metadata too large")
  .refine((v) => !hasCredentialMaterial(v), "credential material cannot be persisted")

export const InvestigationResultSchema = z.object({
  manifest_ref: z.string().min(1).max(2_048).refine((v) => !hasCredentialMaterial(v)),
  digest: z.string().regex(/^[a-f0-9]{64}$/i),
  source_versions: z.array(z.string().max(512)).max(128).refine((v) => !hasCredentialMaterial(v)),
  coverage: JsonObjectSchema,
  observed_at: z.string().datetime({ offset: true }),
  expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  access_scope: z.string().min(1).max(512).refine((v) => !hasCredentialMaterial(v)),
}).strict()
export type InvestigationResult = z.infer<typeof InvestigationResultSchema>
export const InvestigationResultPageSchema = z.object({
  manifest_ref: z.string().min(1).max(2048), digest: z.string().regex(/^[a-f0-9]{64}$/i),
  access_scope: z.string().min(1).max(512), cursor: z.string().max(1024).nullable(),
  next_cursor: z.string().max(1024).nullable(), rows: z.array(JsonObjectSchema).max(100),
  coverage: JsonObjectSchema,
}).strict().refine((value) => Buffer.byteLength(JSON.stringify(value)) <= 16_384 && !hasCredentialMaterial(value),
  "result page exceeds safe bounded content")
export type InvestigationResultPage = z.infer<typeof InvestigationResultPageSchema>

export const InvestigationWorkInputSchema = z.object({
  operation: z.string().min(1).max(128),
  recipe_version: z.string().min(1).max(128),
  parameters: JsonObjectSchema,
  cohort: z.string().max(512).optional(),
  as_of: z.string().max(128).optional(),
  source_dependencies: z.array(z.string().max(512)).max(128).refine((v) => !hasCredentialMaterial(v)).default([]),
  preprocessing_revision: z.string().max(128).optional(),
  purpose: z.enum(["analysis", "independent_verification", "refresh", "recomputation"]).default("analysis"),
  generation: z.number().int().nonnegative().default(0),
  reserved_cost: CostSchema.refine((value) => value <= MAX_BUDGET),
  query: JsonObjectSchema,
}).strict()
export type InvestigationWorkInput = z.input<typeof InvestigationWorkInputSchema>

export interface InvestigationScope {
  project_directory: string
  project_id: string
  owner_id: string
  run_id: string
}
export interface InvestigationReference { schema_version: 1; project_id: string; owner_id: string; run_id: string }
export interface InvestigationHypothesis {
  id: string; statement: string; status: "active" | "supported" | "refuted" | "unresolved"
  evidence_refs: string[]; updated_at: string
}
export interface EngineerContribution {
  id: string; engineer_ref: string; statement: string; scope: string; source_ref?: string
  classification: "reported_knowledge"; received_at: string
}
export interface InvestigationCheckpoint {
  objective: string; scope: Record<string, unknown>; hypotheses: InvestigationHypothesis[]
  contradictions: string[]; completed_tests: string[]; coverage: Record<string, unknown>
  next_action: string; evidence_refs: string[]; engineer_contributions: EngineerContribution[]
  /** Owner-selected material for next_action. Null clears the previous selection. */
  decision_focus?: { hypothesis_ids: string[]; contradictions: string[] } | null
  analytical_result?: { status: "supported" | "contradicted" | "unresolved" | "blocked"; claim: string; evidence_refs: string[]; authority: "reported_analysis" }
}
export interface InvestigationWork {
  work_key: string; submission_id: string; operation: string; status: InvestigationStatus
  /** Optional only for historical ledger reads; new admissions persist the inspectable identity. */
  recipe_version?: string; cohort?: string; preprocessing_revision?: string
  /** Immutable admission reservation; reserved_cost decreases when settlement releases it. */
  admitted_reservation?: number
  query: Record<string, unknown>; parameters: Record<string, unknown>; reserved_cost: number
  actual_cost?: number; external_job_id?: string; result?: InvestigationResult; failure?: string
  nonacceptance_proven?: boolean
  authorized_nodes?: string[]
  result_pages?: Array<{ key: string; page: InvestigationResultPage }>
  lookup_count?: number
  source_dependencies: string[]; validity_key: string; created_at: string; updated_at: string
  lease_fence: number; purpose: InvestigationWorkInput["purpose"]; generation: number
}
export interface CheckerResultGrant {
  grant_id: string; work_key: string; manifest_digest: string; producer_node: string; checker_node: string
  granted_by: string; granted_at: string; revoked_by?: string; revoked_at?: string
}
export type CheckerResultGrantInput = Pick<CheckerResultGrant, "work_key" | "manifest_digest" | "producer_node" | "checker_node">
export type CheckerResultGrantAuthority = CheckerResultGrantInput & { grant_id: string; granted_by: string }
export type CheckerResultGrantRevokeInput = CheckerResultGrantInput & { grant_id: string }
export interface InvestigationConfirmationReview {
  schema_version: 2; basis: string; engineer_ref: string; reviewed_at: string
  decision: "proceed"; authority: "application-operator"
  confirmation_work_key: string; confirmation_binding: string
}
export interface InvestigationLedger {
  schema_version: 1; revision: number; scope: Omit<InvestigationScope, "project_directory">
  identity_version?: 2
  remote_profile?: InvestigationRemoteProfile
  created_at: string; updated_at: string; attachments: Array<{ session_id: string; attached_at: string }>
  cumulative_cost: number; reserved_cost: number; cost_limit: number; max_admissions: number; work: InvestigationWork[]
  checker_result_grants?: CheckerResultGrant[]
  /** Current authoritative review. Historical sidecar receipts remain readable as fallback only. */
  confirmation_review?: InvestigationConfirmationReview
  checkpoint: InvestigationCheckpoint; history: Array<{ revision: number; at: string; kind: string; ref?: string }>
  budget_breach?: { work_key: string; reported_cost: number; reserved_cost: number; at: string }
}
export interface InvestigationStatusView {
  reference: InvestigationReference; revision: number; cumulative_cost: number; reserved_cost: number; cost_limit: number
  max_admissions: number; admission_count: number; active_jobs: number
  budget_breach?: InvestigationLedger["budget_breach"]
  work: Array<Pick<InvestigationWork, "work_key" | "operation" | "status" | "created_at" | "updated_at" | "external_job_id" | "failure" | "authorized_nodes"> &
    { manifest_ref?: string; manifest_digest?: string }>
  checker_result_grants?: CheckerResultGrant[]
}

export interface InvestigationMcpCapabilities {
  server_id: string; server_revision: string; tool_id: string; tool_schema_revision: string
  principal_id: string; project_id: string; effects: readonly string[]
  idempotent_submit: true; lookup_by_submission_id: true
  response_limit_bytes: number; qualified: true
}
export interface InvestigationRemoteProfile {
  server_id: string; server_revision: string; tool_id: string; tool_schema_revision: string
  principal_id: string; project_id: string
}
export type InvestigationSubmission =
  | { kind: "running"; external_job_id: string }
  | { kind: "result"; result: InvestigationResult; actual_cost?: number }
  | { kind: "failed_known"; failure: string; actual_cost?: number }
export type InvestigationReconciliation =
  | { kind: "running"; external_job_id: string }
  | { kind: "result"; result: InvestigationResult; actual_cost?: number }
  | { kind: "failed_known"; failure: string; actual_cost?: number }
  | { kind: "not_found"; proves_not_accepted: true }
  | { kind: "unknown"; reason: string }
export interface InvestigationMcpPort {
  capabilities: InvestigationMcpCapabilities
  submit(request: { submission_id: string; work_key: string; operation: string; query: Record<string, unknown> }): Promise<InvestigationSubmission>
  lookup(submission_id: string): Promise<InvestigationReconciliation>
  validateResult?(result: InvestigationResult, work: InvestigationWork): Promise<{ valid: boolean; validity_key: string; access_scope: string; reason?: string }>
  readResult?(result: InvestigationResult, request: { cursor: string | null; max_rows: number }): Promise<InvestigationResultPage>
  cancel?(external_job_id: string): Promise<void>
}

interface Head { schema_version: 1; revision: number; snapshot_ref: string; sha256: string }
const HeadSchema = z.object({ schema_version: z.literal(1), revision: z.number().int().nonnegative(), snapshot_ref: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const IsoDate = z.string().datetime({ offset: true })
const HypothesisSchema = z.object({ id: z.string().min(1).max(128), statement: z.string().max(4_000).refine((v) => !hasCredentialMaterial(v)),
  status: z.enum(["active", "supported", "refuted", "unresolved"]), evidence_refs: z.array(z.string().max(2_048)).max(128), updated_at: IsoDate }).strict()
const EngineerSchema = z.object({ id: z.uuid(), engineer_ref: z.string().min(1).max(256), statement: z.string().max(4_000).refine((v) => !hasCredentialMaterial(v)),
  scope: z.string().max(2_000).refine((v) => !hasCredentialMaterial(v)), source_ref: z.string().max(2_048).refine((v) => !hasCredentialMaterial(v)).optional(), classification: z.literal("reported_knowledge"), received_at: IsoDate }).strict()
const WorkSchema = z.object({ work_key: z.string().regex(/^[a-f0-9]{64}$/), submission_id: z.uuid(), operation: z.string().min(1).max(128),
  recipe_version: z.string().min(1).max(128).optional(), cohort: z.string().max(512).optional(),
  preprocessing_revision: z.string().max(128).optional(),
  admitted_reservation: CostSchema.optional(),
  status: InvestigationStatusSchema, query: JsonObjectSchema, parameters: JsonObjectSchema, reserved_cost: z.number().finite().nonnegative(),
  actual_cost: z.number().finite().nonnegative().optional(), external_job_id: z.string().max(1_024).optional(),
  nonacceptance_proven: z.boolean().optional(),
  authorized_nodes: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).max(16).optional(),
  result_pages: z.array(z.object({ key: z.string().regex(/^[a-f0-9]{64}$/), page: InvestigationResultPageSchema }).strict()).max(8).optional(),
  lookup_count: z.number().int().nonnegative().max(1000).optional(),
  result: InvestigationResultSchema.optional(), failure: z.string().max(2_000).optional(), source_dependencies: z.array(z.string().max(512)).max(128),
  validity_key: z.string().regex(/^[a-f0-9]{64}$/), created_at: IsoDate, updated_at: IsoDate, lease_fence: z.number().int().nonnegative(),
  purpose: z.enum(["analysis", "independent_verification", "refresh", "recomputation"]), generation: z.number().int().nonnegative() }).strict()
const CheckerResultGrantSchema = z.object({ grant_id: z.uuid(), work_key: z.string().regex(/^[a-f0-9]{64}$/), manifest_digest: z.string().regex(/^[a-f0-9]{64}$/),
  producer_node: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), checker_node: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  granted_by: z.string().min(1).max(256), granted_at: IsoDate,
  revoked_by: z.string().min(1).max(256).optional(), revoked_at: IsoDate.optional() }).strict().superRefine((grant, ctx) => {
    if (Boolean(grant.revoked_by) !== Boolean(grant.revoked_at)) ctx.addIssue({ code: "custom", path: ["revoked_at"], message: "grant revocation identity and time must be paired" })
  })
const ConfirmationReviewSchema = z.object({ schema_version: z.literal(2), basis: z.string().regex(/^[a-f0-9]{64}$/),
  engineer_ref: z.string().min(1).max(256), reviewed_at: IsoDate, decision: z.literal("proceed"),
  authority: z.literal("application-operator"), confirmation_work_key: z.string().regex(/^[a-f0-9]{64}$/),
  confirmation_binding: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const RemoteProfileSchema = z.object({ server_id: z.string().min(1).max(512), server_revision: z.string().min(1).max(512),
  tool_id: z.string().min(1).max(512), tool_schema_revision: z.string().min(1).max(512),
  principal_id: z.string().min(1).max(512), project_id: z.string().min(1).max(512) }).strict()
const CheckpointSchema = z.object({ objective: z.string().max(4_000), scope: JsonObjectSchema, hypotheses: z.array(HypothesisSchema).max(64),
  contradictions: z.array(z.string().max(2_000)).max(128), completed_tests: z.array(z.string().max(2_000)).max(128), coverage: JsonObjectSchema,
  next_action: z.string().max(2_000), evidence_refs: z.array(z.string().max(2_048)).max(256), engineer_contributions: z.array(EngineerSchema).max(128),
  decision_focus: z.object({
    hypothesis_ids: z.array(z.string().min(1).max(128)).min(1).max(4),
    contradictions: z.array(z.string().min(1).max(2_000)).max(4),
  }).strict().nullish(),
  analytical_result: z.object({ status: z.enum(["supported", "contradicted", "unresolved", "blocked"]), claim: z.string().max(4_000),
    evidence_refs: z.array(z.string().max(2_048)).max(128), authority: z.literal("reported_analysis") }).strict().optional() }).strict()
export const InvestigationNoteSchema = CheckpointSchema.pick({ scope: true, contradictions: true, completed_tests: true, decision_focus: true,
  coverage: true, next_action: true, evidence_refs: true, analytical_result: true }).partial()
const InvestigationLedgerSchema = z.object({ schema_version: z.literal(1), revision: z.number().int().nonnegative(),
  identity_version: z.literal(2).optional(),
  scope: z.object({ project_id: z.string().min(1).max(512), owner_id: z.string().min(1).max(512), run_id: z.string().min(1).max(512) }).strict(),
  remote_profile: RemoteProfileSchema.optional(),
  checker_result_grants: z.array(CheckerResultGrantSchema).max(512).optional(),
  confirmation_review: ConfirmationReviewSchema.optional(),
  budget_breach: z.object({ work_key: z.string().regex(/^[a-f0-9]{64}$/), reported_cost: z.number().finite().nonnegative(),
    reserved_cost: CostSchema, at: IsoDate }).strict().optional(),
  created_at: IsoDate, updated_at: IsoDate,
  attachments: z.array(z.object({ session_id: z.string().min(1).max(256), attached_at: IsoDate }).strict()).max(MAX_ATTACHMENTS),
  cumulative_cost: z.number().finite().nonnegative(), reserved_cost: z.number().finite().nonnegative(), cost_limit: z.number().finite().nonnegative(),
  max_admissions: z.number().int().positive().max(MAX_WORK), work: z.array(WorkSchema).max(MAX_WORK), checkpoint: CheckpointSchema,
  history: z.array(z.object({ revision: z.number().int().positive(), at: IsoDate, kind: z.string().min(1).max(128), ref: z.string().max(2_048).optional() }).strict()).max(MAX_HISTORY),
}).strict().superRefine((ledger, ctx) => {
  const checkpoint = ledger.checkpoint
  if (checkpoint.decision_focus) {
    const { hypothesis_ids, contradictions } = checkpoint.decision_focus
    if (!checkpoint.next_action.trim() || new Set(hypothesis_ids).size !== hypothesis_ids.length ||
      new Set(contradictions).size !== contradictions.length ||
      hypothesis_ids.some(id => !checkpoint.hypotheses.some(h => h.id === id)) ||
      contradictions.some(text => !checkpoint.contradictions.includes(text))) {
      ctx.addIssue({ code: "custom", path: ["checkpoint", "decision_focus"], message: "decision focus must reference current investigation observations" })
    }
  }
  if (ledger.work.length && !ledger.remote_profile) ctx.addIssue({ code: "custom", path: ["remote_profile"], message: "work has no pinned remote profile" })
  if (!ledger.budget_breach && sumCost(ledger.cumulative_cost, ledger.reserved_cost) > ledger.cost_limit)
    ctx.addIssue({ code: "custom", path: ["reserved_cost"], message: "investigation budget invariant violated" })
  const keys = new Set<string>(), submissions = new Set<string>()
  let reserved = 0, active = 0
  for (const work of ledger.work) {
    if (keys.has(work.work_key)) ctx.addIssue({ code: "custom", path: ["work"], message: "duplicate work key" })
    if (submissions.has(work.submission_id)) ctx.addIssue({ code: "custom", path: ["work"], message: "duplicate submission id" })
    keys.add(work.work_key); submissions.add(work.submission_id)
    if (["reserved", "submitting", "running", "outcome_unknown", "cancel_requested"].includes(work.status)) reserved = sumCost(reserved, work.reserved_cost)
    if (["submitting", "running", "outcome_unknown", "cancel_requested"].includes(work.status)) active++
  }
  if (investigationCostUnits(reserved) !== investigationCostUnits(ledger.reserved_cost)) ctx.addIssue({ code: "custom", path: ["reserved_cost"], message: "reservation total does not match work ledger" })
  if (active > MAX_CONCURRENT_EXPENSIVE_JOBS) ctx.addIssue({ code: "custom", path: ["work"], message: "concurrent expensive job limit exceeded" })
  if (ledger.work.length > ledger.max_admissions) ctx.addIssue({ code: "custom", path: ["work"], message: "admission count exceeds configured limit" })
  const grantBindings = new Set<string>()
  for (const grant of ledger.checker_result_grants ?? []) {
    const binding = safeJson({ work_key: grant.work_key, manifest_digest: grant.manifest_digest,
      producer_node: grant.producer_node, checker_node: grant.checker_node })
    const work = ledger.work.find((entry) => entry.work_key === grant.work_key)
    if ((!grant.revoked_at && grantBindings.has(binding)) || grant.granted_by !== ledger.scope.owner_id || !work || work.purpose !== "analysis" ||
      !work.authorized_nodes?.includes(grant.producer_node) || work.result?.digest !== grant.manifest_digest) {
      ctx.addIssue({ code: "custom", path: ["checker_result_grants"], message: "checker result grant is not bound to its exact owner-authorized producer result" })
    }
    if (!grant.revoked_at) grantBindings.add(binding)
  }
})

function digest(text: string): string { return createHash("sha256").update(text).digest("hex") }
function safeJson(value: unknown): string {
  const body = canonicalJson(value)
  if (Buffer.byteLength(body) > MAX_SNAPSHOT_BYTES) throw new Error("investigation snapshot exceeds 2 MB")
  return body
}
function assertTerminalSpace(ledger: InvestigationLedger): void {
  const outstanding = ledger.work.filter((w) => ["reserved", "submitting", "running", "outcome_unknown", "cancel_requested"].includes(w.status)).length
  if (Buffer.byteLength(safeJson(ledger)) + outstanding * TERMINAL_RECEIPT_RESERVE_BYTES > MAX_SNAPSHOT_BYTES) {
    throw new Error("investigation terminal receipt reserve exhausted")
  }
}
function ledgerPaths(scope: InvestigationScope) {
  const root = runContainedPath(scope.project_directory, scope.run_id, "investigation")
  return { root, head: runContainedPath(scope.project_directory, scope.run_id, "investigation", "head.json"),
    lock: runContainedPath(scope.project_directory, scope.run_id, "investigation", "ledger.lock"),
    snapshot: (hash: string) => runContainedPath(scope.project_directory, scope.run_id, "investigation", `ledger-${hash}.json`) }
}
function scopeOnly(scope: InvestigationScope): InvestigationLedger["scope"] {
  if (!scope.project_id || !scope.owner_id || !scope.run_id) throw new Error("project, owner and run identity are required")
  return { project_id: scope.project_id, owner_id: scope.owner_id, run_id: scope.run_id }
}
function remoteProfile(capabilities: InvestigationMcpCapabilities): InvestigationRemoteProfile {
  return RemoteProfileSchema.parse({ server_id: capabilities.server_id, server_revision: capabilities.server_revision,
    tool_id: capabilities.tool_id, tool_schema_revision: capabilities.tool_schema_revision,
    principal_id: capabilities.principal_id, project_id: capabilities.project_id })
}
function workIdentity(scope: InvestigationLedger["scope"], port: InvestigationMcpCapabilities, input: z.infer<typeof InvestigationWorkInputSchema>): { key: string; validity: string } {
  const semantics = { project_id: scope.project_id, principal_id: port.principal_id, server_id: port.server_id,
    server_revision: port.server_revision, tool_id: port.tool_id, tool_schema_revision: port.tool_schema_revision,
    operation: input.operation, recipe_version: input.recipe_version,
    cohort: input.cohort ?? null, as_of: input.as_of ?? null, source_dependencies: [...new Set(input.source_dependencies)].sort(),
    preprocessing_revision: input.preprocessing_revision ?? null, purpose: input.purpose, generation: input.generation,
    query: input.query }
  const validity = digest(safeJson({ dependencies: [...new Set(input.source_dependencies)].sort(), cohort: input.cohort ?? null, as_of: input.as_of ?? null }))
  return { key: digest(safeJson({ version: 2, ...semantics })), validity }
}
function canonicalAsOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (z.iso.date().safeParse(value).success) return value + "T00:00:00.000Z"
  if (!z.iso.datetime({ offset: true }).safeParse(value).success)
    throw new Error("as_of requires an ISO date or a timestamp with an explicit timezone")
  return new Date(value).toISOString()
}
function blank(scope: InvestigationScope, costLimit: number, now: string, maxAdmissions = DEFAULT_MAX_ADMISSIONS): InvestigationLedger {
  if (!Number.isFinite(costLimit) || costLimit < 0 || costLimit > MAX_BUDGET) throw new Error("invalid investigation cost limit")
  investigationCostUnits(costLimit)
  if (!Number.isSafeInteger(maxAdmissions) || maxAdmissions < 1 || maxAdmissions > MAX_WORK) throw new Error("invalid investigation admission limit")
  return { schema_version: 1, identity_version: 2, revision: 0, scope: scopeOnly(scope), created_at: now, updated_at: now,
    attachments: [], cumulative_cost: 0, reserved_cost: 0, cost_limit: costLimit, max_admissions: maxAdmissions, work: [],
    checkpoint: { objective: "", scope: {}, hypotheses: [], contradictions: [], completed_tests: [], coverage: {}, next_action: "", evidence_refs: [], engineer_contributions: [] }, history: [] }
}

export class InvestigationStore {
  readonly reference: InvestigationReference
  private readonly paths: ReturnType<typeof ledgerPaths>
  private constructor(readonly scope: InvestigationScope, private ledger: InvestigationLedger,
    private readonly now: () => Date = () => new Date(), private readonly lockWaitMs = 5_000) {
    this.paths = ledgerPaths(scope)
    this.reference = { schema_version: 1, ...scopeOnly(scope) }
  }

  static open(scope: InvestigationScope, options: { create?: boolean; costLimit?: number; maxAdmissions?: number; now?: () => Date; lockWaitMs?: number } = {}): InvestigationStore {
    const paths = ledgerPaths(scope)
    if (!existsSync(paths.head)) {
      if (!options.create) throw new Error("investigation does not exist")
      const store = new InvestigationStore(scope, blank(scope, options.costLimit ?? 0, (options.now ?? (() => new Date()))().toISOString(), options.maxAdmissions), options.now, options.lockWaitMs)
      store.initialize()
      return store
    }
    const store = new InvestigationStore(scope, blank(scope, 0, new Date().toISOString()), options.now, options.lockWaitMs)
    store.ledger = store.readLedger()
    store.assertScope(store.ledger)
    return store
  }

  get snapshot(): InvestigationLedger { return structuredClone(this.refresh()) }

  /** Publish a zero-budget investigation and its first checkpoint together.
   * A competing creator wins without having its ledger patched by this call. */
  static createWithCheckpoint(scope: InvestigationScope, patch: Partial<InvestigationCheckpoint>): InvestigationLedger | undefined {
    const store = new InvestigationStore(scope, blank(scope, 0, new Date().toISOString(), 1))
    return store.initialize(patch) ? structuredClone(store.ledger) : undefined
  }
  get context(): InvestigationCheckpoint { return structuredClone(this.refresh().checkpoint) }
  status(): InvestigationStatusView {
    const ledger = this.refresh()
    return { reference: this.reference, revision: ledger.revision, cumulative_cost: ledger.cumulative_cost,
      reserved_cost: ledger.reserved_cost, cost_limit: ledger.cost_limit, max_admissions: ledger.max_admissions,
      admission_count: ledger.work.length,
      ...(ledger.budget_breach ? { budget_breach: ledger.budget_breach } : {}),
      active_jobs: ledger.work.filter((w) => ["submitting", "running", "outcome_unknown", "cancel_requested"].includes(w.status)).length,
      work: ledger.work.map(({ work_key, operation, status, created_at, updated_at, external_job_id, failure, authorized_nodes, result }) =>
        ({ work_key, operation, status, created_at, updated_at, authorized_nodes: authorized_nodes ?? [],
          ...(result ? { manifest_ref: result.manifest_ref, manifest_digest: result.digest } : {}),
          ...(external_job_id ? { external_job_id } : {}), ...(failure ? { failure } : {}) })),
      ...(ledger.checker_result_grants ? { checker_result_grants: ledger.checker_result_grants } : {}) }
  }

  private initialize(first?: Partial<InvestigationCheckpoint>): boolean {
    ensureDir(this.paths.root)
    const held = acquireFilesystemMutex(this.paths.lock, { owner: `investigation-create:${this.scope.run_id}`, leaseMs: 10_000 })
    try {
      if (existsSync(this.paths.head)) { this.ledger = this.readLedger(); this.assertScope(this.ledger); return false }
      if (first) {
        this.commitMutation("checkpoint", ledger => this.applyCheckpoint(ledger, first), true)
        return true
      }
      const body = safeJson(this.ledger), hash = digest(body), file = this.paths.snapshot(hash)
      if (!existsSync(file)) atomicWriteFile(file, body)
      atomicWriteFile(this.paths.head, safeJson({ schema_version: 1, revision: 0, snapshot_ref: file, sha256: hash } satisfies Head))
      return true
    } finally { held.release() }
  }
  private assertScope(ledger: InvestigationLedger): void {
    if (safeJson(ledger.scope) !== safeJson(scopeOnly(this.scope))) throw new Error("investigation owner/project/run mismatch")
  }
  private readLedger(): InvestigationLedger {
    if (statSync(this.paths.head).size > 8192) throw new Error("investigation head exceeds size limit")
    const head = HeadSchema.parse(JSON.parse(readFileSync(this.paths.head, "utf8")))
    const file = this.paths.snapshot(head.sha256)
    if (head.snapshot_ref !== file) throw new Error("investigation head references a path outside its contained ledger")
    if (!existsSync(file)) throw new Error("investigation head snapshot missing")
    if (statSync(file).size > 2_000_000) throw new Error("investigation snapshot exceeds size limit")
    const body = readFileSync(file, "utf8")
    if (digest(body) !== head.sha256) throw new Error("investigation snapshot integrity failure")
    const value = InvestigationLedgerSchema.parse(JSON.parse(body))
    if (value.schema_version !== 1 || value.revision !== head.revision) throw new Error("unsupported or inconsistent investigation ledger")
    return value
  }
  private refresh(): InvestigationLedger { this.ledger = this.readLedger(); this.assertScope(this.ledger); return this.ledger }

  private async mutate<T>(kind: string, fn: (ledger: InvestigationLedger) => T): Promise<T> {
    // The lock covers local reads/writes only; callers release it before any MCP operation.
    const held = await acquireFilesystemMutexAsync(this.paths.lock, {
      owner: `investigation:${this.scope.run_id}`, leaseMs: 10_000, waitMs: this.lockWaitMs,
    })
    try { return this.commitMutation(kind, fn) } finally { held.release() }
  }
  private commitMutation<T>(kind: string, fn: (ledger: InvestigationLedger) => T, initializing = false): T {
    const current = initializing ? this.ledger : this.readLedger()
    this.assertScope(current)
    const next = structuredClone(current)
    const result = fn(next)
    next.revision = current.revision + 1
    next.updated_at = this.now().toISOString()
    next.history = [...next.history, { revision: next.revision, at: next.updated_at, kind }].slice(-MAX_HISTORY)
    InvestigationLedgerSchema.parse(next)
    assertTerminalSpace(next)
    const body = safeJson(next), hash = digest(body), file = this.paths.snapshot(hash)
    // A crash may leave an unreferenced snapshot; reclaim it before quota admission.
    if (!initializing) this.collectOldSnapshots(HeadSchema.parse(JSON.parse(readFileSync(this.paths.head, "utf8"))).sha256)
    this.ensureDiskBudget(Buffer.byteLength(body))
    if (!existsSync(file)) atomicWriteFile(file, body)
    atomicWriteFile(this.paths.head, safeJson({ schema_version: 1, revision: next.revision, snapshot_ref: file, sha256: hash } satisfies Head))
    this.ledger = next
    this.collectOldSnapshots(hash)
    return result
  }
  private ensureDiskBudget(nextBytes: number): void {
    const files = readdirSync(this.paths.root).filter((name) => name.startsWith("ledger-") && name.endsWith(".json"))
    const currentBytes = files.reduce((sum, name) => sum + statSync(runContainedPath(this.scope.project_directory, this.scope.run_id, "investigation", name)).size, 0)
    if (currentBytes + nextBytes > MAX_LEDGER_BYTES) throw new Error("investigation ledger disk quota exhausted")
  }
  private collectOldSnapshots(keepHash: string): void {
    for (const name of readdirSync(this.paths.root)) {
      if (!name.startsWith("ledger-") || !name.endsWith(".json") || name === `ledger-${keepHash}.json`) continue
      rmSync(runContainedPath(this.scope.project_directory, this.scope.run_id, "investigation", name), { force: true })
    }
  }

  async attach(sessionId: string, authorization: { owner_id: string; project_id: string }): Promise<InvestigationReference> {
    if (authorization?.owner_id !== this.scope.owner_id || authorization?.project_id !== this.scope.project_id) {
      throw new Error("investigation attach requires verified owner/project authorization")
    }
    if (!sessionId || sessionId.length > 256) throw new Error("invalid session id")
    await this.mutate("attached", (l) => { if (!l.attachments.some((a) => a.session_id === sessionId)) {
      l.attachments = [...l.attachments, { session_id: sessionId, attached_at: this.now().toISOString() }].slice(-MAX_ATTACHMENTS)
    } })
    return this.reference
  }
  async detach(sessionId: string): Promise<void> { await this.mutate("detached", (l) => { l.attachments = l.attachments.filter((a) => a.session_id !== sessionId) }) }
  /** Idempotent, local-only detachment for SessionMemoryRuntime.beginTask. No job or budget transition. */
  detachSync(sessionId: string): void {
    if (!sessionId || sessionId.length > 256 || sessionId !== this.scope.owner_id) throw new Error("invalid investigation detachment owner")
    // The memory checkpoint is already committed. A repeated replay must not add a
    // second ledger event when the process died after detaching but before clearing intent.
    const held = acquireFilesystemMutex(this.paths.lock, {
      owner: `investigation:${this.scope.run_id}:task-detach`, leaseMs: 10_000,
    })
    try {
      if (!this.refresh().attachments.some((a) => a.session_id === sessionId)) return
      this.commitMutation("detached", (l) => { l.attachments = l.attachments.filter((a) => a.session_id !== sessionId) })
    } finally { held.release() }
  }

  /** Commit engineer approval in the same ledger serialized against durable dispatch intent. */
  recordConfirmationReviewSync(reviewValue: InvestigationConfirmationReview, expectedRevision: number): InvestigationConfirmationReview {
    const review = ConfirmationReviewSchema.parse(reviewValue)
    const held = acquireFilesystemMutex(this.paths.lock, { owner: `investigation:${this.scope.run_id}:confirmation-review`, leaseMs: 10_000 })
    try {
      const current = this.refresh()
      if (current.revision !== expectedRevision) throw new Error("stale operator preview: investigation ledger changed before approval")
      const work = current.work.find((entry) => entry.work_key === review.confirmation_work_key)
      if (!work || !work.authorized_nodes?.includes("confirm") || !work.recipe_version || work.admitted_reservation === undefined)
        throw new Error("selected confirmation work order is unavailable or legacy-uninspectable")
      this.commitMutation("confirmation_review", (ledger) => {
        if (ledger.revision !== expectedRevision) throw new Error("stale operator preview: investigation ledger changed before approval")
        ledger.confirmation_review = review
      })
      return review
    } finally { held.release() }
  }

  private applyCheckpoint(l: InvestigationLedger, patch: Partial<InvestigationCheckpoint>) {
    if (patch.next_action !== undefined && patch.next_action !== l.checkpoint.next_action && patch.decision_focus === undefined)
      delete l.checkpoint.decision_focus
    l.checkpoint = { ...l.checkpoint, ...structuredClone(patch) }
    if (l.checkpoint.hypotheses.length > 64 || l.checkpoint.engineer_contributions.length > 128) throw new Error("checkpoint limit exceeded")
    if (Buffer.byteLength(safeJson(l.checkpoint)) > MAX_METADATA_BYTES) throw new Error("checkpoint exceeds bounded context limit")
  }

  async updateCheckpoint(patch: Partial<InvestigationCheckpoint>): Promise<InvestigationCheckpoint> {
    await this.mutate("checkpoint", ledger => this.applyCheckpoint(ledger, patch))
    return this.context
  }
  async recordEngineerContribution(input: Omit<EngineerContribution, "id" | "classification" | "received_at">): Promise<EngineerContribution> {
    const value: EngineerContribution = { ...input, id: randomUUID(), classification: "reported_knowledge", received_at: this.now().toISOString() }
    await this.mutate("engineer_contribution", (l) => { l.checkpoint.engineer_contributions.push(value) })
    return value
  }
  async upsertHypothesis(input: Omit<InvestigationHypothesis, "updated_at">): Promise<InvestigationHypothesis> {
    const value = { ...input, updated_at: this.now().toISOString() }
    await this.mutate("hypothesis", (l) => {
      const i = l.checkpoint.hypotheses.findIndex((h) => h.id === value.id)
      if (i < 0) l.checkpoint.hypotheses.push(value); else l.checkpoint.hypotheses[i] = value
      if (l.checkpoint.hypotheses.length > 64) throw new Error("hypothesis limit exceeded")
    })
    return value
  }

  async admit(inputValue: InvestigationWorkInput, capabilities: InvestigationMcpCapabilities): Promise<InvestigationWork> {
    const input = InvestigationWorkInputSchema.parse(inputValue)
    input.as_of = canonicalAsOf(input.as_of)
    this.assertCapabilities(capabilities)
    const current = this.refresh(), identity = workIdentity(current.scope, capabilities, input)
    let result!: InvestigationWork
    await this.mutate("work_reserved", (l) => {
      if (l.identity_version !== 2 && l.work.length) throw new Error("legacy investigation identity requires operator review; admission is blocked")
      l.identity_version = 2
      this.assertPinnedProfile(l, capabilities)
      if (!l.remote_profile) l.remote_profile = remoteProfile(capabilities)
      const existing = l.work.find((w) => w.work_key === identity.key)
      if (existing) {
        // 0.5.12 persisted the identity hash and executable payload but omitted
        // the inspectable recipe tuple. Exact current key reproduction plus
        // equality of retained payload proves a safe metadata-only migration.
        const missingRecipe = existing.recipe_version === undefined
        if (missingRecipe) {
          const sameDependencies = safeJson([...new Set(existing.source_dependencies)].sort()) ===
            safeJson([...new Set(input.source_dependencies)].sort())
          if (existing.operation !== input.operation || safeJson(existing.query) !== safeJson(input.query) ||
            safeJson(existing.parameters) !== safeJson(input.parameters) || !sameDependencies ||
            existing.purpose !== (input.purpose ?? "analysis") || existing.generation !== (input.generation ?? 0) ||
            existing.cohort !== undefined && existing.cohort !== input.cohort ||
            existing.preprocessing_revision !== undefined && existing.preprocessing_revision !== input.preprocessing_revision)
            throw new Error("legacy work identity does not match the current normalized recipe; operator review required")
          existing.recipe_version = input.recipe_version
          if (input.cohort !== undefined) existing.cohort = input.cohort
          if (input.preprocessing_revision !== undefined) existing.preprocessing_revision = input.preprocessing_revision
        } else if (existing.recipe_version !== input.recipe_version || existing.cohort !== input.cohort ||
          existing.preprocessing_revision !== input.preprocessing_revision) {
          throw new Error("work recipe identity does not match the current normalized recipe")
        }
        if (existing.admitted_reservation === undefined && ["reserved", "submitting", "running", "outcome_unknown", "cancel_requested"].includes(existing.status))
          existing.admitted_reservation = existing.reserved_cost
        result = existing; return
      }
      if (l.budget_breach) throw new Error("investigation budget breach requires operator review; new work is blocked")
      if (l.work.length >= Math.min(MAX_WORK, l.max_admissions)) throw new Error("investigation admission count exhausted")
      if (sumCost(l.cumulative_cost, l.reserved_cost, input.reserved_cost) > l.cost_limit) throw new Error("investigation cost quota exhausted")
      const now = this.now().toISOString()
      result = { work_key: identity.key, submission_id: randomUUID(), operation: input.operation, recipe_version: input.recipe_version,
        ...(input.cohort !== undefined ? { cohort: input.cohort } : {}),
        ...(input.preprocessing_revision !== undefined ? { preprocessing_revision: input.preprocessing_revision } : {}),
        admitted_reservation: input.reserved_cost, status: "reserved",
        query: input.query, parameters: input.parameters, reserved_cost: input.reserved_cost, source_dependencies: input.source_dependencies,
        validity_key: identity.validity, created_at: now, updated_at: now, lease_fence: l.revision + 1,
        purpose: input.purpose ?? "analysis", generation: input.generation ?? 0 }
      l.work.push(result); l.reserved_cost = sumCost(l.reserved_cost, input.reserved_cost)
    })
    return structuredClone(result)
  }

  private assertCapabilities(c: InvestigationMcpCapabilities): void {
    if (!c || c.qualified !== true || c.idempotent_submit !== true || c.lookup_by_submission_id !== true ||
      !c.server_id || !c.server_revision || !c.tool_id || !c.tool_schema_revision ||
      !c.project_id || !c.principal_id ||
      !Number.isSafeInteger(c.response_limit_bytes) || c.response_limit_bytes <= 0 || c.response_limit_bytes > 10_000_000 ||
      !Array.isArray(c.effects) || c.effects.some((effect) => effect !== "read")) {
      throw new Error("investigation transport capabilities are unqualified or out of scope")
    }
    remoteProfile(c)
  }
  authorizeNodes(workKey: string, nodes: readonly string[], validate?: (work: Readonly<InvestigationWork>) => void): Promise<InvestigationWork> {
    return this.updateWork(workKey, "work_order_authorized", (_ledger, work) => {
      validate?.(structuredClone(work))
      work.authorized_nodes = [...new Set([...(work.authorized_nodes ?? []), ...nodes])].sort()
    })
  }
  async grantCheckerResult(input: CheckerResultGrantInput, owner: string): Promise<CheckerResultGrant> {
    let grant!: CheckerResultGrant
    await this.mutate("checker_result_granted", (ledger) => {
      const work = ledger.work.find((entry) => entry.work_key === input.work_key)
      if (owner !== ledger.scope.owner_id || !work || work.purpose !== "analysis" ||
        !work.authorized_nodes?.includes(input.producer_node) || work.result?.digest !== input.manifest_digest ||
        !["result_recorded", "reusable"].includes(work.status)) throw new Error("checker result grant does not match an owner-authorized recorded producer result")
      const existing = ledger.checker_result_grants?.find((entry) => entry.work_key === input.work_key &&
        entry.manifest_digest === input.manifest_digest && entry.producer_node === input.producer_node &&
        entry.checker_node === input.checker_node && !entry.revoked_at)
      if (existing) { grant = structuredClone(existing); return }
      grant = { ...input, grant_id: randomUUID(), granted_by: owner, granted_at: this.now().toISOString() }
      ;(ledger.checker_result_grants ??= []).push(grant)
    })
    return structuredClone(grant)
  }
  async revokeCheckerResult(input: CheckerResultGrantRevokeInput, owner: string): Promise<CheckerResultGrant> {
    let grant!: CheckerResultGrant
    await this.mutate("checker_result_revoked", (ledger) => {
      if (owner !== ledger.scope.owner_id) throw new Error("only the investigation owner can revoke a checker result grant")
      const existing = ledger.checker_result_grants?.find((entry) => entry.work_key === input.work_key &&
        entry.manifest_digest === input.manifest_digest && entry.producer_node === input.producer_node &&
        entry.checker_node === input.checker_node && entry.grant_id === input.grant_id && !entry.revoked_at)
      if (!existing) throw new Error("active exact checker result grant unavailable")
      existing.revoked_by = owner
      existing.revoked_at = this.now().toISOString()
      grant = structuredClone(existing)
    })
    return structuredClone(grant)
  }
  private assertPinnedProfile(ledger: InvestigationLedger, capabilities: InvestigationMcpCapabilities): void {
    if (ledger.work.length && !ledger.remote_profile) throw new Error("investigation remote profile is missing")
    if (ledger.remote_profile && safeJson(ledger.remote_profile) !== safeJson(remoteProfile(capabilities))) {
      throw new Error("investigation remote profile mismatch")
    }
  }
  private async updateWork(key: string, kind: string, fn: (l: InvestigationLedger, w: InvestigationWork) => void, expectedFence?: number): Promise<InvestigationWork> {
    let result!: InvestigationWork
    await this.mutate(kind, (l) => {
      const w = l.work.find((x) => x.work_key === key)
      if (!w) throw new Error("unknown work key")
      if (expectedFence !== undefined && w.lease_fence !== expectedFence) throw new Error("stale investigation work fence")
      fn(l, w); w.lease_fence = l.revision + 1; w.updated_at = this.now().toISOString(); result = structuredClone(w)
    })
    return result
  }

  async dispatch(workKey: string, port: InvestigationMcpPort,
    validateBeforeSubmit?: (work: Readonly<InvestigationWork>, ledger: Readonly<InvestigationLedger>) => void): Promise<InvestigationWork> {
    this.assertCapabilities(port.capabilities)
    const ledger = this.refresh()
    this.assertPinnedProfile(ledger, port.capabilities)
    const before = ledger.work.find((w) => w.work_key === workKey)
    if (!before) throw new Error("unknown work key")
    if (["submitting", "running", "outcome_unknown", "cancel_requested"].includes(before.status)) return before
    if (before.status !== "reserved") throw new Error(`work cannot dispatch from ${before.status}`)
    const submitting = await this.updateWork(workKey, "submission_intent", (l, w) => {
      validateBeforeSubmit?.(structuredClone(w), structuredClone(l))
      this.assertPinnedProfile(l, port.capabilities)
      if (l.budget_breach) throw new Error("investigation budget breach requires operator review; dispatch is blocked")
      if (w.status !== "reserved") throw new Error(`work cannot dispatch from ${w.status}`)
      const active = l.work.filter((item) => ["submitting", "running", "outcome_unknown", "cancel_requested"].includes(item.status)).length
      if (active >= MAX_CONCURRENT_EXPENSIVE_JOBS) throw new Error("investigation concurrent job limit reached")
      w.status = "submitting"; w.nonacceptance_proven = undefined
    })
    let outcome: InvestigationSubmission
    try {
      outcome = await port.submit({ submission_id: submitting.submission_id, work_key: workKey,
        operation: submitting.operation, query: submitting.query })
      if (Buffer.byteLength(safeJson(outcome)) > port.capabilities.response_limit_bytes) throw new Error("MCP response exceeds qualified response bound")
    } catch (error) {
      if (error instanceof InvestigationTransportError && error.submission === "not_submitted")
        return this.recordSubmissionOutcome(workKey, { kind: "failed_known", failure: error.code, actual_cost: 0 }, submitting.lease_fence, true)
      return await this.updateWork(workKey, "submission_ambiguous", (_l, w) => { w.status = "outcome_unknown"; w.failure = safeError(error) }, submitting.lease_fence)
    }
    return await this.recordSubmissionOutcome(workKey, outcome, submitting.lease_fence)
  }
  private recordSubmissionOutcome(key: string, outcome: InvestigationSubmission | InvestigationReconciliation, expectedFence?: number, localNonacceptance = false): Promise<InvestigationWork> {
    return this.updateWork(key, `submission_${outcome.kind}`, (l, w) => {
      if (!["submitting", "running", "outcome_unknown", "cancel_requested"].includes(w.status)) throw new Error("work is no longer awaiting a remote outcome")
      if (outcome.kind === "running") {
        if (!outcome.external_job_id || outcome.external_job_id.length > 1_024) throw new Error("invalid remote job identity")
        if (w.external_job_id && w.external_job_id !== outcome.external_job_id) throw new Error("remote job identity changed")
        w.external_job_id = outcome.external_job_id
        if (w.status !== "cancel_requested") w.status = "running"
      }
      else if (outcome.kind === "result") { w.status = "result_recorded"; w.result = InvestigationResultSchema.parse(outcome.result); w.actual_cost = outcome.actual_cost }
      else if (outcome.kind === "failed_known") { w.status = "failed_known"; w.failure = safeError(outcome.failure); w.actual_cost = outcome.actual_cost; w.nonacceptance_proven = localNonacceptance }
      else if (outcome.kind === "not_found" && outcome.proves_not_accepted && !w.external_job_id && w.status !== "cancel_requested") {
        w.status = "failed_known"; w.actual_cost = 0; w.failure = "submission_proved_not_accepted"; w.nonacceptance_proven = true
      }
      else if (w.status !== "cancel_requested") { w.status = "outcome_unknown"; w.failure = outcome.kind === "unknown" ? safeError(outcome.reason) : "unrecognized remote state" }
      if (w.status === "result_recorded" || w.status === "failed_known") {
        const cost = w.actual_cost
        const chargedCost = cost === undefined ? w.reserved_cost : settledCost(cost)
        if (cost !== undefined && cost > w.reserved_cost) l.budget_breach ??= {
          work_key: w.work_key, reported_cost: cost, reserved_cost: w.reserved_cost, at: this.now().toISOString(),
        }
        l.reserved_cost = (investigationCostUnits(l.reserved_cost) - investigationCostUnits(w.reserved_cost)) / COST_SCALE
        l.cumulative_cost = sumCost(l.cumulative_cost, chargedCost)
        w.reserved_cost = 0
      }
    }, expectedFence)
  }
  async readResultPage(workKey: string, port: InvestigationMcpPort, cursor: string | null = null, maxRows = 50,
    grant?: CheckerResultGrantAuthority): Promise<InvestigationResultPage> {
    if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 100 ||
      cursor !== null && (typeof cursor !== "string" || cursor.length > 1024)) throw new Error("invalid bounded result request")
    const work = await this.markReusable(workKey, port)
    if (!work.result) throw new Error("result unavailable")
    const assertGrant = (ledger: InvestigationLedger) => {
      if (grant && (grant.work_key !== workKey || !ledger.checker_result_grants?.some((entry) => entry.grant_id === grant.grant_id &&
        entry.work_key === workKey && entry.manifest_digest === work.result!.digest &&
        entry.manifest_digest === grant.manifest_digest && entry.producer_node === grant.producer_node &&
        entry.checker_node === grant.checker_node && entry.granted_by === grant.granted_by && !entry.revoked_at)))
        throw new Error("checker result grant changed during result read")
    }
    assertGrant(this.refresh())
    const key = digest(safeJson({ manifest_ref: work.result.manifest_ref, digest: work.result.digest,
      access_scope: work.result.access_scope, cursor, maxRows }))
    const cached = work.result_pages?.find((entry) => entry.key === key)
    if (cached) { assertGrant(this.refresh()); return structuredClone(cached.page) }
    if ((work.result_pages?.length ?? 0) >= 8) throw new Error("bounded result-page cache is full; narrow the admitted recipe")
    if (!port.readResult) throw new Error("bounded result reading is not qualified")
    assertGrant(this.refresh())
    const page = InvestigationResultPageSchema.parse(await port.readResult(work.result, { cursor, max_rows: maxRows }))
    if (page.manifest_ref !== work.result.manifest_ref || page.digest !== work.result.digest ||
      page.access_scope !== work.result.access_scope || page.cursor !== cursor || page.rows.length > maxRows ||
      page.next_cursor !== null && page.next_cursor === cursor) throw new Error("result page identity, scope or cursor mismatch")
    if (Buffer.byteLength(safeJson(page)) > port.capabilities.response_limit_bytes) throw new Error("result page exceeds qualified response bound")
    let published = page
    await this.updateWork(workKey, "result_page_recorded", (ledger, fresh) => {
      assertGrant(ledger)
      this.assertPinnedProfile(ledger, port.capabilities)
      if (fresh.status !== "reusable" || !fresh.result ||
        fresh.result.manifest_ref !== page.manifest_ref || fresh.result.digest !== page.digest ||
        fresh.result.access_scope !== page.access_scope) throw new Error("result changed before page publication")
      const existing = fresh.result_pages?.find((entry) => entry.key === key)
      if (existing) {
        if (canonicalJson(existing.page) !== canonicalJson(page)) throw new Error("result page changed for an immutable cursor")
        published = existing.page
      } else {
        if ((fresh.result_pages?.length ?? 0) >= 8) throw new Error("bounded result-page cache is full; narrow the admitted recipe")
        ;(fresh.result_pages ??= []).push({ key, page })
      }
    })
    return structuredClone(published)
  }
  async reconcile(workKey: string, port: InvestigationMcpPort): Promise<InvestigationWork> {
    this.assertCapabilities(port.capabilities)
    const ledger = this.refresh()
    this.assertPinnedProfile(ledger, port.capabilities)
    const w = ledger.work.find((x) => x.work_key === workKey)
    if (!w) throw new Error("unknown work key")
    if (!["submitting", "outcome_unknown", "running", "cancel_requested"].includes(w.status)) return w
    // Persist lookup usage before the remote call; restart cannot reset this bound.
    const polling = await this.updateWork(workKey, "lookup_intent", (_ledger, fresh) => {
      if ((fresh.lookup_count ?? 0) >= 1000) throw new Error("investigation lookup budget exhausted; operator review required")
      fresh.lookup_count = (fresh.lookup_count ?? 0) + 1
    }, w.lease_fence)
    let receipt: InvestigationReconciliation
    try {
      receipt = await port.lookup(w.submission_id)
      if (Buffer.byteLength(safeJson(receipt)) > port.capabilities.response_limit_bytes) throw new Error("MCP reconciliation exceeds qualified response bound")
    } catch (error) {
      return await this.updateWork(workKey, "reconcile_unknown", (l, x) => {
        this.assertPinnedProfile(l, port.capabilities)
        if (x.status !== "cancel_requested") x.status = "outcome_unknown"
        x.failure = safeError(error)
      }, polling.lease_fence)
    }
    return await this.recordSubmissionOutcome(workKey, receipt, polling.lease_fence)
  }
  async reconcileBeforeResume(port: InvestigationMcpPort): Promise<{ ready: boolean; blocked: Array<{ work_key: string; status: InvestigationStatus }> }> {
    const current = this.refresh()
    for (const w of current.work) if (["submitting", "outcome_unknown", "running", "cancel_requested"].includes(w.status)) await this.reconcile(w.work_key, port)
    const blocked = this.refresh().work.filter((w) => ["submitting", "outcome_unknown", "running", "cancel_requested"].includes(w.status))
      .map(({ work_key, status }) => ({ work_key, status }))
    return { ready: blocked.length === 0, blocked }
  }
  async markReusable(workKey: string, port: InvestigationMcpPort): Promise<InvestigationWork> {
    this.assertCapabilities(port.capabilities)
    const ledger = this.refresh()
    this.assertPinnedProfile(ledger, port.capabilities)
    const initial = ledger.work.find((w) => w.work_key === workKey)
    if (!initial?.result || !port.validateResult) throw new Error("fresh remote result validity and access validation are required")
    const validation = await port.validateResult(initial.result, initial)
    const updated = await this.updateWork(workKey, "result_reusable", (l, w) => {
      this.assertPinnedProfile(l, port.capabilities)
      if (w.status !== "result_recorded" && w.status !== "reusable") throw new Error("result is not available")
      if (!w.result || !validation.valid || w.validity_key !== validation.validity_key || w.result.access_scope !== validation.access_scope ||
        (w.result.expires_at && Date.parse(w.result.expires_at) <= this.now().getTime())) {
        w.status = "stale"
        w.result_pages = []
        return
      }
      w.status = "reusable"
    }, initial.lease_fence)
    if (updated.status === "stale") throw new Error(`result validity, permission or retention check failed${validation.reason ? `: ${validation.reason}` : ""}`)
    return updated
  }
  recordResultValidity(workKey: string, port: InvestigationMcpPort): Promise<InvestigationWork> {
    return this.markReusable(workKey, port)
  }
  async getReusableResult(workKey: string, port: InvestigationMcpPort): Promise<InvestigationResult> {
    const work = await this.markReusable(workKey, port)
    if (work.status !== "reusable" || !work.result) throw new Error("validated reusable result is unavailable")
    if (Buffer.byteLength(safeJson(work.result)) > port.capabilities.response_limit_bytes) throw new Error("result exceeds qualified response bound")
    return structuredClone(work.result)
  }
  requestCancel(workKey: string): Promise<InvestigationWork> {
    return this.updateWork(workKey, "cancel_requested", (_l, w) => { if (w.status !== "running") throw new Error("only running work can be cancelled"); w.status = "cancel_requested" })
  }
  /** Explicit operator transition; never transfers an uncertain job to a new service contract. */
  async migrateProfile(port: InvestigationMcpPort, operator: { engineer_ref: string; statement: string }) {
    this.assertCapabilities(port.capabilities)
    const before = this.refresh(), old = before.remote_profile, next = remoteProfile(port.capabilities)
    if (!old || before.identity_version !== 2) throw new Error("migration requires a versioned existing profile")
    if (old.server_id !== next.server_id || old.principal_id !== next.principal_id || old.project_id !== next.project_id)
      throw new Error("migration cannot change service, principal or project authority")
    if (before.work.some((work) => ["reserved", "submitting", "running", "outcome_unknown", "cancel_requested"].includes(work.status)))
      throw new Error("resolve or abandon all unsubmitted/active work before service migration")
    if (!port.validateResult) throw new Error("migration requires result validation")
    const validations = new Map<string, boolean>()
    for (const work of before.work) if (work.result) {
      const receipt = await port.validateResult(work.result, work)
      validations.set(work.work_key, receipt.valid && receipt.validity_key === work.validity_key &&
        receipt.access_scope === work.result.access_scope &&
        (!work.result.expires_at || Date.parse(work.result.expires_at) > this.now().getTime()))
    }
    const contribution = EngineerSchema.parse({ ...operator, id: randomUUID(), scope: "service-profile-migration",
      classification: "reported_knowledge", received_at: this.now().toISOString() })
    await this.mutate("operator_profile_migration", (ledger) => {
      if (ledger.revision !== before.revision || canonicalJson(ledger.remote_profile) !== canonicalJson(old))
        throw new Error("investigation changed during migration; review again")
      ledger.remote_profile = next
      ledger.checkpoint.engineer_contributions.push(contribution)
      for (const work of ledger.work) if (work.result) {
        work.result_pages = []
        if (work.status !== "abandoned") work.status = work.status !== "stale" && validations.get(work.work_key) ? "reusable" : "stale"
      }
    })
    return this.status()
  }
  /** Operator-only local disposition. Uncertain live compute still needs a remote terminal proof. */
  retryUnaccepted(workKey: string, reservation: number, operator: { engineer_ref: string; statement: string }): Promise<InvestigationWork> {
    investigationCostUnits(reservation)
    if (reservation > MAX_BUDGET) throw new Error("reservation exceeds budget bound")
    const contribution = EngineerSchema.parse({ ...operator, id: randomUUID(), scope: `retry-unaccepted:${workKey}`,
      classification: "reported_knowledge", received_at: this.now().toISOString() })
    return this.updateWork(workKey, "operator_retry_unaccepted", (ledger, work) => {
      if (ledger.budget_breach || ledger.identity_version !== 2) throw new Error("investigation requires budget or identity review")
      if (work.status !== "failed_known" || !work.nonacceptance_proven || work.actual_cost !== 0 || work.external_job_id || work.result)
        throw new Error("retry requires proof of zero-cost nonacceptance; uncertain work cannot be replayed")
      if (sumCost(ledger.cumulative_cost, ledger.reserved_cost, reservation) > ledger.cost_limit) throw new Error("investigation cost quota exhausted")
      ledger.reserved_cost = sumCost(ledger.reserved_cost, reservation)
      ledger.checkpoint.engineer_contributions.push(contribution)
      work.status = "reserved"; work.reserved_cost = reservation; work.actual_cost = undefined; work.failure = undefined
      // Keep the original submission ID: even this explicit retry retains server idempotency.
    })
  }
  abandon(workKey: string, operator: { engineer_ref: string; statement: string }): Promise<InvestigationWork> {
    const contribution = EngineerSchema.parse({ ...operator, id: randomUUID(), scope: `abandon:${workKey}`,
      classification: "reported_knowledge", received_at: this.now().toISOString() })
    return this.updateWork(workKey, "operator_abandoned", (ledger, work) => {
      if (["submitting", "running", "outcome_unknown", "cancel_requested"].includes(work.status))
        throw new Error("cannot abandon potentially active remote work; reconcile or cancel to a proved terminal outcome")
      if (work.status === "reserved") {
        ledger.reserved_cost = (investigationCostUnits(ledger.reserved_cost) - investigationCostUnits(work.reserved_cost)) / COST_SCALE
        work.reserved_cost = 0
      }
      ledger.checkpoint.engineer_contributions.push(contribution)
      work.status = "abandoned"; work.failure = "operator_abandoned"
    })
  }
  async cancel(workKey: string, port: InvestigationMcpPort): Promise<InvestigationWork> {
    this.assertCapabilities(port.capabilities)
    this.assertPinnedProfile(this.refresh(), port.capabilities)
    const requested = await this.requestCancel(workKey)
    if (!port.cancel) return requested
    // A cancellation acknowledgement is not proof compute stopped; reconcile the external job before releasing quota.
    try { await port.cancel(requested.external_job_id!) } catch { /* keep cancel_requested and its reservation */ }
    return requested
  }
}

function safeError(error: unknown): string {
  return String(error instanceof Error ? error.message : error)
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/((?:access[_-]?token|api[_-]?key|client[_-]?secret|password|credential)=)[^\s&]+/gi, "$1[redacted]")
    .slice(0, 2_000)
}

/** Read-only managed route. It never exposes credentials or silently qualifies a server. */
export function investigationPortIsQualified(port: InvestigationMcpPort, scope: InvestigationScope): boolean {
  try {
    if (!port || typeof port.submit !== "function" || typeof port.lookup !== "function") return false
    if (!scope.project_id || !scope.owner_id || !scope.run_id) return false
    remoteProfile(port.capabilities)
    return port.capabilities.qualified === true && port.capabilities.idempotent_submit === true &&
      port.capabilities.lookup_by_submission_id === true &&
      Number.isSafeInteger(port.capabilities.response_limit_bytes) && port.capabilities.response_limit_bytes > 0 &&
      port.capabilities.response_limit_bytes <= 10_000_000 && Array.isArray(port.capabilities.effects) &&
      port.capabilities.effects.every((x) => x === "read")
  } catch { return false }
}
