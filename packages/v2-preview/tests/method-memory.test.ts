import { expect, test } from "bun:test"
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { sha256Json } from "../../../src/persistence.ts"
import { MethodMemory, type MethodCandidate, type MethodRecipePin } from "../src/method-memory.ts"
import { bindRevisionReplayTemplate, type RevisionReplayTemplate } from "../src/revision-replay.ts"

const project = "demo-project"
const origin = { sessionId: "origin-session", findingId: "origin-finding", provenanceSha256: "a".repeat(64) }
const scope = { sessionId: "current-session", incidentId: "current-incident" }
const reportedUse = { kind: "used", findingId: "current-finding", provenanceSha256: "c".repeat(64) } as const
const engine = { kind: "revision-replay", implementationSha256: "b".repeat(64) } as const
const candidate: MethodCandidate = {
  decisionKind: "revision-replay",
  requiredRoles: [{ name: "measurement", unit: "mV" }, { name: "check", unit: "boolean" }],
  applicability: "Re-evaluate a measurement when a governing rule has changed.",
  counterexample: "A later rule has an unknown effective time.",
  recipeKind: "revision-replay",
}
const rule = {
  revision: "rev", scope: "scope", basis: "basis", unit: "unit", lower: "min", upper: "max",
  released: "published", effectiveFrom: "start", effectiveUntil: "end", clock: "clock", action: "disposition",
}
const template: RevisionReplayTemplate = {
  oldRule: rule,
  newRule: { ...rule, previousRevision: "parent" },
  measurement: { subject: "item", scope: "scope", basis: "basis", unit: "unit", value: "millivolts" },
  checks: [{ subject: "item", valid: "valid", independent: "independent", passed: "passed" }],
}

async function inProject(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "alg-method-memory-"))
  try { await run(directory) }
  finally { await rm(directory, { recursive: true, force: true }) }
}

function open(directory: string, recipePins: readonly MethodRecipePin[] = []) {
  return new MethodMemory({ directory, project, enabled: true, recipePins })
}

async function projectStorage(directory: string) {
  const root = join(directory, ".opencode", "method-memory-v1")
  const [key] = await readdir(root)
  return join(root, key!)
}

test("defaults off and does not create any local storage", async () => {
  await inProject(async directory => {
    const memory = new MethodMemory({ directory, project, recipePins: [{ ...engine, methodDigest: "a".repeat(64) }] })
    expect(await memory.saveCandidate(candidate, origin)).toBeUndefined()
    expect(await memory.listCandidates()).toEqual([])
    expect(await memory.getCandidate("a".repeat(64))).toBeUndefined()
    expect(await memory.authorizeRecipe("a".repeat(64), engine)).toBe(false)
    expect(await memory.recordEvidence(scope, "a".repeat(64), { kind: "suggested" })).toBeUndefined()
    expect(await memory.listEvidence(scope)).toEqual([])
    expect(await readdir(directory)).toEqual([])
  })
})

test("cold recall is canonical, project-scoped, and keeps the first host origin private", async () => {
  await inProject(async directory => {
    const first = (await open(directory).saveCandidate(candidate, origin))!
    const cold = open(directory)
    const duplicate = await cold.saveCandidate({
      ...candidate, requiredRoles: [...candidate.requiredRoles].reverse(),
    }, { ...origin, findingId: "another-finding" })
    expect(duplicate).toEqual(first)
    expect(await cold.getCandidate(first.digest)).toEqual(first)
    expect(await cold.listCandidates({ decisionKind: candidate.decisionKind })).toEqual([first])
    expect(await cold.listCandidates({ decisionKind: "other" })).toEqual([])
    expect(await cold.getCandidate("../outside")).toBeUndefined()
    expect(JSON.stringify(first)).not.toContain("origin-")
    expect(JSON.parse(await readFile(join(await projectStorage(directory), "candidates", first.digest + ".json"), "utf8"))
      .value.origin).toEqual(origin)

    const other = new MethodMemory({ directory, project: "other-project", enabled: true })
    expect(await other.listCandidates()).toEqual([])
    expect(await other.getCandidate(first.digest)).toBeUndefined()
    await expect(other.recordEvidence(scope, first.digest, { kind: "suggested" })).rejects.toThrow("UNKNOWN_METHOD")
  })
})

test("literal exclusions are canonical and preserve existing IDs when absent", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const legacy = { ...candidate, requiredRoles: [candidate.requiredRoles[1]!, candidate.requiredRoles[0]!] }
    const original = (await memory.saveCandidate(legacy, origin))!
    expect(original.digest).toBe(sha256Json(["v2-method", 1, legacy, null]))
    expect(original).not.toHaveProperty("excludeTerms")

    const first = (await memory.saveCandidate({ ...candidate, excludeTerms: ["Wafers", "Glass wafers", "wafers"] }, origin))!
    const cold = open(directory)
    const repeat = await cold.saveCandidate({ ...candidate, excludeTerms: ["glass wafers", "WAFERS"] }, origin)
    expect(repeat).toEqual(first)
    expect(first.digest).not.toBe(original.digest)
    expect(await cold.getCandidate(first.digest)).toMatchObject({ excludeTerms: ["glass wafers", "wafers"] })
    expect(await cold.getCandidate(original.digest)).toEqual(original)
    for (const excludeTerms of [[], ["wafer.*"], ["a  b"], ["x".repeat(49)]]) {
      await expect(cold.saveCandidate({ ...candidate, excludeTerms }, origin)).rejects.toThrow()
    }
    await expect(cold.saveCandidate({ ...candidate, excludeTerms: Array(9).fill("wafer") }, origin))
      .rejects.toThrow("EXCLUDE_TERM_LIMIT")
  })
})

test("authored adapters survive reopen, commit to the digest, and require their own exact pin", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const base = (await memory.saveCandidate({ ...candidate, implementation: { version: 1, template } }, origin))!
    const lineage = { priorMethodDigest: base.digest, priorImplementationSha256: engine.implementationSha256 }
    const adaptedTemplate = { ...template, measurement: { ...template.measurement, value: "freshVoltage" } }
    const adaptedInput = { ...candidate, implementation: { version: 1, template: adaptedTemplate } }
    const adapted = (await memory.saveCandidate(adaptedInput, origin, lineage))!
    expect(adapted.digest).not.toBe(base.digest)
    const sameLineage = (await memory.saveCandidate({ ...adaptedInput, implementation: { version: 1, template } }, origin, lineage))!
    expect(adapted.digest).not.toBe(sameLineage.digest)
    const cold = open(directory, [{ methodDigest: base.digest, ...engine }])
    expect(await cold.getCandidate(base.digest)).toEqual(base)
    expect(await cold.getCandidate(adapted.digest)).toEqual(adapted)
    const [pageOne] = await cold.listCandidates({ limit: 1 })
    expect(pageOne).toBeDefined()
    expect(await cold.listCandidates({ after: pageOne!.digest })).toHaveLength(2)
    expect(await memory.authorizeRecipe(base.digest, engine)).toBe(false)
    expect(await cold.authorizeRecipe(base.digest, engine)).toBe(true)
    expect(await cold.authorizeRecipe(base.digest, { ...engine, implementationSha256: "c".repeat(64) })).toBe(false)
    expect(await cold.authorizeRecipe(adapted.digest, engine)).toBe(false)
    expect(await open(directory, [{ methodDigest: adapted.digest, ...engine }]).authorizeRecipe(adapted.digest, engine)).toBe(true)
    const idea = (await memory.saveCandidate(candidate, origin))!
    const ideaPinned = open(directory, [{ methodDigest: idea.digest, ...engine }])
    expect(await ideaPinned.authorizeRecipe(idea.digest, engine)).toBe(false)
    await expect(ideaPinned.recordEvidence(scope, idea.digest, {
      kind: "executed", implementationSha256: engine.implementationSha256, resultSha256: "d".repeat(64),
    })).rejects.toThrow("RECIPE_NOT_PINNED")

    const recalled = (await cold.getCandidate(adapted.digest))!
    const bindings = bindRevisionReplayTemplate(recalled.implementation?.template, {
      oldRule: "fresh.json#previous", newRule: "fresh.json#current", measurement: "fresh.json#measurement",
      checks: ["fresh.json#verify"],
    })
    expect(bindings?.measurement.value).toEqual({ reference: "fresh.json#measurement", field: "freshVoltage" })
    expect(JSON.stringify(recalled)).not.toContain("fresh.json")
    await expect(memory.saveCandidate(candidate, origin, { priorMethodDigest: "0".repeat(64) }))
      .rejects.toThrow("INVALID_LINEAGE")
    await expect(memory.saveCandidate({ ...adaptedInput, approved: true }, origin)).rejects.toThrow()
    await expect(memory.saveCandidate({ ...adaptedInput, implementation: { version: 1,
      template: { ...template, measurement: { ...template.measurement, value: "old.json#measurement" } } } }, origin))
      .rejects.toThrow()
    await expect(memory.saveCandidate({ ...candidate, requiredRoles: Array(13).fill(candidate.requiredRoles[0]) }, origin))
      .rejects.toThrow("ROLE_LIMIT")
  })
})

test("rejects a valid but oversized serialized adapter before creating storage", async () => {
  await inProject(async directory => {
    const longFields = <T extends Record<string, string>>(fields: T) =>
      Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, "電".repeat(110) + field]))
    const large = {
      oldRule: longFields(template.oldRule),
      newRule: longFields(template.newRule),
      measurement: longFields(template.measurement),
      checks: Array.from({ length: 8 }, () => longFields(template.checks[0]!)),
    }
    await expect(open(directory).saveCandidate({ ...candidate, implementation: { version: 1, template: large } }, origin))
      .rejects.toThrow("RECEIPT_LIMIT")
    expect(await readdir(directory)).toEqual([])
  })
})

test("evidence is idempotent and keeps computed execution separate from outcome observations", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const { digest } = (await memory.saveCandidate({ ...candidate, implementation: { version: 1, template } }, origin))!
    const executed = { kind: "executed", implementationSha256: engine.implementationSha256,
      resultSha256: "d".repeat(64), outcome: "inconclusive", evidenceSha256: "e".repeat(64) } as const
    await expect(memory.recordEvidence(scope, digest, executed)).rejects.toThrow("RECIPE_NOT_PINNED")
    const pinned = open(directory, [{ methodDigest: digest, ...engine }])
    const suggestion = await pinned.recordEvidence(scope, digest, { kind: "suggested" })
    const observation = { ...executed, outcome: undefined, eligibility: "eligible", action: "unknown" } as const
    const receipt = await pinned.recordEvidence(scope, digest, observation)
    expect(await pinned.recordEvidence(scope, digest, observation)).toEqual(receipt)
    expect(receipt).toMatchObject(observation)
    expect(receipt).not.toHaveProperty("verified")
    await expect(pinned.recordEvidence(scope, digest, { ...observation, resultSha256: "f".repeat(64) })).rejects.toThrow("CONFLICT")
    await expect(pinned.recordEvidence(scope, digest, { kind: "declined" })).rejects.toThrow("CONFLICT")
    const cold = open(directory)
    const outcome = await cold.recordEvidence(scope, digest, {
      kind: "outcome", outcome: "inconclusive", evidenceSha256: "e".repeat(64),
    })
    if (!suggestion || !receipt || !outcome) throw new Error("Expected enabled method evidence")
    expect(await cold.listEvidence(scope, digest)).toEqual([suggestion, receipt, outcome])
    expect(await cold.listEvidence(scope)).toEqual([suggestion, receipt, outcome])
    for (const other of [{ ...scope, incidentId: "next-incident" }, { ...scope, sessionId: "next-session" }]) {
      expect(await cold.listEvidence(other)).toEqual([])
      await expect(cold.recordEvidence(other, digest, { kind: "outcome", outcome: "supported",
        evidenceSha256: "e".repeat(64) })).rejects.toThrow("MISSING_PREREQUISITE")
      await expect(cold.recordEvidence(other, digest, { kind: "declined" })).rejects.toThrow("MISSING_PREREQUISITE")
    }
    expect(await cold.listCandidates()).toHaveLength(1)
  })
})

test("persists reported use with the exact linked finding and no effectiveness claim", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const { digest } = (await memory.saveCandidate(candidate, origin))!
    const invalid = { ...reportedUse, outcome: "supported", evidenceSha256: reportedUse.provenanceSha256 }
    await expect(memory.recordEvidence(scope, digest, invalid)).rejects.toThrow()
    await expect(memory.recordEvidence(scope, digest, { ...reportedUse, provenanceSha256: "invalid" })).rejects.toThrow()
    const receipt = await memory.recordEvidence(scope, digest, reportedUse)
    if (!receipt) throw new Error("Expected enabled method evidence")
    expect(receipt).toEqual({ ...reportedUse, source: "model-reported", methodDigest: digest, digest: receipt.digest })

    const cold = open(directory)
    expect(await cold.recordEvidence(scope, digest, reportedUse)).toEqual(receipt)
    await expect(cold.recordEvidence(scope, digest, { ...reportedUse, findingId: "different-finding" })).rejects.toThrow("CONFLICT")
    await expect(cold.recordEvidence(scope, digest, { ...reportedUse, provenanceSha256: "f".repeat(64) })).rejects.toThrow("CONFLICT")
    await expect(cold.recordEvidence(scope, digest, { kind: "outcome", outcome: "supported",
      evidenceSha256: reportedUse.provenanceSha256 })).rejects.toThrow("MISSING_PREREQUISITE")
    expect(await cold.listEvidence(scope, digest)).toEqual([receipt])
    expect(await cold.listEvidence({ ...scope, incidentId: "unrelated" })).toEqual([])
  })
})

test("reads legacy use without inventing finding provenance or carrying forward an effectiveness claim", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const { digest: methodDigest } = (await memory.saveCandidate(candidate, origin))!
    const root = await projectStorage(directory)
    const scoped = sha256Json(["v2-method-scope", 1, scope])
    const table = join(root, "evidence", scoped)
    await mkdir(table, { recursive: true })
    const writeLegacy = async (kind: "used" | "outcome", phase: "disposition" | "outcome") => {
      const key = sha256Json(["v2-method-event", 1, scoped, methodDigest, phase])
      const value = { scopeKey: scoped, methodDigest, event: { kind, outcome: "supported", evidenceSha256: "e".repeat(64) } }
      const checksum = sha256Json([
        "v2-method-receipt", 1, [".opencode", "method-memory-v1", basename(root)],
        ["evidence", scoped], key, value,
      ])
      const file = join(table, key + ".json")
      const original = JSON.stringify({ value, checksum }) + "\n"
      await writeFile(file, original)
      return { file, checksum, original }
    }
    const use = await writeLegacy("used", "disposition")
    const outcome = await writeLegacy("outcome", "outcome")

    const cold = open(directory)
    expect(await cold.listEvidence(scope, methodDigest)).toEqual([
      { kind: "used", source: "legacy-unlinked", methodDigest, digest: use.checksum },
    ])
    await expect(cold.recordEvidence(scope, methodDigest, reportedUse)).rejects.toThrow("CONFLICT")
    expect(await readFile(use.file, "utf8")).toBe(use.original)
    expect(await readFile(outcome.file, "utf8")).toBe(outcome.original)
  })
})

test("concurrent writers keep one candidate and one mutually exclusive disposition", async () => {
  await inProject(async directory => {
    const one = open(directory)
    const two = open(directory)
    const [a, b] = await Promise.all([
      one.saveCandidate(candidate, origin),
      two.saveCandidate(candidate, { ...origin, findingId: "racing-finding" }),
    ])
    expect(a).toEqual(b)
    const digest = a!.digest
    const offers = await Promise.all([
      one.recordEvidence(scope, digest, { kind: "suggested" }),
      two.recordEvidence(scope, digest, { kind: "suggested" }),
    ])
    expect(offers[0]).toEqual(offers[1])
    const races = await Promise.allSettled([
      one.recordEvidence(scope, digest, reportedUse),
      two.recordEvidence(scope, digest, { kind: "declined" }),
    ])
    expect(races.filter(row => row.status === "fulfilled")).toHaveLength(1)
    expect(races.filter(row => row.status === "rejected")).toHaveLength(1)
    expect(await open(directory).listEvidence(scope, digest)).toHaveLength(2)
  })
})

test("rejects tampered, oversized and out-of-scope receipts", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const { digest } = (await memory.saveCandidate(candidate, origin))!
    const root = await projectStorage(directory)
    const target = join(root, "candidates", digest + ".json")
    const original = await readFile(target, "utf8")
    for (const invalid of [original.replace(origin.findingId, "altered"), "{", "x".repeat(8193)]) {
      await writeFile(target, invalid)
      await expect(memory.getCandidate(digest)).rejects.toThrow("INVALID_RECEIPT")
    }
    await writeFile(target, original)
    const evidence = await memory.recordEvidence(scope, digest, { kind: "suggested" })
    expect(evidence?.kind).toBe("suggested")
    const secondScope = { ...scope, incidentId: "next" }
    await memory.recordEvidence(secondScope, digest, { kind: "suggested" })
    const evidenceDir = join(root, "evidence")
    const [a, b] = await readdir(evidenceDir)
    const [from] = await readdir(join(evidenceDir, a!))
    const [to] = await readdir(join(evidenceDir, b!))
    await copyFile(join(evidenceDir, a!, from!), join(evidenceDir, b!, to!))
    const reads = await Promise.allSettled([memory.listEvidence(scope), memory.listEvidence(secondScope)])
    expect(reads.filter(row => row.status === "fulfilled")).toHaveLength(1)
    expect(reads.filter(row => row.status === "rejected")).toHaveLength(1)
    expect(await memory.listCandidates()).toHaveLength(1)
  })
})

test("fails closed if candidate storage is redirected or replaced by a regular file", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const { digest } = (await memory.saveCandidate(candidate, origin))!
    const root = join(directory, ".opencode")
    const offScope = join(directory, "other")
    await rename(root, offScope)
    try { await symlink(offScope, root, process.platform === "win32" ? "junction" : "dir") }
    catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      await writeFile(root, "invalid storage directory")
      expect(await memory.getCandidate(digest).catch(() => undefined)).toBeUndefined()
      expect(await memory.listCandidates().catch(() => [])).toEqual([])
      await expect(memory.saveCandidate(candidate, origin)).rejects.toThrow()
      return
    }
    await expect(memory.getCandidate(digest)).rejects.toThrow()
    await expect(memory.listCandidates()).rejects.toThrow()
  })
})

test("old investigations cannot exhaust a new incident's receipt quota", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const method = (await memory.saveCandidate(candidate, origin))!
    const history = join(await projectStorage(directory), "evidence")
    await mkdir(history, { recursive: true })
    for (let i = 0; i < 128; i++) await mkdir(join(history, i.toString(16).padStart(64, "0")))
    await memory.recordEvidence(scope, method.digest, { kind: "suggested" })
    expect((await memory.listEvidence(scope, method.digest)).map(row => row.kind)).toEqual(["suggested"])
  })
})

test("candidate quota admits at most one concurrent writer into the last slot", async () => {
  await inProject(async directory => {
    const memory = open(directory)
    const first = (await memory.saveCandidate(candidate, origin))!
    const table = join(await projectStorage(directory), "candidates")
    // Admission counts occupied names, including damaged records, without reopening their bodies.
    for (let index = 0; index < 126; index++) await writeFile(join(table, index.toString(16).padStart(64, "0") + ".json"), "{}")
    const raced = await Promise.allSettled([
      memory.saveCandidate({ ...candidate, decisionKind: "one" }, origin),
      open(directory).saveCandidate({ ...candidate, decisionKind: "two" }, origin),
    ])
    expect(raced.filter(row => row.status === "fulfilled")).toHaveLength(1)
    const blocked = raced.find(row => row.status === "rejected")
    expect(blocked?.reason.message).toBe("METHOD_MEMORY_CAPACITY")
    expect(await readdir(table)).toHaveLength(128)
    expect(await memory.saveCandidate(candidate, origin)).toEqual(first)
  })
})
