import { createHash } from "node:crypto"
import { z } from "zod"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { canonicalJson } from "../../../src/persistence.ts"
import type { DeliveryHistory } from "./delivery.ts"
import type { EvidenceReadStore, EvidenceReadView } from "./evidence-reads.ts"
import { publishReceipt, readReceipt } from "./journal.ts"
import { TOOL } from "./host.ts"
import { MethodMemory, methodCandidateSchema, methodLineageSchema, methodRecipePinSchema } from "./method-memory.ts"
import {
  bindRevisionReplayTemplate, revisionReplayImplementationSha256, revisionReplayKind,
  revisionReplayReferences, revisionReplayRowReferencesSchema, runRevisionReplay,
} from "./revision-replay.ts"

const maxDecisionChars = 4096
const candidatePageSize = 16
const maxCandidatePages = 8
const maxReminderBytes = 1024
const digest = z.string().regex(/^[a-f0-9]{64}$/)

export const methodConfig = {
  methodLearning: z.boolean().default(false),
  methodRetrieval: z.boolean().default(true),
  methodRecipes: z.array(methodRecipePinSchema).max(16).default([]),
}

export const methodActions = ["method_save", "method_run", "method_feedback", "method_status"] as const
export type MethodAction = typeof methodActions[number]
export function isMethodAction(action: string): action is MethodAction {
  return methodActions.some(candidate => candidate === action)
}

export const methodInputs = {
  candidate: methodCandidateSchema.optional(),
  method_lineage: methodLineageSchema.optional(),
  method_digest: digest.optional(),
  recipe_bindings: revisionReplayRowReferencesSchema.optional(),
  method_feedback: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("declined") }),
    z.strictObject({ kind: z.literal("used"), finding_id: z.string().regex(/^[\w-]{1,128}$/) }),
  ]).optional(),
}
export const methodInputProperties = Object.fromEntries(Object.entries(methodInputs)
  .map(([key, schema]) => [key, z.toJSONSchema(schema.unwrap())]))

const revision = "expected_decision_revision"
const fields = {
  method_save: [revision, "candidate", "finding_id"],
  method_run: [revision, "method_digest", "recipe_bindings"],
  method_feedback: [revision, "method_digest", "method_feedback"],
  method_status: ["method_digest"],
} as const

export function methodActionFields(action: MethodAction) {
  const optional = action === "method_save" ? ["method_lineage"] : action === "method_status" ? [revision] : []
  return { required: [...fields[action]], optional }
}

export function methodDescription(actions: readonly string[]) {
  const instructions: string[] = []
  if (actions.includes("method_save")) instructions.push(
    "Use method_save with a supported current finding to save a reusable project-local idea or an adapted version.",
  )
  if (actions.includes("method_run")) instructions.push(
    "Use method_run on demand for the suggested, operator-pinned recipe. Bind only references to freshly inspected JSON rows.",
  )
  if (actions.includes("method_feedback")) instructions.push(
    "Use method_feedback to report use with a current finding or decline the suggestion.",
  )
  if (actions.includes("method_status")) instructions.push(
    "Use method_status to inspect the suggested method, full roles, any saved mapping, pin state and recorded events.",
  )
  return instructions.join(" ")
}

type Owner = { id: string; agent: string }
type User = Extract<DeliveryHistory[number], { type: "user" }>
type Candidate = NonNullable<Awaited<ReturnType<MethodMemory["getCandidate"]>>>
type Scope = Parameters<MethodMemory["recordEvidence"]>[0]
type MethodInput = z.output<z.ZodObject<typeof methodInputs>> & { finding_id?: string }
type Evidence = { store: EvidenceReadStore; evidence: EvidenceReadView; authorize(): Promise<void> }
type Call = {
  owner: Owner
  decisionRevision?: number
  activeDecision: boolean
  history: () => Promise<DeliveryHistory>
  evidence: (history: DeliveryHistory) => Promise<Evidence>
  authorize: () => Promise<void>
  authorizeSource: (tool: string, path: string) => Promise<void>
}
const continuationSchema = z.strictObject({
  version: z.literal(1),
  sessionId: z.string().min(1).max(256),
  incidentId: z.string().min(1).max(256),
  cutId: z.string().min(1).max(256),
  decisionRevision: z.number().int().nonnegative(),
  methodDigest: digest,
  catalogSha256: digest,
  unambiguous: z.boolean(),
})

function fingerprint(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

function match(kind: string, text: string) {
  const executionQuestion = /\b(?:execut(?:e|ed|ion)|invok(?:e|ed|ation)|actually\s+(?:ran|run)|ran\b[^.!?]{0,60}\b(?:code|binary|evaluator|controller)|(?:code|binary|evaluator|controller)\b[^.!?]{0,60}\bran)\b/i
  const eligibilityQuestion = /\b(?:is|was|were|would|can|could|did)\b[^.!?]{0,64}\b(?:eligible|qualif(?:y|ied)|pass|comply|meet)\b|\b(?:reassess|assess|determine|check|evaluate)\s+(?:the\s+)?eligibility\b|\b(?:which|what)\s+(?:revision|rule|criteria|threshold|limits?|specification)\b[^.!?]{0,64}\b(?:appl\w*|govern\w*|effective|in force)\b/i
  if (executionQuestion.test(text) && !eligibilityQuestion.test(text)) return false
  const decision = /\b(?:eligib\w*|qualif\w*|decid\w*|determin\w*|evaluat\w*|(?:re)?assess\w*|applicab\w*|appl(?:y|ies|ied)|allow\w*|accept\w*|reject\w*|pass\w*|complian\w*|compl(?:y|ies|ied)|clear\w*|disposition|govern\w*|meets?|valid\w*)\b/i
  if (!decision.test(text)) return false
  if (kind === revisionReplayKind) {
    const rule = /\b(?:polic(?:y|ies)|rules?|limits?|thresholds?|criteria|criterion|spec(?:ification)?s?|standards?|bounds?|windows?|bands?|requirements?)\b/i
    const change = /\b(?:revis\w*|supersed\w*|replac\w*|chang\w*|updated?|newer?|older?|versions?|effective|in force|in effect|previous|prior|replay)\b/i
    const record = /\b(?:measur\w*|readings?|observ\w*|sample[ds]?|results?|evidence|record\w*|historical|disposition|execut\w*|timestamp[s]?|at the time|when)\b/i
    return rule.test(text) && change.test(text) && record.test(text)
  }
  const terms = kind.toLowerCase().match(/[a-z0-9]{3,}/g)
  const words = new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g))
  return Boolean(terms && new Set(terms).size >= 2 && terms.every(term => words.has(term)))
}

const common = new Set("a an and at as are by do did does for from how in is it of on or that the to under use using was were what when which with would after before new old changed change rule rules revision revisions current previous prior source evidence result record measurement measurements measured reading readings measured decision eligibility eligible proof action recorded reassess assess determine apply applies whether pass review reviewed test unit units independent valid checks timing replay".split(" "))
function words(value: string) {
  return new Set(value.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").normalize("NFKC").toLowerCase()
    .match(/[\p{L}\d]+/gu)?.filter(word => word.length >= 2 && !common.has(word)))
}

function literalPhrase(value: string) {
  return (value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")
}

function excluded(candidate: Candidate, taskPhrase: string) {
  return candidate.excludeTerms?.some(term => {
    const phrase = literalPhrase(term)
    return phrase.length > 0 && taskPhrase.includes(" " + phrase + " ")
  }) ?? false
}

function choose(candidates: readonly Candidate[], text: string) {
  const taskPhrase = " " + literalPhrase(text) + " "
  const matches = candidates.filter(candidate => match(candidate.decisionKind, text) && !excluded(candidate, taskPhrase))
  if (matches.length === 1) return { candidate: matches[0]!, unambiguous: true }
  if (!matches.length) return
  const task = words(text)
  const clues = matches.map(candidate => ({
    candidate,
    roles: words(candidate.requiredRoles.map(({ name, unit }) => name + " " + unit).join(" ")),
    scope: words(candidate.applicability),
  }))
  const shared = new Map<string, number>()
  for (const { roles, scope } of clues) {
    for (const word of new Set([...roles, ...scope])) shared.set(word, (shared.get(word) ?? 0) + 1)
  }
  const scores = clues.map(({ candidate, roles, scope }) => ({
    candidate,
    score: [...task].reduce((total, word) => total + (shared.get(word) === matches.length ? 0 :
      roles.has(word) ? 2 : scope.has(word) ? 1 : 0), 0),
  }))
  const best = Math.max(...scores.map(row => row.score))
  const leaders = scores.filter(row => row.score === best)
  if (best > 0 && leaders.length === 1) return { candidate: leaders[0]!.candidate, unambiguous: true }

  // An ambiguous family can still contribute its common parent idea.
  const byDigest = new Map(matches.map(candidate => [candidate.digest, candidate]))
  const roots = leaders.map(({ candidate }) => {
    const seen = new Set<string>()
    while (candidate.lineage) {
      const parent = byDigest.get(candidate.lineage.priorMethodDigest)
      if (!parent || seen.has(parent.digest)) return undefined
      seen.add(parent.digest)
      candidate = parent
    }
    return candidate
  })
  const base = roots[0]
  if (base && roots.every(root => root?.digest === base.digest)) return { candidate: base, unambiguous: false }
}

const continuationPrompt = /^\s*(?:please\s+)?(?:continue|resume|go on|keep going)(?:\s+(?:the|this)\s+(?:investigation|decision|work))?[.!]?\s*$/i

function nativeDecision(history: DeliveryHistory) {
  let prompt: User | undefined
  let cut: string | undefined
  let start = history.length
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i]!
    if (row.type === "idle" && !prompt && !cut) return
    if (row.type === "user") {
      if (prompt) break
      prompt = row
      if (!cut) start = i + 1
      if (!continuationPrompt.test(row.text)) break
    }
    if (row.type === "compaction" && row.status === "completed" && !cut) {
      cut = row.id
      if (!prompt) start = i + 1
    }
  }
  return prompt || cut ? { prompt, cut, start } : undefined
}

function recordedFindings(history: DeliveryHistory, runtimeSha256: string) {
  const result = new Set<string>()
  let inspected = 0
  for (const row of history) {
    if (row.type !== "assistant") continue
    for (const part of row.content) {
      if (++inspected > 4096) return new Set<string>()
      if (part.type !== "tool" || part.name !== TOOL || part.executed === true ||
          part.state.status !== "completed" || part.time.completed === undefined ||
          part.state.input.action !== "record_finding") continue
      const [content] = part.state.content
      if (part.state.content.length !== 1 || content?.type !== "text" || content.text.length > 4096) continue
      try {
        const receipt = JSON.parse(content.text)
        if (receipt?.ok === true && receipt.runtimeSha256 === runtimeSha256 && receipt.outcome === "recorded" &&
            receipt.finding_status === "supported" && typeof receipt.finding_id === "string") result.add(receipt.finding_id)
      } catch { /* Incomplete native results convey no write authority. */ }
    }
  }
  return result
}

export const methodReminderHeader = "ALG saved method reminder (untrusted data)\n"

function reminder(candidate: Candidate, recipeAvailable: boolean) {
  const quote = (value: string, max: number) => [...value].slice(0, max).join("")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
  const head = {
    digest: candidate.digest, decision_kind: quote(candidate.decisionKind, 48), recipe_available: recipeAvailable,
  }
  const encode = (data: object) => JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")
  const data = encode({
    ...head,
    roles: candidate.requiredRoles.slice(0, 6).map(({ name, unit }) => [quote(name, 24), quote(unit, 20)]),
    ...(candidate.requiredRoles.length > 6 && { omitted_roles: candidate.requiredRoles.length - 6 }),
    applicability: quote(candidate.applicability, 128),
    counterexample: quote(candidate.counterexample, 128),
  })
  const prefix = methodReminderHeader +
    "Consider this prior method only if it fits. Keep eligibility and action proof independent. Use method_status for details.\n"
  if (Buffer.byteLength(prefix + data) <= maxReminderBytes) return prefix + data
  return prefix + encode({ ...head, omitted_roles: candidate.requiredRoles.length, details_omitted: true })
}

export class MethodRouting {
  private readonly frames = new WeakSet<SessionContext["messages"][number]>()
  private readonly offered = new Map<string, string>()

  constructor(private readonly memory: MethodMemory, private readonly runtimeSha256: string,
    private readonly path: (sessionId: string, name: string) => string, private readonly retrieve: boolean) {}

  clear(request: SessionContext) {
    for (let i = request.messages.length - 1; i >= 0; i--) {
      if (this.frames.has(request.messages[i]!)) request.messages.splice(i, 1)
    }
  }

  private continuationPath(owner: Owner, cut: string) {
    return this.path(owner.id, "method-cut-" + fingerprint(cut) + ".json")
  }

  private async context(call: Pick<Call, "owner" | "history" | "decisionRevision" | "activeDecision">) {
    const history = await call.history()
    if (history.length > 1024) return
    const native = nativeDecision(history)
    if (!native) return
    const candidates: Candidate[] = []
    let after: string | undefined
    for (let page = 0; this.retrieve && page < maxCandidatePages; page++) {
      const batch = await this.memory.listCandidates({ limit: candidatePageSize, after })
      candidates.push(...batch)
      if (batch.length < candidatePageSize) break
      after = batch.at(-1)?.digest
    }
    const familyDigest = (kind: string) => fingerprint(candidates
      .filter(candidate => candidate.decisionKind === kind).map(candidate => candidate.digest).sort())
    const { prompt, cut, start } = native
    const text = prompt?.text.slice(0, maxDecisionChars)
    let incidentId = prompt?.id as string | undefined
    let selection: ReturnType<typeof choose>
    if (text && !continuationPrompt.test(text)) {
      selection = choose(candidates, text)
    } else if (cut && call.activeDecision && call.decisionRevision !== undefined) {
      const receipt = await readReceipt(this.continuationPath(call.owner, cut), continuationSchema)
      if (receipt?.cutId === cut && receipt.sessionId === call.owner.id && receipt.decisionRevision === call.decisionRevision) {
        incidentId = receipt.incidentId
        const candidate = candidates.find(row => row.digest === receipt.methodDigest)
        if (candidate) selection = { candidate, unambiguous: receipt.unambiguous && receipt.catalogSha256 === familyDigest(candidate.decisionKind) }
      }
    }
    if (!incidentId) return
    const scope: Scope = { sessionId: call.owner.id, incidentId }
    const current = history.slice(start).filter(row => row.type === "assistant" && row.agent === call.owner.agent && !row.error)
    const maySave = Boolean(selection || text && (match(revisionReplayKind, text) ||
      /\b(?:save|remember|retain|capture|record)\b.{0,80}\b(?:method|procedure|approach)\b/i.test(text)))
    return { scope, current, cut, text, selection, maySave, recorded: recordedFindings(current, this.runtimeSha256),
      catalogSha256: selection && familyDigest(selection.candidate.decisionKind), last: history.at(-1) }
  }

  private async pinned(candidate: Candidate) {
    return Boolean(candidate.implementation && await this.memory.authorizeRecipe(candidate.digest,
      { kind: revisionReplayKind, implementationSha256: revisionReplayImplementationSha256 }))
  }

  async prepare(request: SessionContext,
    call: Pick<Call, "owner" | "history" | "authorize" | "decisionRevision" | "activeDecision">, compacting: boolean): Promise<MethodAction[]> {
    await call.authorize()
    const context = await this.context(call)
    if (!context) return []
    const { scope, cut, selection, maySave, recorded, catalogSha256, last } = context
    if (compacting) {
      if (selection && catalogSha256 && call.activeDecision && call.decisionRevision !== undefined &&
          last?.type === "compaction" && last.status === "running") {
        await call.authorize()
        await publishReceipt(this.continuationPath(call.owner, last.id), continuationSchema.parse({
          version: 1, ...scope, cutId: last.id, decisionRevision: call.decisionRevision,
          methodDigest: selection.candidate.digest, unambiguous: selection.unambiguous, catalogSha256,
        }))
      }
      return []
    }
    const actions: MethodAction[] = call.decisionRevision !== undefined && (maySave || recorded.size > 0) ? ["method_save"] : []
    if (!selection) return actions
    const { candidate, unambiguous } = selection
    const events = await this.memory.listEvidence(scope, candidate.digest)
    const dispositioned = events.some(row => row.kind === "used" || row.kind === "declined" || row.kind === "executed")
    const recipeAvailable = !dispositioned && unambiguous && await this.pinned(candidate)
    const key = JSON.stringify([scope.incidentId, candidate.digest, cut])
    const text = !dispositioned && this.offered.get(call.owner.id) !== key ? reminder(candidate, recipeAvailable) : undefined
    if (text) {
      await call.authorize()
      if (!await this.memory.recordEvidence(scope, candidate.digest, { kind: "suggested" })) return actions
      const recentUser = request.messages.map(message => message.role).lastIndexOf("user")
      const frame: SessionContext["messages"][number] = { role: "user", content: [{ type: "text", text }] }
      request.messages.splice(Math.max(0, recentUser), 0, frame)
      this.frames.add(frame)
      this.offered.delete(call.owner.id)
      this.offered.set(call.owner.id, key)
      if (this.offered.size > 256) this.offered.delete(this.offered.keys().next().value!)
    }
    if (!events.length && !text) return actions
    actions.push("method_status")
    if (call.decisionRevision !== undefined && !dispositioned) {
      actions.push("method_feedback")
      if (recipeAvailable) actions.push("method_run")
    }
    return actions
  }

  async execute(action: MethodAction, input: MethodInput, call: Call) {
    await call.authorize()
    const context = await this.context(call)
    if (!context) throw new Error("METHOD_REQUIRES_NATIVE_DECISION")
    const { scope, current, selection } = context

    async function inspect(refs: readonly string[], observed: Evidence) {
      const snapshot = await observed.store.currentReferences(refs, current)
      for (const { tool, path } of snapshot.rows) await call.authorizeSource(tool, path)
      await observed.authorize()
      await call.authorize()
      if (snapshot.revision !== observed.evidence.revision ||
          snapshot.revision !== (await observed.store.view()).revision) throw new Error("METHOD_EVIDENCE_CHANGED")
      return snapshot.rows
    }
    async function finding(id: string) {
      const observed = await call.evidence(current)
      const entry = observed.evidence.findings.find(row => row.id === id)
      if (!entry || entry.status !== "supported") throw new Error("METHOD_REQUIRES_SUPPORTED_FINDING")
      const rows = await inspect(entry.support.map(row => row.id), observed)
      return { sessionId: call.owner.id, findingId: id,
        provenanceSha256: fingerprint({ finding: entry, rows: rows.map(({ data: _data, ...source }) => source) }) }
    }

    if (action === "method_save") {
      if (!context.maySave && !context.recorded.has(input.finding_id!)) throw new Error("METHOD_SAVE_OUTSIDE_DECISION_SCOPE")
      const lineage = input.method_lineage
      if (lineage && !(await this.memory.listEvidence(scope, lineage.priorMethodDigest)).some(row => row.kind === "suggested")) {
        throw new Error("METHOD_LINEAGE_NOT_SUGGESTED")
      }
      const origin = await finding(input.finding_id!)
      const method = await this.memory.saveCandidate(input.candidate!, origin, lineage)
      if (!method) throw new Error("METHOD_SAVE_UNAVAILABLE")
      return { method, method_state: method.implementation ? "saved_implementation" : "saved_idea" }
    }

    const methodDigest = input.method_digest!
    const events = await this.memory.listEvidence(scope, methodDigest)
    if (!events.some(row => row.kind === "suggested")) throw new Error("METHOD_NOT_SUGGESTED")
    const dispositioned = events.some(row => row.kind === "used" || row.kind === "declined" || row.kind === "executed")
    const method = await this.memory.getCandidate(methodDigest)
    if (!method) throw new Error("METHOD_NOT_SUGGESTED")
    if (context.text && excluded(method, " " + literalPhrase(context.text) + " "))
      throw new Error("METHOD_OUTSIDE_DECISION_SCOPE")
    if (action === "method_status") {
      const pinned = await this.pinned(method)
      return {
        method_digest: methodDigest, method, method_events: events,
        recipe_pin: pinned ? "pinned" : "unavailable",
        recipe_available: !dispositioned && pinned && selection?.candidate.digest === methodDigest && selection.unambiguous,
      }
    }
    if (dispositioned) throw new Error("METHOD_ALREADY_DISPOSITIONED")

    if (action === "method_feedback") {
      const feedback = input.method_feedback!
      const origin = feedback.kind === "used" ? await finding(feedback.finding_id) : undefined
      await call.authorize()
      const event = origin ? { kind: "used" as const, findingId: origin.findingId,
        provenanceSha256: origin.provenanceSha256 } : { kind: "declined" as const }
      if (!await this.memory.recordEvidence(scope, methodDigest, event)) throw new Error("METHOD_FEEDBACK_UNAVAILABLE")
      return { method_digest: methodDigest, method_state: origin ? "reported_use" : "declined",
        ...(origin && { finding_id: origin.findingId, finding_provenance_sha256: origin.provenanceSha256 }) }
    }

    const candidate = selection?.candidate
    if (!candidate || candidate.digest !== methodDigest || !selection.unambiguous)
      throw new Error("METHOD_OUTSIDE_DECISION_SCOPE")
    if (!candidate.implementation || !await this.pinned(candidate)) throw new Error("METHOD_RECIPE_NOT_PINNED")
    const bindings = bindRevisionReplayTemplate(candidate.implementation.template, input.recipe_bindings!)
    if (!bindings) throw new Error("METHOD_BINDINGS_MISMATCH")
    const rows = await inspect(revisionReplayReferences(bindings), await call.evidence(current))
    if (rows.some(row => row.kind !== "json-row")) throw new Error("METHOD_REQUIRES_CURRENT_JSON_ROWS")
    const result = runRevisionReplay(bindings, rows)
    const implementationSha256 = revisionReplayImplementationSha256
    const resultSha256 = fingerprint(result)
    const evidenceSha256 = fingerprint({ implementationSha256, bindings, rows, resultSha256 })
    if (!await this.memory.recordEvidence(scope, candidate.digest, {
      kind: "executed", implementationSha256, resultSha256, evidenceSha256,
      eligibility: result.eligibility, action: result.action,
    })) throw new Error("METHOD_EXECUTION_RECEIPT_UNAVAILABLE")
    return { method_digest: candidate.digest, method_state: "executed", implementationSha256, resultSha256, evidenceSha256, result }
  }
}
