import { chmod, mkdtemp, open, realpath, rm } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { hostVersion } from "../acceptance/host.ts"
import { runtimeIdentity, sha256 } from "../acceptance/runtime.ts"
import { runArm, type BenchmarkOptions } from "./driver.ts"
import { armNames, contextWindow, hasScopedEvidenceTools } from "./host.ts"
import { researchCase } from "./case.ts"
import { answerObserved, countsDelivered, readOnlyParity, uninterrupted } from "./verified-research.ts"
import { scorePair } from "./score.ts"
import { limitsFor, nativeModel, parseNativeAuthImport } from "./native-provider.ts"
import { maxProviderBytes, maxProviderCalls } from "./transport.ts"

const scratchPrefix = "alg-v2-benchmark-"
const usage = "Usage: bun packages/v2-preview/benchmark/run.ts --host <native OpenCode 2.3.2> --package <staged bundle directory> --out <new JSON file> [--seed <integer>] [--variant positive|negative] [--order build-first|alg-first] [--reasoning-only | --long-session] [--native-model openai/<id> --allow-model-calls [--auth-stdin | --auth-file <OpenCode OAuth file>] [--context <tokens>]]"

async function readAuthStdin() {
  if (process.stdin.isTTY) throw new Error("--auth-stdin requires piped JSON")
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of process.stdin) {
      bytes += chunk.length
      if (bytes > 1024 * 1024) throw new Error()
      chunks.push(chunk)
    }
  } catch {
    throw new Error("Could not read native credential JSON from stdin")
  }
  return parseNativeAuthImport(Buffer.concat(chunks).toString("utf8"))
}

export async function runBenchmark(options: Omit<BenchmarkOptions, "scratch"> & { reverse?: boolean; orchestratorPair?: boolean }) {
  const parent = await realpath(tmpdir())
  const scratch = await mkdtemp(join(parent, scratchPrefix))
  if (process.platform !== "win32") await chmod(scratch, 0o700)
  try {
    const version = await hostVersion(options.binary, join(scratch, "version"))
    const runtime = await runtimeIdentity(options.binary, options.bundle, version)
    const order = options.reverse ? [...armNames].reverse() : [...armNames]
    const arms = {} as Record<typeof armNames[number], Awaited<ReturnType<typeof runArm>>>
    for (const arm of order) arms[arm] = await runArm(arm, { ...options, scratch }, options.orchestratorPair)
    const runtimeUnchanged = JSON.stringify(runtime) === JSON.stringify(await runtimeIdentity(options.binary, options.bundle, version))
    const score = scorePair(arms.build.observation, arms.alg.observation)
    const parity = {
      ...(options.reasoningOnly && { uninterrupted: order.every(arm => uninterrupted(arms[arm])) }),
      answers: order.every(arm => {
        const { requests, observation } = arms[arm]
        return answerObserved(requests, observation.initialAnswer, "initial") &&
          answerObserved(requests, observation.finalAnswer, "revised")
      }),
      model: arms.build.model.id === arms.alg.model.id && arms.build.model.providerID === arms.alg.model.providerID,
      skill: !!arms.build.skill && arms.build.skill.sha256 === arms.alg.skill?.sha256 &&
        arms.build.skill.sourceSha256 === arms.alg.skill.sourceSha256,
      treatment: arms.build.plugin === null && arms.alg.plugin === "active",
      ...(options.orchestratorPair && { rootSessions: order.every(arm => arms[arm].rootIdentity?.matches === true) }),
      runtimeUnchanged,
      evidence: order.every(arm => {
        const requests = arms[arm].requests.filter(row => row.kind === "ordinary")
        const root = requests.filter(row => row.role === "root"), checker = requests.filter(row => row.role === "checker")
        return hasScopedEvidenceTools(root, checker) && !checker.some(row => row.tools.includes("alg_investigation")) &&
          (arm === "build" ? root.every(r => !r.tools.includes("alg_investigation")) : readOnlyParity(root))
      }),
    }
    const overlap = order.every(arm => arms[arm].compaction.status === "OBSERVED")
    const { initial, corrected, readback, savedWhileHeld } = arms.alg.decision
    const durable = !!initial && !!corrected && !!readback && corrected.revision > initial.revision &&
      initial.actionSha !== corrected.actionSha && corrected.runtimeSha256 === runtime.bundleSha256 &&
      initial.runtimeSha256 === runtime.bundleSha256 && readback.revision === corrected.revision &&
      readback.actionSha === corrected.actionSha && readback.procedureSha === arms.alg.skill?.sha256
    const measured = !order.some(arm => arms[arm].failure) && Object.values(parity).every(Boolean) &&
      score.comparable
    const answersPassed = order.every(arm => score[arm].status === "pass" && score[arm].checks.wrongRootReturns === "pass")
    const groupedCounts = {
      initial: countsDelivered(arms.alg.requests, arms.alg.observation.initialAnswer, "initial", options.variant),
      revised: countsDelivered(arms.alg.requests, arms.alg.observation.finalAnswer, "revised", options.variant),
      isolated: [...arms.build.requests, ...arms.alg.requests.filter(r => r.role !== "root")].every(r => !r.groupedScreen),
    }
    const controls = measured && durable && answersPassed && Object.values(groupedCounts).every(Boolean) &&
      (!options.orchestratorPair || arms.alg.handoff.handoffVerified)
    const qualified = !options.reasoningOnly && controls && overlap && savedWhileHeld
    const reasoningQualified = !!options.reasoningOnly && controls
    const correctness = { build: score.build.science, alg: score.alg.science }
    const raceQualified = !options.reasoningOnly && measured && overlap
    const pass = qualified || reasoningQualified
    return { schema: 4, protocol: options.reasoningOnly ? "scoped-reasoning-v1" : "scoped-reference-v3",
      reasoningQualified, mode: options.native ? "native-openai-oauth" : "scripted-transport", pass,
      qualified, measured, raceQualified, correctness, groupedCounts, durableDecisionObserved: !!durable, mechanicsOnly: !options.native, runtime, order, parity, overlap, seed: options.seed, upstreamSeed: null,
      limits: { ...(options.native ? limitsFor(options.native.profile) : { calls: maxProviderCalls, requestBytes: maxProviderBytes }),
        ...(options.native?.profile && { profile: options.native.profile }),
        context: options.context ?? contextWindow },
      caseId: score.caseId, prompts: [researchCase.prompt, researchCase.checkerPrompt, researchCase.revisionPrompt].map(sha256),
      arms, score: options.native && measured ? score : { caseId: score.caseId, build: score.build, alg: score.alg },
    }
  } finally {
    const target = await realpath(scratch)
    if (dirname(target) !== parent || !basename(target).startsWith(scratchPrefix))
      throw new Error("Scratch cleanup refused outside the operating system temporary directory")
    await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
}

if (import.meta.main) {
  if (process.argv.slice(2).join(" ") === "--help") { console.log(usage); process.exit(0) }
  const args = process.argv.slice(2)
  const flags = new Map<string, string>()
  const switches = new Set(["--allow-model-calls", "--auth-stdin", "--long-session", "--reasoning-only"])
  const allowed = new Set(["--host", "--package", "--out", "--seed", "--variant", "--order", "--native-model", "--auth-file", "--context", ...switches])
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!
    if (!allowed.has(key) || flags.has(key)) throw new Error(usage)
    const value = switches.has(key) ? "true" : args[++i]
    if (!value || value.startsWith("--")) throw new Error(usage)
    flags.set(key, value)
  }
  const host = flags.get("--host"), bundle = flags.get("--package"), destination = flags.get("--out")
  if (!host || !bundle || !destination) throw new Error(usage)
  const seed = Number(flags.get("--seed") ?? 101)
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2_147_483_647) throw new Error("Seed must be a nonnegative 32-bit integer")
  const order = flags.get("--order") ?? "build-first"
  if (order !== "build-first" && order !== "alg-first") throw new Error(usage)
  const variant = flags.get("--variant") ?? "positive"
  if (variant !== "positive" && variant !== "negative") throw new Error(usage)
  const id = flags.get("--native-model"), authPath = flags.get("--auth-file"), authStdin = flags.has("--auth-stdin")
  let native: BenchmarkOptions["native"], context: number | undefined
  if (id || authPath || authStdin || flags.has("--allow-model-calls")) {
    if (!id || !flags.has("--allow-model-calls") || (authStdin && authPath)) throw new Error(usage)
    nativeModel(id)
    native = { model: id, authPath: authPath ? resolve(authPath) : undefined }
  }
  const reasoningOnly = flags.has("--reasoning-only")
  if (flags.has("--long-session") && (!native || reasoningOnly)) throw new Error(usage)
  if (reasoningOnly || flags.has("--long-session")) {
    if (native) native.profile = "research-long-v1"
    context = 32768
  }
  if (flags.has("--context")) {
    context = Number(flags.get("--context"))
    if (!Number.isSafeInteger(context) || context < 8192 || context > 32768) throw new Error("Context must be between 8192 and 32768")
  }
  const binary = await realpath(resolve(host)), pkg = await realpath(resolve(bundle))
  if (native && authStdin) native.authImport = await readAuthStdin()
  const out = await open(resolve(destination), "wx")
  try {
    const result = await runBenchmark({ binary, bundle: pkg, seed, context, native, variant, reasoningOnly,
      reverse: order === "alg-first", orchestratorPair: true })
    await out.writeFile(JSON.stringify(result, null, 2) + "\n")
    await out.sync()
    console.log(JSON.stringify({ mode: result.mode, measured: result.measured, qualified: result.qualified, overlap: result.overlap,
      reasoningQualified: result.reasoningQualified, correctness: result.correctness,
      build: result.arms.build.failure, alg: result.arms.alg.failure }))
    process.exitCode = result.pass ? 0 : 1
  } finally { await out.close() }
}
