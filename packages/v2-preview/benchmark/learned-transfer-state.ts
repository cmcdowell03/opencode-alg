import assert from "node:assert/strict"
import { cp, lstat, mkdir, readdir, realpath, rename, writeFile } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import { canonicalDirectory } from "../../../src/paths.ts"
import { sha256Json } from "../../../src/persistence.ts"
import { fileDigest, sha256 } from "../acceptance/runtime.ts"
import { MethodMemory, type MethodScope } from "../src/method-memory.ts"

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

async function manifest(root: string, includeDirectories = false) {
  const rows: [string, string][] = []
  const directories: string[] = []
  async function walk(dir: string) {
    assert.ok((await lstat(dir)).isDirectory(), "Expected a directory in the method checkpoint")
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name), stat = await lstat(path)
      const key = relative(root, path).split(sep).join("/")
      if (stat.isDirectory()) {
        directories.push(key)
        await walk(path)
      }
      else {
        assert.ok(stat.isFile() && stat.nlink === 1, "Unexpected link or special file in method checkpoint")
        rows.push([key, await fileDigest(path)])
      }
    }
  }
  await walk(root)
  return { files: rows.length, sha256: sha256(JSON.stringify(includeDirectories ? {rows, directories} : rows)),
    rows, ...(includeDirectories && {directories}) }
}

const digestName = /^[a-f0-9]{64}$/
type CatalogPolicy = {project: string; qualified: readonly string[]; scope?: MethodScope}
type CatalogCheck = {
  status: "matched" | "mismatch" | "unverified"
  digests: string[] | null; missing: string[]; extra: string[]; unexpectedEntries: number | null
}

async function checkCatalog(directory: string, snapshot: Awaited<ReturnType<typeof manifest>>, policy: CatalogPolicy): Promise<CatalogCheck> {
  const projectKey = sha256Json(["v2-method-project", 1, canonicalDirectory(directory), policy.project])
  const candidates = projectKey + "/candidates"
  const evidence = projectKey + "/evidence"
  const scope = policy.scope && evidence + "/" + sha256Json(["v2-method-scope", 1, policy.scope])
  const directories = new Set([projectKey, candidates, ...(scope ? [evidence, scope] : [])])
  const digests: string[] = []
  let evidenceFiles = 0
  let unexpectedEntries = snapshot.directories!.filter(path => !directories.has(path)).length
  for (const [path] of snapshot.rows) {
    const slash = path.lastIndexOf("/")
    const table = path.slice(0, slash)
    const name = path.slice(slash + 1)
    if (slash < 0 || !name.endsWith(".json") || !digestName.test(name.slice(0, -5))) unexpectedEntries++
    else if (table === candidates) digests.push(name.slice(0, -5))
    else if (table === scope) evidenceFiles++
    else unexpectedEntries++
  }
  const qualified = new Set(policy.qualified), catalog = new Set(digests)
  const missing = [...qualified].filter(digest => !catalog.has(digest)).sort()
  const extra = digests.filter(digest => !qualified.has(digest))
  if (missing.length || extra.length || unexpectedEntries) return {status: "mismatch", digests, missing, extra, unexpectedEntries}

  // This reader uses the original project identity to verify receipt checksums and lineage.
  const store = new MethodMemory({directory, project: policy.project, enabled: true})
  for (const digest of digests) assert.equal((await store.getCandidate(digest))?.digest, digest)
  if (policy.scope && scope && snapshot.directories!.includes(scope)) {
    const events = await store.listEvidence(policy.scope)
    assert.equal(events.length, evidenceFiles)
    assert.ok(events.every(event => qualified.has(event.methodDigest)))
  }
  return {status: "matched", digests, missing, extra, unexpectedEntries}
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
  async function freezeVerified(policy?: CatalogPolicy) {
    assert.equal(expected, undefined)
    if (!await entry(current)) return {checkpoint: null, catalog: null}
    assert.equal(await realpath(state), state)
    const snapshot = await manifest(current, !!policy)
    const catalog = policy ? await checkCatalog(directory, snapshot, policy) : null
    if (catalog && catalog.status !== "matched") return {checkpoint: null, catalog}
    await cp(current, frozen, {recursive: true, errorOnExist: true, force: false})
    assert.deepEqual(await manifest(frozen, !!policy), snapshot)
    if (published) {
      const copy = join(published, "frozen-methods")
      await cp(frozen, copy, {recursive: true, errorOnExist: true, force: false})
      assert.deepEqual(await manifest(copy, !!policy), snapshot)
    }
    expected = snapshot
    return {checkpoint: {files: snapshot.files, sha256: snapshot.sha256}, catalog}
  }
  return {
    async freeze() {
      return (await freezeVerified()).checkpoint
    },
    async freezeQualified(policy: CatalogPolicy) {
      try {
        return await freezeVerified(policy)
      } catch {
        const catalog: CatalogCheck = {status: "unverified", digests: null, missing: [], extra: [], unexpectedEntries: null}
        return {checkpoint: null, catalog}
      }
    },
    archiveState,
    async restore(arm: TransferArm) {
      assert.equal(await entry(state), undefined, "Target inherited state from a different session")
      if (arm === "build") return null
      assert.ok(expected)
      assert.deepEqual(await manifest(frozen, !!expected.directories), expected)
      await mkdir(state, { mode: 0o700 })
      await cp(frozen, current, { recursive: true, errorOnExist: true, force: false })
      const restored = await manifest(current, !!expected.directories)
      assert.deepEqual(restored, expected)
      return {files: restored.files, sha256: restored.sha256}
    },
  }
}
