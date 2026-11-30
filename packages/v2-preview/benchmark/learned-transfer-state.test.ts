import { expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, readdir, rm, rmdir, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { matchedRoster, projectCheckpoint } from "./learned-transfer-state.ts"
import { MethodMemory } from "../src/method-memory.ts"

test("each independent case sees every treatment and each treatment occupies each position once", () => {
  const roster = matchedRoster(["p", "q", "r"].map(id => ({ id })))
  expect(roster.map(row => row.arm)).toEqual(["build","alg-off","alg-on","alg-off","alg-on","build","alg-on","build","alg-off"])
})

test("follow-up checkpoint requires exact qualified candidates and the authorized source scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "alg-qualified-checkpoint-"))
  try {
    const directory = join(root, "project"), project = "study-project"
    await mkdir(directory)
    const memory = new MethodMemory({directory, project, enabled: true})
    const scope = {sessionId: "source", incidentId: "prompt"}
    const origin = {sessionId: scope.sessionId, findingId: "finding", provenanceSha256: "a".repeat(64)}
    const save = async (decisionKind: string) => (await memory.saveCandidate({
      decisionKind, requiredRoles: [{name: "measurement", unit: "amp"}],
      applicability: "Compare the observation against the governing limit.",
      counterexample: "A reading from a different profile cannot establish the prerequisite.",
    }, origin))!.digest
    const qualified = await save("qualified")
    const other = await save("unqualified")
    const methods = join(directory, ".opencode", "method-memory-v1")
    const [projectKey] = await readdir(methods)
    const candidateFile = join(methods, projectKey!, "candidates", other + ".json")
    const originalBytes = await readFile(candidateFile)
    const checkpoint = await projectCheckpoint(directory, join(root, "archive"), join(root, "published"))
    const freeze = (qualified: string[]) => checkpoint.freezeQualified({project, qualified, scope})

    expect(await freeze([qualified])).toMatchObject({checkpoint: null, catalog: {status: "mismatch", extra: [other]}})
    expect(await freeze([qualified, other, "b".repeat(64)])).toMatchObject({
      checkpoint: null, catalog: {status: "mismatch", missing: ["b".repeat(64)]},
    })
    expect(await readFile(candidateFile)).toEqual(originalBytes)
    await expect(checkpoint.restore("alg-on")).rejects.toThrow()
    expect(await readdir(join(root, "published"))).toEqual([])

    const extraProject = join(methods, "c".repeat(64))
    await mkdir(extraProject)
    expect(await freeze([qualified, other])).toMatchObject({
      checkpoint: null, catalog: {status: "mismatch", unexpectedEntries: 1},
    })
    await rmdir(extraProject)
    await memory.recordEvidence(scope, qualified, {kind: "suggested"})
    const evidence = join(methods, projectKey!, "evidence")
    const extraScope = join(evidence, "d".repeat(64))
    await mkdir(extraScope)
    expect(await freeze([qualified, other])).toMatchObject({
      checkpoint: null, catalog: {status: "mismatch", unexpectedEntries: 1},
    })
    await rmdir(extraScope)

    const hidden = join(methods, projectKey!, "candidates", "00000000-0000-0000-0000-000000000001.tmp")
    await writeFile(hidden, "{}")
    expect(await freeze([qualified, other])).toMatchObject({
      checkpoint: null, catalog: {status: "mismatch", unexpectedEntries: 1},
    })
    await unlink(hidden)
    await writeFile(candidateFile, "{}")
    expect(await freeze([qualified, other])).toMatchObject({checkpoint: null, catalog: {status: "unverified"}})
    expect(await readFile(candidateFile, "utf8")).toBe("{}")
    await writeFile(candidateFile, originalBytes)

    const frozen = await freeze([qualified, other])
    expect(frozen.catalog).toMatchObject({status: "matched", digests: [qualified, other].sort()})
    expect(frozen.checkpoint?.files).toBe(3)
    await checkpoint.archiveState("source")
    expect(await checkpoint.restore("alg-on")).toEqual(frozen.checkpoint)
    expect(await readFile(candidateFile)).toEqual(originalBytes)
  } finally { await rm(root, {recursive: true, force: true}) }
})

test("only source methods cross forks; prior target edits and incident state are excluded", async () => {
  const root = await mkdtemp(join(tmpdir(), "alg-transfer-test-"))
  try {
    const project = join(root, "project")
    const state = join(project, ".opencode")
    const methods = join(state, "method-memory-v1")
    await mkdir(methods, {recursive: true})
    await writeFile(join(methods, "candidate"), "source")
    await writeFile(join(state, "history"), "source private")
    const checkpoint = await projectCheckpoint(project, join(root, "archive"))
    const original = await checkpoint.freeze()
    await checkpoint.archiveState("source")
    expect(await checkpoint.restore("build")).toBeNull()
    expect(await checkpoint.restore("alg-off")).toEqual(original)
    expect(await Bun.file(join(state, "history")).exists()).toBe(false)
    await writeFile(join(methods, "candidate"), "target edit")
    await expect(checkpoint.restore("alg-on")).rejects.toThrow()
    await checkpoint.archiveState("first")
    expect(await checkpoint.restore("alg-on")).toEqual(original)
    expect(await readFile(join(methods, "candidate"), "utf8")).toBe("source")
  } finally { await rm(root, {recursive: true, force: true}) }
})
