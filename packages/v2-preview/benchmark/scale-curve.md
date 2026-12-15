# Scale curve: Build and the ALG team

Earlier comparisons used problems that fit in one context window, where a
single agent reading everything is hard to beat. This benchmark asks how each
arm holds up as the evidence grows past what one context can hold.

## Problem

`scale-cases.ts` generates N lot records (CSV, one lot per record, 18 to 27
inspected units each). A unit's final result is its last row: a REJECT
followed by a passing rework row is a pass. The question asks which tool has
the highest final reject rate across every record, with the counts and the
rate to three decimals.

The generator plants rework on one tool so that counting REJECT rows names a
different tool than counting final results. It re-seeds until the winner leads
by at least 1.5 points and the naive tool differs. Every record contributes to
the totals, so sampling cannot reliably find the answer.

| Size | Bytes | Answer | REJECT-row reading |
| ---: | ---: | --- | --- |
| 6 | 3,705 | T4: 3/26 = 0.115 | T2 |
| 48 | 26,586 | T4: 33/303 = 0.109 | T2 |
| 240 | 136,151 | T4: 93/999 = 0.093 | T2 |
| 720 | 409,055 | T4: 264/2,710 = 0.097 | T2 |
| 1,440 | 817,862 | T4: 508/5,260 = 0.097 | T2 |

At 240 records the data alone is roughly 45,000 tokens, past the 32,768-token
context both arms run with. At 1,440 records it is about 270,000 tokens, a
little over eight contexts.

## Arms

Both arms run in a fresh isolated OpenCode 2.3.2 host with the same model,
context limit (32,768), prompt and read-only tools. A local MCP server exposes
`records_list` (100 paths per page), `records_read` and `records_read_many`
(up to 20 records). There is no shell, file or web access.

- **Build**: the stock `build` agent, no plugin.
- **ALG team**: the `orchestrator` agent with the preview plugin configured as
  `{ enabled: false, ownerAgent: "orchestrator", team }`, holding the same
  record tools plus `alg_team`. The roster is generic: `scout` (size an
  unfamiliar record set), `counter` (exact counts over a slice) and `verifier`
  (checker). Concurrency 6, up to 64 workers in a run. The prompt does not
  mention the team.

## Grading

`gradeScale` passes an answer that names the right tool and gives either the
exact counts or the rate within 0.0015. It also records whether the answer
named the REJECT-row tool. Reported per assignment: correctness, root model
calls, worker and checker sessions, distinct records read, input and output
tokens across the root and every worker, compactions, and wall time.

From `b85a13f` each assignment also records how the root agent's own context
was used: its peak context (the largest single request, uncached plus cached
input), how many characters of record-tool results it read itself, and how
many characters `alg_team` returned to it.

## Running

Qualification uses a scripted provider and needs no credentials. It checks
the transport: tool permissions, MCP connection, team dispatch through real
child sessions, report parsing and grading.

```sh
bun packages/v2-preview/benchmark/scale-run.ts --mode qualify \
  --host "$HOST" --package "$BUNDLE" --study "$STUDY" --sizes 6,48,240,1440
```

A live run reads the native OpenAI login from a private pipe. Never write the
export to disk or print it; keep shell tracing off.

```sh
"$HOST" auth export openai --standalone | bun packages/v2-preview/benchmark/scale-run.ts \
  --mode live --host "$HOST" --package "$BUNDLE" --study "$STUDY" \
  --model openai/gpt-6-luna --sizes 6,48,240 --auth-stdin --allow-model-calls
```

Each assignment gets a 40-minute deadline. Outputs are written once per
assignment; a study directory cannot be reused.

## Qualification

The scripted provider passed every assignment at 6, 48 and 240 records on
Windows 11 and on Linux (WSL Ubuntu, Bun 1.3.14) with OpenCode 2.3.2. At 240
records the team dispatched 26 sessions: 24 slice counters, one summing task
and its checker.

From `b85a13f` the rehearsal takes the reduced fan-out path: the scripted
owner dispatches one task with a `range`, `reduce: "sum"` and a check on two
sampled slices, and the run must finish every slice, sum to the record count
and hand the owner the totals without the owner reading a record. It passed
at 6, 48 and 240 records on Windows and at 6, 48, 240 and 1,440 on Linux. The
owner received 386 to 397 characters whether 2 or 50 sessions ran.

## Live results

One run per cell, Linux (WSL Ubuntu), OpenCode 2.3.2, seed 1, December 14,
2026. Every row is in [scale-curve-live.csv](../evidence/scale-curve-live.csv).
Tokens are the host's uncached input across the owner and every worker; the
owner's cache reads are in the CSV. Each OpenAI access token lasts about an
hour and isolated hosts receive no refresh token, so each assignment ran in its
own process after a refresh.

**Before owner guidance (`dd55277`, Luna).**

| Records | Build | ALG team |
| ---: | --- | --- |
| 6 | correct, 5.1k tokens | correct, 5.1k, answered alone |
| 48 | correct, 15.5k | correct, 16.6k, answered alone |
| 240 | declined after 2 compactions, 45.0k | declined after 2 compactions, 61.8k; `alg_team` never called |

Both arms read every record, lost their running counts to compaction, and
said they could not answer. The owner had no way to know its context was
finite, so the team was never tried. Commit `41cebf6` added an owner
briefing (its context size from the model catalog, what compaction loses,
when to fan out), a notice when a turn compacts or fills half the context
without a team run, and digests that keep every worker's answer.

**With owner guidance (`41cebf6`).**

| Model | Records | Build | ALG team |
| --- | ---: | --- | --- |
| Luna | 6 | correct, 5.1k, 10 s | correct, 7.0k, 10 s, answered alone |
| Luna | 48 | correct, 16.6k, 22 s | correct, 43.9k, 82 s, 2 worker sessions |
| Luna | 240 | declined after 2 compactions, 45.6k, 91 s | declined after 2 compactions, 73.9k, 112 s, 1 worker session |
| Terra | 6 | correct, 4.0k, 10 s | correct, 3.9k, 10 s, answered alone |
| Terra | 48 | correct, 15.4k, 17 s | correct, 15.4k, 21 s, answered alone |
| Terra | 240 | declined after reading 20 records, 9.2k, 14 s | declined after reading 1 record, 3.0k, 12 s; no dispatch |
| Sol | 6 | correct, 5.0k, 12 s | correct, 10.5k, 30 s, 1 worker session |
| Sol | 48 | correct, 22.4k, 27 s | correct, 173.9k, 253 s, 19 sessions; 2 tasks failed, 1 blocked |
| Sol | 240 | correct, 66.8k, 102 s, 2 compactions | correct, 184.7k, 334 s, 15 sessions, no owner compaction |

No arm named the REJECT-row tool; every wrong result was a refusal, not a
guess.

**What this shows.**

- The team did not win on correctness at any size. Where Build failed at
  240 records (Luna, Terra), the ALG team failed too.
- Sol's Build kept exact tallies through two compactions and answered
  correctly at 240 records. With Sol the team avoided owner compaction but
  cost 2.8 times the tokens and 3.3 times the time. At 48 records it cost
  7.8 times the tokens.
- The briefing changed behaviour. Luna now delegates, but at 48 records it
  delegated work that fit in its own context. At 240 records it gave about
  half the records to one worker, read the rest itself, and lost the worker's
  result to compaction instead of fanning out.
- Terra stopped at 240 records in both arms. Its ALG answer said it could
  not finish "without delegating the record count" but it did not call
  `alg_team`. In a single non-interactive turn this ends the task.
- Sol's team read records 567 times for 240 distinct records at 240, and 290
  times for 48 at 48, where tasks also failed and were retried. These runs
  predate the per-task trace, so the cause of those failures is not recorded.

**Next.** `2473c00` records the owner's tool calls and each team task's
slice, status and answer, so the next runs can explain the plans. The
questions to answer: why Sol's 48-record tasks failed, whether workers'
re-reads come from checkers or overlapping slices, and whether stating that
the owner must finish in one turn changes Terra's refusal in both arms. Each
cell is a single run; differences of a few seconds or a few thousand tokens
are within noise.
