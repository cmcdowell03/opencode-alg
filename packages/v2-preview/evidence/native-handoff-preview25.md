# Native checker handoff on Linux · preview.25

December 12, 2026 · OpenCode 2.3.2 · Bun 1.3.14 · Ubuntu x64 on WSL2

**All four live investigations passed on the first attempt.** The Orchestrator used
457,375 tokens, down 14.0% from preview.24. In every run the last checker request
was 14 and the first corrected owner request was 15. No request intervened.
The owner received the same verified rows as before and recorded its own decision.

## Live reasoning

| Model | Synthetic case | .24 tokens | .25 tokens | Reduction | .25 requests | .25 seconds | Result |
|---|---|---:|---:|---:|---:|---:|---|
| Terra 6.1 | Positive | 129,638 | 109,171 | 15.8% | 17 | 49.7 | Confirmed correctly |
| Sol 6.2 | Positive | 141,872 | 122,724 | 13.5% | 18 | 63.0 | Confirmed correctly |
| Terra 6.1 | Near miss | 129,648 | 115,965 | 10.6% | 17 | 56.2 | Withheld confirmation |
| Sol 6.2 | Near miss | 130,421 | 109,515 | 16.0% | 17 | 57.6 | Withheld confirmation |

In the positive case the corrected association and six informative reductions
support ETCH-02 / EDGE_BIAS_OFFSET under the study rule (p = 0.015625).
In the near miss one tie leaves five informative pairs (p = 0.03125), above
the prespecified 0.025 cutoff. The grader also required correct denominators,
citations, coverage, initial and revised answers, and zero returns to the
superseded cause.

| Across four cases | Historical Build | ALG .24 | ALG .25 |
|---|---:|---:|---:|
| Correct complete investigations | 2/4 | 4/4 | 4/4 |
| Model requests | 71 | 77 | 69 |
| Total tokens | 408,302 | 531,579 | 457,375 |
| Cached input | 276,224 | 172,160 | 142,336 |
| Uncached input | 125,625 | 352,647 | 308,324 |
| Output | 6,453 | 6,772 | 6,715 |
| Checkpoint requests | 19 | 25 | 17 |
| Checkpoint tokens | 167,089 | 266,886 | 187,419 |
| Mean elapsed seconds | 54.0 | 61.3 | 56.6 |

The nine intermediate requests previously used 91,160 tokens. Sol made one
additional status read on the corrected positive turn. The net reduction
was eight requests, 79,467 checkpoint tokens and 74,204 tokens overall.
Uncached input fell 12.6%. ALG still used 12.0% more total tokens than the
earlier Build runs, with substantially less input reuse. The data do not
establish cost savings or a general accuracy or speed advantage.

## Why the checker still matters

The paired screen opts into a native handoff. A fresh child in the same
project has exclusive access to its two audit sources. Its notification
locates the child. The plugin verifies identity, permissions, ordering,
completed reads, citations and the prior owner's checkpoint. OpenCode's
existing wake carries the handoff, with no additional user prompt.
The [configuration and operating limits](../README.md#deliver-a-paired-check-on-the-native-wake)
describe the scope and how to enable it.

The harness separately resolved the 8 audit rows and 24 monitor rows from
the child transcript. It compared the digest of the full correction with
the actual checkpoint requests. A second local recount verified runtime
and receipt hashes, row equality with preview.24, source separation,
usage totals and the request sequence. Each run advanced from revision
1 to 2 with a changed action. Independent ledger readback matched revision
2, its action digest and the approved procedure. All four admitted six
distinct queries with zero duplicate admissions. Terra's near miss had one
denied owner lookup. It returned no rows and the receipt does not give a reason.

## Linux controls

- TypeScript passed on the clean commit. All 548 V2 tests across 69 files passed.
- Both scripted Build comparisons without pressure and both with pressure
  passed. Each pressure case held a stale summary in flight while the owner
  durably corrected its decision, applied the summary and passed the next answer.
- Three separate scripted probes linked a valid check to a wrong call ID,
  decision revision or source list. All withheld the evidence and stayed at revision 1.
- The repository retention check passed. A separate scripted check restarted
  OpenCode after automatic compaction. With current grants it recovered the
  original child evidence and answered correctly. With lookup permission
  revoked, the same decision remained readable but the checker data was
  withheld and the answer was unavailable as expected. The first restart
  probe attempted to observe the cut too early. The corrected probe advanced
  one ordinary turn and required a completed automatic cut before restarting.

## Limits and identity

Only preview.25 ran live in this comparison. The [previous ALG results](checkpoint-preview24.md)
include one replacement for an interrupted Sol attempt. [Stock Build](paired-reasoning-preview23.md)
used the explicit relay. All comparisons use the same host binary, case
generator seed 101, model IDs, skill, main prompts and read scopes. The
treatment changes delivery and records a digest check. The 32,768-token
context, 40-request cap, 12,000-output-token threshold and five-minute
deadline were unchanged. Two short tools-disabled login checks and
scripted controls are excluded from case totals.

These are two related synthetic workloads and one live sample per model
and case. Live runs used `--reasoning-only` with zero compactions. Compaction
and restart evidence is scripted. The feature is opt-in for paired read-only
screens with a single independent checker and a cooperating launcher. It does
not combine arbitrary child notifications or replace source-access policy.

- Implementation `3facf57bef41e299b2a84d755909519642638de6`
- Bundle SHA-256 `fd995175338cec1a95ea3e369d170f51d7993f2fb17aac2277f796f317be5f01`
- OpenCode SHA-256 `e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad`

Local raw receipt SHA-256 values

- terra `688c7ac02a8b320dbecde2496b051a22b7c0a8d1dca85de44bd0bf8f3b667a0f`
- sol `281e1293bb1ec3ae3b39cc923456b588b345b7b7089c19243aad93d481554625`
- terra-negative `e1b916abb1ef3761ceb1ff716e48c067f371e5a9949ec11b744c0fffc34d5b04`
- sol-negative `45b2b2e44bd748762c61f8972854f5aab52fad7781dd7127661fd5d3fa6862a6`
