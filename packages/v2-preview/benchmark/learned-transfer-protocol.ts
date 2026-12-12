import assert from "node:assert/strict"
import { readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileDigest, runtimeIdentity, sha256 } from "../acceptance/runtime.ts"
import { diagnosticLearningSource, factoryTransfer, followupLearningSource, learningSource, learningTargets } from "./learned-transfer-cases.ts"
import { matchedRoster, transferArms } from "./learned-transfer-state.ts"

export type StudyVersion = "original" | "followup" | "diagnostic" | "create-recovery" | "post-read" | "post-answer"

export function usesDiagnosticSource(studyVersion: string): studyVersion is "diagnostic" | "create-recovery" | "post-read" {
  return studyVersion === "diagnostic" || studyVersion === "create-recovery" || studyVersion === "post-read"
}

export function parseStudyVersion(value: string = "original"): StudyVersion {
  assert.ok(value === "original" || value === "followup" || value === "post-answer" || usesDiagnosticSource(value), "Unknown learned-transfer study version")
  return value
}

export function sourceForStudy(studyVersion: StudyVersion) {
  if (usesDiagnosticSource(studyVersion)) return diagnosticLearningSource
  return studyVersion === "followup" ? followupLearningSource : learningSource
}

const followupPackage = {
  name: "opencode-alg-v2-preview",
  version: "0.1.0-preview.15",
  packageSha256: "345b8021f8e9a74138d9ef8ca2532f4105a6a489b716484542a081121cfb859a",
  bundleSha256: "95aef577538beb2827e4902c44e4716517a00308e86fadfa57da7f7c1b53412d",
}

const diagnosticPackage = {
  name: "opencode-alg-v2-preview",
  version: "0.1.0-preview.16",
  packageSha256: "5214a0965ca617b23ab2ff0a8f7e804a642648437290e78aaed082ae7b27beb6",
  bundleSha256: "a30238f398e9831ae2f406802e6684151e26bc7739db60f7d1039e8d923a02ae",
}

// Shared portable replay bytes recorded in evidence/create-recovery-preview17.json.
const createRecoveryPackage = {
  name: "opencode-alg-v2-preview",
  version: "0.1.0-preview.17",
  packageSha256: "e8eab3c11dbd4582b1acc867edf5822c253d84436c78076992dbbfcc7ef04655",
  bundleSha256: "135c2eedf6ef23a470d4bc6b62d9c2157d33acb2d6c5886c998a1b9a84c42e22",
}

const pinnedPackages = {
  followup: followupPackage,
  diagnostic: diagnosticPackage,
  "create-recovery": createRecoveryPackage,
  // Portable replay bytes recorded in evidence/post-read-learning-preview18.json.
  "post-read": {
    name: "opencode-alg-v2-preview",
    version: "0.1.0-preview.18",
    packageSha256: "dba9d751b033cffaee8e0e87b24a4c2635f91ba61a1694a14203f9d53f36417d",
    bundleSha256: "ffe81236dd8b77ea77cf7790a19d15dc6fbdb4ea49c3c63cfc8d2ac59f2dbf21",
  },
}

export function requireFollowupPackage(actual: typeof followupPackage, study: keyof typeof pinnedPackages = "followup") {
  const expected = pinnedPackages[study]
  assert.deepEqual(actual, expected, "Expected the frozen package for " + study)
  return expected
}

export const writeOnce = (path: string, value: unknown) =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 })

export async function transferProtocol(
  binary: string, bundle: string, version: string, model: string, limits: object, studyVersion: StudyVersion = "original",
) {
  const {host: {platform, arch}, ...runtime} = await runtimeIdentity(binary, bundle, version)
  let pinnedPackage
  if (studyVersion !== "original" && studyVersion !== "post-answer") {
    const {name, version} = JSON.parse(await readFile(join(bundle, "package.json"), "utf8"))
    pinnedPackage = requireFollowupPackage({name, version, packageSha256: runtime.packageSha256, bundleSha256: runtime.bundleSha256}, studyVersion)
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
  const roster = matchedRoster(learningTargets)
  const probes = studyVersion === "post-answer" ? [factoryTransfer] : []
  for (const {id} of probes) roster.push(...transferArms.map(arm => ({id, arm})))
  const caseIdentities = [sourceForStudy(studyVersion), ...learningTargets, ...probes].map(packet => ({
    id: packet.id, promptSha256: sha256(packet.prompt), sources: packet.sources.map(source => ({
      path: source.path, sha256: sha256(source.content),
    })),
  }))
  return {
    format: studyVersion === "original" ? "learned-transfer-pilot-v1" : `learned-transfer-${studyVersion}-v1`,
    ...(pinnedPackage && {studyVersion, followupPackage: pinnedPackage,
      qualificationGate: studyVersion === "post-read"
        ? "one verified request hint on the first eligible post-read owner request and no tool-result hints"
        : "verified next owner wire learning opportunity",
      checkpointGate: "frozen catalog contains exactly the source-qualified method digests in the authorized project and source scope"}),
    ...(studyVersion === "post-answer" && {studyVersion, maxSupplementalGenerations: 1,
      qualificationGate: "unchanged owner answer, one isolated generation, supported read links and exact stored origin",
      checkpointGate: "only the independently graded source digest may enter the fresh-session catalog"}),
    platform, arch, runtime, bun: Bun.version, model, limits, cases: caseIdentities,
    packageLock: await fileDigest(join(preview, "package-lock.json")),
    protocolSha256: sha256((await readFile(join(preview, "benchmark/learned-transfer.md"), "utf8")).replace(/\r\n/g, "\n")),
    harnessSha256: sha256(JSON.stringify(code)), roster,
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
