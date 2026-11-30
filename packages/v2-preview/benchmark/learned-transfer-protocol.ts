import assert from "node:assert/strict"
import { readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileDigest, runtimeIdentity, sha256 } from "../acceptance/runtime.ts"
import { followupLearningSource, learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { matchedRoster } from "./learned-transfer-state.ts"

export type StudyVersion = "original" | "followup"

export function parseStudyVersion(value: string = "original"): StudyVersion {
  assert.ok(value === "original" || value === "followup", "Expected --study-version original or followup")
  return value
}

export function sourceForStudy(studyVersion: StudyVersion) {
  return studyVersion === "followup" ? followupLearningSource : learningSource
}

const followupPackage = {
  name: "opencode-alg-v2-preview",
  version: "0.1.0-preview.15",
  packageSha256: "345b8021f8e9a74138d9ef8ca2532f4105a6a489b716484542a081121cfb859a",
  bundleSha256: "95aef577538beb2827e4902c44e4716517a00308e86fadfa57da7f7c1b53412d",
}

export function requireFollowupPackage(actual: typeof followupPackage) {
  assert.deepEqual(actual, followupPackage, "Follow-up requires the exact staged opencode-alg-v2-preview 0.1.0-preview.15 package")
}

export const writeOnce = (path: string, value: unknown) =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 })

export async function transferProtocol(
  binary: string, bundle: string, version: string, model: string, limits: object, studyVersion: StudyVersion = "original",
) {
  const {host: {platform, arch}, ...runtime} = await runtimeIdentity(binary, bundle, version)
  if (studyVersion === "followup") {
    const {name, version} = JSON.parse(await readFile(join(bundle, "package.json"), "utf8"))
    requireFollowupPackage({name, version, packageSha256: runtime.packageSha256, bundleSha256: runtime.bundleSha256})
  }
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
  const caseIdentities = [sourceForStudy(studyVersion), ...learningTargets].map(packet => ({
    id: packet.id, promptSha256: sha256(packet.prompt), sources: packet.sources.map(source => ({
      path: source.path, sha256: sha256(source.content),
    })),
  }))
  return {
    format: studyVersion === "followup" ? "learned-transfer-followup-v1" : "learned-transfer-pilot-v1",
    ...(studyVersion === "followup" && {studyVersion, followupPackage,
      qualificationGate: "verified next owner wire learning opportunity",
      checkpointGate: "frozen catalog contains exactly the source-qualified method digests in the authorized project and source scope"}),
    platform, arch, runtime, bun: Bun.version, model, limits, cases: caseIdentities,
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
