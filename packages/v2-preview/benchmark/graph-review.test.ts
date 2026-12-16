import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { runArm } from "./driver.ts"
import { scoreRun } from "./score.ts"

const binary = process.env.LEARNED_TRANSFER_TEST_HOST
test.skipIf(!binary)("installed graph owner links the exact native relay before an obsolete summary arrives", async () => {
  const scratch = await mkdtemp(join(resolve("."), ".review-"))
  try {
    const bundle = join(scratch, "bundle")
    const build = Bun.spawn([process.execPath, "--no-install", fileURLToPath(new URL("../build.ts", import.meta.url)), bundle])
    expect(await build.exited).toBe(0)
    const run = await runArm("alg", { binary: binary!, bundle, scratch, seed: 4308, graphReview: true }, true)
    expect(run.failure).toBeNull()
    expect(run.handoff.handoffVerified).toBe(true)
    expect(run.decision.initial?.revision).toBe(1)
    expect(run.decision.corrected?.revision).toBe(2)
    expect(run.decision.savedWhileHeld).toBe(true)
    expect(run.decision.readback).toMatchObject({ revision: 2, actionSha: run.decision.corrected!.actionSha,
      review: { disposition: "revise", kind: "relay" } })
    expect(run.compaction.status).toBe("OBSERVED")
    expect(scoreRun(run.observation).checks).toMatchObject({ checker: "pass", revised: "pass", revisedRootCause: "pass" })
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }) }
}, 120_000)
