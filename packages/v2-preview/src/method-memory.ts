import { lstat, mkdir, opendir } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { acquireFilesystemMutexAsync } from "../../../src/filesystem-mutex.ts"
import { canonicalDirectory, resolveContainedPath } from "../../../src/paths.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { publishReceipt, readReceipt } from "./journal.ts"
import { revisionReplayTemplateSchema } from "./revision-replay.ts"

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/)
const text = (max: number) => z.string().min(1).max(max)
  .refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
const role = z.strictObject({ name, unit: text(48) })
const maxRoles = 12
const maxExcludeTerms = 8
const literalTerm = z.string().min(1).max(48).regex(/^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/)
const recipeKind = z.literal("revision-replay")

export const methodImplementationSchema = z.strictObject({
  version: z.literal(1),
  template: revisionReplayTemplateSchema,
})
export const methodCandidateSchema = z.strictObject({
  decisionKind: name,
  requiredRoles: z.array(role).min(1).max(maxRoles)
    .refine(roles => new Set(roles.map(role => role.name)).size === roles.length),
  applicability: text(480),
  counterexample: text(480),
  excludeTerms: z.array(literalTerm).min(1).max(maxExcludeTerms).optional(),
  recipeKind: recipeKind.optional(),
  implementation: methodImplementationSchema.optional(),
}).refine(candidate => candidate.implementation === undefined || candidate.recipeKind === "revision-replay")

const findingReference = {
  findingId: text(128),
  provenanceSha256: sha256,
}
const originSchema = z.strictObject({ sessionId: text(256), ...findingReference })
export const methodLineageSchema = z.strictObject({
  priorMethodDigest: sha256,
  priorImplementationSha256: sha256.optional(),
})
const implementationSchema = z.strictObject({ kind: recipeKind, implementationSha256: sha256 })
export const methodRecipePinSchema = implementationSchema.extend({ methodDigest: sha256 })

const scopeSchema = z.strictObject({ sessionId: text(256), incidentId: text(256) })
const outcomeFields = { outcome: z.enum(["supported", "contradicted", "inconclusive"]), evidenceSha256: sha256 }
const optionalOutcome = { outcome: outcomeFields.outcome.optional(), evidenceSha256: sha256.optional() }
const hasOutcomeEvidence = (event: { outcome?: unknown, evidenceSha256?: unknown }) =>
  event.outcome === undefined || event.evidenceSha256 !== undefined
const executionFields = {
  implementationSha256: sha256,
  resultSha256: sha256,
  eligibility: z.enum(["eligible", "ineligible", "unknown"]).optional(),
  action: z.enum(["recorded-occurred", "recorded-not-occurred", "unknown"]).optional(),
}
const otherEvents = [
  z.strictObject({ kind: z.literal("suggested") }),
  z.strictObject({ kind: z.literal("declined") }),
  z.strictObject({ kind: z.literal("executed"), ...executionFields, ...optionalOutcome }).refine(hasOutcomeEvidence),
  z.strictObject({ kind: z.literal("outcome"), ...outcomeFields }),
] as const
const reportedUse = z.strictObject({ kind: z.literal("used"), ...findingReference })
const storedReportedUse = reportedUse.extend({ source: z.literal("model-reported") })
const currentEvent = z.discriminatedUnion("kind", [...otherEvents, storedReportedUse])
const evidenceEventSchema = z.discriminatedUnion("kind", [...otherEvents, reportedUse])
// Read existing unlinked receipts without rewriting them or treating their fields as verified use.
const legacyUse = z.strictObject({ kind: z.literal("used"), ...optionalOutcome }).refine(hasOutcomeEvidence)
const storedCandidate = methodCandidateSchema.refine(({ excludeTerms }) =>
  excludeTerms === undefined || excludeTerms.every((term, index) =>
    term === term.toLowerCase() && (index === 0 || excludeTerms[index - 1]! < term)))
const methodSchema = z.strictObject({
  candidate: storedCandidate,
  origin: originSchema,
  lineage: methodLineageSchema.optional(),
})
const evidenceSchema = z.strictObject({
  scopeKey: sha256,
  methodDigest: sha256,
  event: z.union([currentEvent, legacyUse]),
})
const querySchema = z.strictObject({
  decisionKind: name.optional(),
  limit: z.number().int().min(1).max(16).optional(),
  after: sha256.optional(),
})
const receiptSchema = z.strictObject({ value: z.unknown(), checksum: sha256 })

export type MethodCandidate = z.infer<typeof methodCandidateSchema>
export type MethodImplementation = z.infer<typeof methodImplementationSchema>
export type MethodOrigin = z.infer<typeof originSchema>
export type MethodLineage = z.infer<typeof methodLineageSchema>
export type MethodRecipePin = z.infer<typeof methodRecipePinSchema>
export type MethodRecipeImplementation = z.infer<typeof implementationSchema>
export type MethodScope = z.infer<typeof scopeSchema>
export type MethodEvidenceEvent = z.infer<typeof evidenceEventSchema>
export type MethodProjection = MethodCandidate & { digest: string, lineage?: MethodLineage }
export type MethodEvidence = (z.infer<typeof currentEvent> | { kind: "used", source: "legacy-unlinked" }) &
  { digest: string, methodDigest: string }

export interface MethodMemoryOptions {
  /** The host's absolute project directory and project identity. */
  directory: string
  project: string
  enabled?: boolean
  recipePins?: readonly MethodRecipePin[]
}

type StoredMethod = z.infer<typeof methodSchema>
type Receipt = z.infer<typeof receiptSchema>
const candidateTable = ["candidates"]
const evidenceTable = ["evidence"]
const candidateCapacity = 128
const evidenceCapacity = 32
const receiptBytes = 8192
const receiptName = /^[a-f0-9]{64}\.json$/
const temporaryName = /^[a-f0-9-]{36}\.tmp$/

function methodKey({ candidate, lineage }: StoredMethod): string {
  return sha256Json(["v2-method", 1, candidate, lineage ?? null])
}

function scopeKey(scope: MethodScope): string {
  return sha256Json(["v2-method-scope", 1, scope])
}

function evidenceKey(scoped: string, methodDigest: string, kind: MethodEvidenceEvent["kind"]): string {
  const phase = kind === "used" || kind === "declined" ? "disposition" : kind
  return sha256Json(["v2-method-event", 1, scoped, methodDigest, phase])
}

function projectMethod(digest: string, { candidate, lineage }: StoredMethod): MethodProjection {
  return { ...candidate, digest, ...(lineage && { lineage }) }
}

function projectEvidence(digest: string, { methodDigest, event }: z.infer<typeof evidenceSchema>): MethodEvidence {
  if (event.kind === "used" && !("source" in event)) {
    return { kind: "used", source: "legacy-unlinked", methodDigest, digest }
  }
  return { ...event, methodDigest, digest }
}

function invalidReceipt(): never {
  throw new Error("METHOD_MEMORY_INVALID_RECEIPT")
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT"
}

async function hasBoundedFile(path: string): Promise<boolean> {
  let entry
  try { entry = await lstat(path) }
  catch (error) {
    if (missing(error)) return false
    throw error
  }
  if (!entry.isFile() || entry.size > receiptBytes) invalidReceipt()
  return true
}

/** Bounded immutable files, with one project mutex used only for admission and event ordering. */
class MethodReceipts {
  private readonly root: string[]
  constructor(private readonly directory: string, project: string) {
    this.root = [".opencode", "method-memory-v1", sha256Json(["v2-method-project", 1, directory, project])]
  }

  private path(parts: readonly string[]): string {
    const segments = [...this.root, ...parts]
    const path = resolveContainedPath(this.directory, ...segments)
    // A redirect can stay inside the checkout and still cross a project or scope boundary.
    if (path !== join(this.directory, ...segments)) invalidReceipt()
    return path
  }

  private checksum(parts: readonly string[], key: string, value: unknown): string {
    return sha256Json(["v2-method-receipt", 1, this.root, parts, key, value])
  }

  async read<S extends z.ZodType>(parts: readonly string[], key: string, schema: S) {
    const file = [...parts, key + ".json"]
    if (!await hasBoundedFile(this.path(file))) return
    const saved = await readReceipt(this.path(file), receiptSchema, receiptBytes).catch(invalidReceipt)
    if (!saved) invalidReceipt()
    const value = schema.safeParse(saved.value)
    if (!value.success || this.checksum(parts, key, value.data) !== saved.checksum) invalidReceipt()
    return { value: value.data, digest: saved.checksum }
  }

  prepare(parts: readonly string[], key: string, value: unknown): Receipt {
    const receipt = { value, checksum: this.checksum(parts, key, value) }
    if (Buffer.byteLength(JSON.stringify(receipt)) + 1 > receiptBytes) throw new Error("METHOD_MEMORY_RECEIPT_LIMIT")
    return receipt
  }

  async publish(parts: readonly string[], key: string, receipt: Receipt) {
    if (!await publishReceipt(this.path([...parts, key + ".json"]), receipt)) throw new Error("METHOD_MEMORY_CONFLICT")
  }

  async hasDirectory(parts: readonly string[]): Promise<boolean> {
    let entry
    try { entry = await lstat(this.path(parts)) }
    catch (error) {
      if (missing(error)) return false
      throw error
    }
    if (!entry.isDirectory()) invalidReceipt()
    return true
  }

  async entries(parts: readonly string[], capacity: number): Promise<string[]> {
    if (!await this.hasDirectory(parts)) return []
    const dir = await opendir(this.path(parts))
    const keys: string[] = []
    let scanned = 0
    try {
      for (let entry = await dir.read(); entry; entry = await dir.read()) {
        if (++scanned > capacity + 16) throw new Error("METHOD_MEMORY_CAPACITY")
        if (entry.isFile() && temporaryName.test(entry.name)) continue
        if (!entry.isFile() || !receiptName.test(entry.name)) invalidReceipt()
        keys.push(entry.name.slice(0, -5))
        if (keys.length > capacity) throw new Error("METHOD_MEMORY_CAPACITY")
      }
    } finally { await dir.close() }
    return keys.sort()
  }

  async locked<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(this.path([]), { recursive: true, mode: 0o700 })
    const lock = this.path(["admission.lock"])
    await hasBoundedFile(lock)
    await hasBoundedFile(this.path(["admission.lock.takeover"]))
    const mutex = await acquireFilesystemMutexAsync(lock, {
      owner: "v2-method-memory",
      leaseMs: 5_000,
      waitMs: 5_000,
    })
    try { return await operation() }
    finally { mutex.release() }
  }
}

/** The host validates owner, project and incident before supplying origins, scopes or observations. */
export class MethodMemory {
  readonly enabled: boolean
  private readonly receipts?: MethodReceipts
  private readonly recipePins = new Map<string, MethodRecipePin>()

  constructor(options: MethodMemoryOptions) {
    this.enabled = options.enabled === true
    if (!this.enabled) return
    const directory = canonicalDirectory(options.directory)
    const project = text(256).parse(options.project)
    if ((options.recipePins?.length ?? 0) > 32) throw new Error("METHOD_MEMORY_PIN_LIMIT")
    for (const pin of z.array(methodRecipePinSchema).parse(options.recipePins ?? [])) {
      if (this.recipePins.has(pin.methodDigest)) throw new Error("METHOD_MEMORY_DUPLICATE_PIN")
      this.recipePins.set(pin.methodDigest, pin)
    }
    this.receipts = new MethodReceipts(directory, project)
  }

  private async method(receipts: MethodReceipts, digest: string): Promise<StoredMethod | undefined> {
    const row = await receipts.read(candidateTable, digest, methodSchema)
    if (!row) return
    if (methodKey(row.value) !== digest) invalidReceipt()
    return row.value
  }

  async hasOrigin(digest: string, origin: MethodOrigin) {
    if (!this.receipts || !sha256.safeParse(digest).success) return false
    const stored = await this.method(this.receipts, digest)
    return !!stored && sha256Json(stored.origin) === sha256Json(originSchema.parse(origin))
  }

  /** First publication retains its host origin even if another incident proposes the same method. */
  async saveCandidate(input: unknown, origin: MethodOrigin, lineage?: MethodLineage,
    beforePublish?: () => Promise<void>): Promise<MethodProjection | undefined> {
    const receipts = this.receipts
    if (!receipts) return
    if (input && typeof input === "object") {
      if ("requiredRoles" in input && Array.isArray(input.requiredRoles) && input.requiredRoles.length > maxRoles) {
        throw new Error("METHOD_MEMORY_ROLE_LIMIT")
      }
      if ("excludeTerms" in input && Array.isArray(input.excludeTerms) && input.excludeTerms.length > maxExcludeTerms) {
        throw new Error("METHOD_MEMORY_EXCLUDE_TERM_LIMIT")
      }
    }
    const candidate = methodCandidateSchema.parse(input)
    candidate.requiredRoles.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)
    if (candidate.excludeTerms) {
      candidate.excludeTerms = [...new Set(candidate.excludeTerms.map(term => term.toLowerCase()))].sort()
    }
    const value = methodSchema.parse({ candidate, origin, lineage })
    const digest = methodKey(value)
    const receipt = receipts.prepare(candidateTable, digest, value)
    const existing = await this.getCandidate(digest)
    if (existing) return existing
    return receipts.locked(async () => {
      const winner = await this.getCandidate(digest)
      if (winner) return winner
      if (value.lineage) {
        const parent = await this.getCandidate(value.lineage.priorMethodDigest)
        if (!parent || (value.lineage.priorImplementationSha256 && !parent.recipeKind)) {
          throw new Error("METHOD_MEMORY_INVALID_LINEAGE")
        }
      }
      if ((await receipts.entries(candidateTable, candidateCapacity)).length >= candidateCapacity) {
        throw new Error("METHOD_MEMORY_CAPACITY")
      }
      await beforePublish?.()
      await receipts.publish(candidateTable, digest, receipt)
      return projectMethod(digest, value)
    })
  }

  async getCandidate(digest: string): Promise<MethodProjection | undefined> {
    const receipts = this.receipts
    if (!receipts || !sha256.safeParse(digest).success) return
    const value = await this.method(receipts, digest)
    if (!value) return
    const lineage = value.lineage
    if (lineage) {
      const parent = await this.method(receipts, lineage.priorMethodDigest)
      if (!parent || (lineage.priorImplementationSha256 && !parent.candidate.recipeKind)) invalidReceipt()
    }
    return projectMethod(digest, value)
  }

  async listCandidates(query: { decisionKind?: string, limit?: number, after?: string } = {}): Promise<MethodProjection[]> {
    const receipts = this.receipts
    if (!receipts) return []
    const { decisionKind, limit = 8, after } = querySchema.parse(query)
    const keys = await receipts.entries(candidateTable, candidateCapacity)
    const found: MethodProjection[] = []
    for (const digest of keys) {
      if (after !== undefined && digest <= after) continue
      const candidate = await this.getCandidate(digest)
      if (!candidate) invalidReceipt()
      if (decisionKind !== undefined && candidate.decisionKind !== decisionKind) continue
      found.push(candidate)
      if (found.length === limit) break
    }
    return found
  }

  async authorizeRecipe(methodDigest: string, implementation: MethodRecipeImplementation): Promise<boolean> {
    const requested = implementationSchema.safeParse(implementation)
    const pin = this.recipePins.get(methodDigest)
    if (!requested.success || !pin || pin.kind !== requested.data.kind ||
        pin.implementationSha256 !== requested.data.implementationSha256) return false
    const candidate = await this.getCandidate(methodDigest)
    return candidate?.recipeKind === pin.kind && candidate.implementation !== undefined
  }

  private async observation(receipts: MethodReceipts, scoped: string, key: string) {
    const row = await receipts.read([...evidenceTable, scoped], key, evidenceSchema)
    if (!row) return
    const { methodDigest, event, scopeKey } = row.value
    if (scopeKey !== scoped || evidenceKey(scoped, methodDigest, event.kind) !== key) invalidReceipt()
    return projectEvidence(row.digest, row.value)
  }

  /** Reported use only links a host-checked finding. Outcomes require an observed, pinned execution. */
  async recordEvidence(scope: MethodScope, methodDigest: string, event: MethodEvidenceEvent): Promise<MethodEvidence | undefined> {
    const receipts = this.receipts
    if (!receipts) return
    const scoped = scopeKey(scopeSchema.parse(scope))
    const input = evidenceEventSchema.parse(event)
    const value = {
      scopeKey: scoped,
      methodDigest: sha256.parse(methodDigest),
      event: input.kind === "used" ? { ...input, source: "model-reported" as const } : input,
    }
    const candidate = await this.getCandidate(value.methodDigest)
    if (!candidate) throw new Error("METHOD_MEMORY_UNKNOWN_METHOD")
    if (value.event.kind === "executed" && !await this.authorizeRecipe(methodDigest, {
      kind: "revision-replay", implementationSha256: value.event.implementationSha256,
    })) throw new Error("METHOD_MEMORY_RECIPE_NOT_PINNED")

    const table = [...evidenceTable, scoped]
    const key = evidenceKey(scoped, methodDigest, value.event.kind)
    const receipt = receipts.prepare(table, key, value)
    const prior = (kind: MethodEvidenceEvent["kind"]) =>
      this.observation(receipts, scoped, evidenceKey(scoped, methodDigest, kind))
    const readRetry = async () => {
      const existing = await receipts.read(table, key, evidenceSchema)
      if (!existing) return
      if (sha256Json(existing.value) !== sha256Json(value)) throw new Error("METHOD_MEMORY_CONFLICT")
      return projectEvidence(existing.digest, existing.value)
    }
    const existing = await readRetry()
    if (existing) return existing
    return receipts.locked(async () => {
      const winner = await readRetry()
      if (winner) return winner
      switch (value.event.kind) {
        case "declined":
          if (await prior("executed")) throw new Error("METHOD_MEMORY_CONFLICT")
          if (!await prior("suggested")) throw new Error("METHOD_MEMORY_MISSING_PREREQUISITE")
          break
        case "executed":
          if ((await prior("declined"))?.kind === "declined") throw new Error("METHOD_MEMORY_CONFLICT")
          break
        case "outcome":
          if (!await prior("executed")) throw new Error("METHOD_MEMORY_MISSING_PREREQUISITE")
          break
      }
      const entries = await receipts.entries(table, evidenceCapacity)
      if (entries.length >= evidenceCapacity) throw new Error("METHOD_MEMORY_CAPACITY")
      await receipts.publish(table, key, receipt)
      return projectEvidence(receipt.checksum, value)
    })
  }

  async listEvidence(scope: MethodScope, methodDigest?: string): Promise<MethodEvidence[]> {
    const receipts = this.receipts
    if (!receipts) return []
    const scoped = scopeKey(scopeSchema.parse(scope))
    const kinds = ["suggested", "used", "executed", "outcome"] as const
    if (methodDigest !== undefined) sha256.parse(methodDigest)
    const table = [...evidenceTable, scoped]
    if (methodDigest !== undefined && !await receipts.hasDirectory(table)) return []
    const keys = methodDigest === undefined ? await receipts.entries(table, evidenceCapacity)
      : kinds.map(kind => evidenceKey(scoped, methodDigest, kind))
    const byMethod = new Map<string, Map<MethodEvidenceEvent["kind"], MethodEvidence>>()
    for (const key of keys) {
      const row = await this.observation(receipts, scoped, key)
      if (!row) {
        if (methodDigest === undefined) invalidReceipt()
        continue
      }
      const events = byMethod.get(row.methodDigest) ?? new Map()
      events.set(row.kind, row)
      byMethod.set(row.methodDigest, events)
    }
    const result: MethodEvidence[] = []
    for (const digest of [...byMethod.keys()].sort()) {
      if (!await this.getCandidate(digest)) invalidReceipt()
      const events = byMethod.get(digest)!
      // A prerequisite published during the listing can be missed by the initial directory cursor.
      const reread = async (kind: MethodEvidenceEvent["kind"]) => {
        const row = await this.observation(receipts, scoped, evidenceKey(scoped, digest, kind))
        if (row) events.set(row.kind, row)
        return row
      }
      if (events.has("declined") && !events.has("suggested") && !await reread("suggested")) invalidReceipt()
      if (events.has("declined") && (events.has("used") || events.has("executed"))) invalidReceipt()
      if (events.has("outcome") && !events.has("executed") && !await reread("executed")) {
        const use = events.get("used") ?? await reread("used")
        if (use?.kind !== "used" || use.source !== "legacy-unlinked") invalidReceipt()
        // Earlier builds allowed a report alone to precede an outcome. Preserve the raw receipt.
        events.delete("outcome")
      }
      for (const kind of ["suggested", "used", "declined", "executed", "outcome"] as const) {
        const event = events.get(kind)
        if (event) result.push(event)
      }
    }
    return result
  }
}
