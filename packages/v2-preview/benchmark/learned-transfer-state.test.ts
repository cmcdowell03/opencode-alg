import { expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { matchedRoster, projectCheckpoint } from "./learned-transfer-state.ts"

test("each independent case sees every treatment and each treatment occupies each position once", () => {
  const roster = matchedRoster(["p", "q", "r"].map(id => ({ id })))
  expect(roster.map(row => row.arm)).toEqual(["build","alg-off","alg-on","alg-off","alg-on","build","alg-on","build","alg-off"])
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
