import assert from "node:assert/strict"
import { cp, lstat, mkdir, readdir, realpath, rename, writeFile } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"

const memoryDir = "method-memory-v1"
export const transferArms = ["build", "alg-off", "alg-on"] as const
export type TransferArm = typeof transferArms[number]

/** Rotate presentation order independently of the model or outcomes. */
export function matchedRoster(cases: readonly { id: string }[]) {
  assert.equal(cases.length, 3)
  assert.equal(new Set(cases.map(item => item.id)).size, 3)
  return cases.flatMap(({ id }, index) => transferArms.map((_, offset) => ({
    id, arm: transferArms[(index + offset) % transferArms.length]!,
  })))
}

async function entry(path: string) {
  try { return await lstat(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
}

async function manifest(root: string) {
  const rows: [string, string][] = []
  async function walk(dir: string) {
    assert.ok((await lstat(dir)).isDirectory(), "Expected a directory in the method checkpoint")
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name), stat = await lstat(path)
      if (stat.isDirectory()) await walk(path)
      else {
        assert.ok(stat.isFile() && stat.nlink === 1, "Unexpected link or special file in method checkpoint")
        rows.push([relative(root, path).split(sep).join("/"), await fileDigest(path)])
      }
    }
  }
  await walk(root)
  return { files: rows.length, sha256: sha256(JSON.stringify(rows)), rows }
}

/** Always keep the same project ID and canonical directory. Provider homes are owned separately. */
export async function projectCheckpoint(project: string, archive: string, published?: string) {
  const directory = await realpath(project)
  await mkdir(archive, { mode: 0o700 })
  const archivePath = await realpath(archive)
  assert.ok(!archivePath.startsWith(directory + sep) && archivePath !== directory)
  const state = join(directory, ".opencode")
  const frozen = join(archivePath, "frozen-methods")
  const current = join(state, memoryDir)
  let expected: Awaited<ReturnType<typeof manifest>> | undefined
  if (published) await mkdir(published, {mode: 0o700})
  async function archiveState(label: string) {
    assert.match(label, /^[a-z0-9-]+$/)
    const stat = await entry(state)
    if (!stat) {
      if (published) await writeFile(join(published, label + ".json"), JSON.stringify({statePresent: false}), {flag: "wx", mode: 0o600})
      return
    }
    assert.ok(stat.isDirectory() && await realpath(state) === state, "Invalid project state directory")
    const destination = join(archivePath, "after-" + label)
    assert.equal(await entry(destination), undefined)
    await rename(state, destination)
    if (published) await writeFile(join(published, label + ".json"), JSON.stringify({statePresent: true,
      ...await manifest(destination)}), {flag: "wx", mode: 0o600})
  }
  return {
    async freeze() {
      assert.equal(expected, undefined)
      if (!await entry(current)) return null
      assert.equal(await realpath(state), state)
      expected = await manifest(current)
      await cp(current, frozen, {recursive: true, errorOnExist: true, force: false})
      assert.deepEqual(await manifest(frozen), expected)
      if (published) {
        const copy = join(published, "frozen-methods")
        await cp(frozen, copy, {recursive: true, errorOnExist: true, force: false})
        assert.deepEqual(await manifest(copy), expected)
      }
      return {files: expected.files, sha256: expected.sha256}
    },
    archiveState,
    async restore(arm: TransferArm) {
      assert.equal(await entry(state), undefined, "Target inherited state from a different session")
      if (arm === "build") return null
      assert.ok(expected)
      assert.deepEqual(await manifest(frozen), expected)
      await mkdir(state, { mode: 0o700 })
      await cp(frozen, current, { recursive: true, errorOnExist: true, force: false })
      const restored = await manifest(current)
      assert.deepEqual(restored, expected)
      return {files: restored.files, sha256: restored.sha256}
    },
  }
}
