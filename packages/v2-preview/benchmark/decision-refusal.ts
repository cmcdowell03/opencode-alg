import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { sha256Json } from "../../../src/persistence.ts"
import { runContainedPath } from "../../../src/store.ts"
import { failedDecision } from "../src/decision-completion.ts"
import { readReceipt, WorkerJournal } from "../src/journal.ts"

const claim = failedDecision.omit({failed: true, refusal: true, calculationIssue: true})

// A rejected verdict is never a review. This witness is used only to
// diagnose the draft that crossed the wire before validation failed.
export async function recordedInvalidReview(directory: string, projectID: string, sessionID: string,
  attempt: string, proposalSha256: string, issue: string): Promise<boolean> {
  try {
    const {runId} = new WorkerJournal(directory, projectID, sessionID)
    const root = runContainedPath(directory, runId, "decision-check")
    let matched = false
    for (const file of await readdir(root)) {
      const slot = /^([a-f0-9]{64})-([12])-claim\.json$/.exec(file)
      if (!slot) continue
      const key = await readReceipt(join(root, file), claim)
      if (!key || key.attempt !== attempt) continue
      if (matched || key.turn !== slot[1] || key.proposalSha256 !== proposalSha256 ||
          sha256Json([key.turn, key.evidence, proposalSha256, Number(slot[2])]) !== attempt) return false
      const terminal = await readReceipt(join(root, file.replace("-claim.", "-review.")), failedDecision)
      if (!terminal || terminal.refusal?.issue !== issue || terminal.turn !== key.turn ||
          terminal.evidence !== key.evidence || terminal.attempt !== attempt ||
          terminal.proposalSha256 !== proposalSha256) return false
      matched = true
    }
    return matched
  } catch { return false }
}
