import assert from "node:assert/strict"
import { readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileDigest, runtimeIdentity, sha256 } from "../acceptance/runtime.ts"
import { learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { matchedRoster } from "./learned-transfer-state.ts"

export const writeOnce = (path: string, value: unknown) =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 })

export async function transferProtocol(binary: string, bundle: string, version: string, model: string, limits: object) {
  const {host: {platform, arch}, ...runtime} = await runtimeIdentity(binary, bundle, version)
  const preview = join(import.meta.dir, "..")
  const code: [string, string][] = []
  // Include shared host, observer and fixture code even when only used by one transport.
  for (const group of ["acceptance", "benchmark"]) {
    const files = await readdir(join(preview, group))
    for (const name of files.sort()) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue
      const path = group + "/" + name
      code.push([path, sha256((await readFile(join(preview, path), "utf8")).replace(/\r\n/g, "\n"))])
    }
  }
  const cases = [learningSource, ...learningTargets].map(packet => ({
    id: packet.id, promptSha256: sha256(packet.prompt), sources: packet.sources.map(source => ({
      path: source.path, sha256: sha256(source.content),
    })),
  }))
  return {
    format: "learned-transfer-pilot-v1", platform, arch, runtime, bun: Bun.version, model, limits, cases,
    packageLock: await fileDigest(join(preview, "package-lock.json")),
    protocolSha256: sha256((await readFile(join(preview, "benchmark/learned-transfer.md"), "utf8")).replace(/\r\n/g, "\n")),
    harnessSha256: sha256(JSON.stringify(code)), roster: matchedRoster(learningTargets),
    primary: "arm-blind source-backed disposition, missing evidence and unsupported claims",
    sourceGate: "passing source answer and at least one stored candidate with a prior acknowledged supported finding and a passing source-only procedure rubric",
    stop: "no source transfer without source gate; stop on apparatus or budget failure; no automatic paid retries",
    manualCompactions: 0, recipes: [], targetHistory: "identical public source question, rows and final answer",
  }
}

export async function requireFrozen(path: string, expected: unknown) {
  const bytes = await readFile(path, "utf8")
  assert.deepEqual(JSON.parse(bytes), expected, "Inputs changed after qualification or freeze")
  return sha256(bytes)
}
