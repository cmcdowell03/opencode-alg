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

The evidence CSVs also say whether the answer gave the exact counts as `a/b`
(`counts_exact`). An answer can pass on the rate alone, so a run can be
graded correct with a count that is one off; the write-up says so where it
happened.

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

From `97ec760` each scripted worker also writes 6,000 characters of notes
before its report, as a live worker does. The rehearsal fails if any request
for the root agent exceeds 12,000 characters, or if the request that produces
the answer lacks the question or the totals. The commit after it also fails
the rehearsal if the host asks a model to summarize the root agent.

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

## Reduced fan-out: does the orchestrator's context stay small?

The team exists so an orchestrator can spread work over sub-agents and get
back only what it needs, which leaves its own context free for a longer
task. The runs above did not test that: the orchestrator rarely fanned out,
and each worker's report came back whole. `b85a13f` added reduced fan-out.
A task with a `range` is cut into slices by the plugin, each worker returns
its counts as data, the plugin adds them, and the orchestrator receives one
row of totals. A failed slice gets a fresh worker, and `action: "retry"`
reruns only what did not finish. `97ec760` fixed a leak that the first live
runs exposed (see "First attempt" below).

One run per cell, Linux (WSL Ubuntu), OpenCode 2.3.2, seed 1, context
32,768, December 14 and 15, 2026 (UTC). Every row is in
[scale-loop-live.csv](../evidence/scale-loop-live.csv). The sizes are 240,
720 and 1,440 records: about 1.4, 4.2 and 8.3 times the context window.

**Results at `97ec760`.** Sol's Build rows were run at `b85a13f`. Build does
not load the plugin, so they were not repeated. Input is the host's uncached
input across the root agent and every worker, with cache reads beside it.

| Model | Records | Build | ALG team |
| --- | ---: | --- | --- |
| Luna | 240 | declined, 676 s, 68 calls, 316k input + 120k cached | right tool, counts not exact, 267 s, 5 calls, 9 worker sessions, 176k input + 108k cached |
| Luna | 720 | declined, 16 s, 4 calls, 12.3k input + 7.4k cached | declined, 499 s, 7 calls, 29 worker sessions, 1009k input + 349k cached |
| Luna | 1,440 | declined, 24 s, 5 calls, 16.9k input + 14.4k cached | declined, 280 s, 8 calls, 26 worker sessions, 498k input + 606k cached |
| Terra | 240 | declined, 51 s, 5 calls, 5.0k input + 4.0k cached | correct, 85 s, 3 calls, 16 worker sessions, 122k input + 65.0k cached |
| Terra | 720 | declined, 9 s, 3 calls, 8.2k input + 1.7k cached | correct, 124 s, 4 calls, 21 worker sessions, 281k input + 143k cached |
| Terra | 1,440 | declined, 11 s, 3 calls, 3.0k input + 1.7k cached | correct, 315 s, 4 calls, 66 worker sessions, 668k input + 437k cached |
| Sol | 240 | correct, 101 s, 15 calls, 68.7k input + 95.8k cached | correct, 183 s, 3 calls, 53 worker sessions, 160k input + 94.7k cached |
| Sol | 720 | correct, 370 s, 50 calls, 213k input + 385k cached | correct, 190 s, 3 calls, 49 worker sessions, 279k input + 80.1k cached |
| Sol | 1,440 | declined, 37 s, 5 calls, 17.8k input + 15.5k cached | correct, 371 s, 4 calls, 63 worker sessions, 542k input + 602k cached |

**The root agent's own context.** Peak context is the largest request the
root agent's model received (uncached plus cached input) and its share of
the 32,768-token window. It is measured after any compaction, so a root
agent that was handed more than it could hold shows a small peak and a large
"evidence it read". That column is the characters of record-tool results the
root agent took in itself.

| Model | Records | Evidence | Build: peak context | Build: evidence it read | ALG: peak context | ALG: evidence it read | ALG: returned by the team |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | 240 | 136,151 bytes | 41,417 (126%), 18 compactions | 2,070,440 chars | 6,566 (20%) | 1,752 chars | 9,263 chars |
| Luna | 720 | 409,055 bytes | 11,243 (34%) | 24,495 chars | 6,570 (20%) | 0 chars | 13,581 chars |
| Luna | 1,440 | 817,862 bytes | 15,910 (49%) | 37,043 chars | 8,538 (26%) | 1,753 chars | 14,893 chars |
| Terra | 240 | 136,151 bytes | 2,884 (9%), 1 compaction | 148,324 chars | 3,083 (9%) | 0 chars | 2,584 chars |
| Terra | 720 | 409,055 bytes | 7,201 (22%) | 13,576 chars | 3,665 (11%) | 2,356 chars | 1,315 chars |
| Terra | 1,440 | 817,862 bytes | 1,989 (6%) | 2,268 chars | 3,725 (11%) | 0 chars | 3,872 chars |
| Sol | 240 | 136,151 bytes | 25,137 (77%), 2 compactions | 160,078 chars | 3,227 (10%) | 0 chars | 2,694 chars |
| Sol | 720 | 409,055 bytes | 27,780 (85%), 8 compactions | 521,682 chars | 3,115 (10%) | 0 chars | 2,575 chars |
| Sol | 1,440 | 817,862 bytes | 16,803 (51%) | 38,730 chars | 3,621 (11%), 1 compaction | 694 chars | 2,601 chars |

**What the team ran.**

| Model | Records | Slices and checks | Tasks done / failed | Record reads (distinct) |
| --- | ---: | --- | --- | --- |
| Luna | 240 | 9 sessions in 3 runs, 0 reduced fan-outs | done 9 | 1,024 (240) |
| Luna | 720 | 29 sessions in 2 runs, 0 reduced fan-outs | done 4, failed 3 | 5,323 (720) |
| Luna | 1,440 | 26 sessions in 3 runs, 0 reduced fan-outs | done 26 | 1,466 (1,440) |
| Terra | 240 | 16 sessions in 2 runs, 1 reduced fan-out | done 13 | 306 (240) |
| Terra | 720 | 21 sessions in 1 run, 1 reduced fan-out | done 18 | 841 (720) |
| Terra | 1,440 | 66 sessions in 3 runs, 2 reduced fan-outs | done 49, failed 4, 1 retried | 1,867 (1,440) |
| Sol | 240 | 53 sessions in 2 runs, 1 reduced fan-out | done 49 | 261 (240) |
| Sol | 720 | 49 sessions in 2 runs, 1 reduced fan-out | done 49 | 721 (720) |
| Sol | 1,440 | 63 sessions in 2 runs, 1 reduced fan-out | done 59 | 1,546 (1,440) |

**What this shows.**

- **Where the orchestrator used reduced fan-out, its context did not grow
  with the evidence.** Terra and Sol used it in all six runs. From 240 to
  1,440 records the root agent's largest request stayed between 3,083 and
  3,725 tokens (9% to 11% of the window), and the team returned between
  1,315 and 3,872 characters whether 16 or 66 worker sessions ran. All six
  answers had the exact counts.
- **Build's context did grow.** Sol's Build read 160,078 characters at 240
  records and 521,682 at 720, reached 77% and 85% of its window and
  compacted 2 and 8 times. It kept its tallies and was exact both times. At
  1,440 records it read 23 records and declined. Terra's Build declined at
  every size. Luna's Build at 240 records compacted 18 times, read the
  evidence about fifteen times over (2,070,440 characters) and gave up after
  68 calls; at 720 and 1,440 it declined within half a minute.
- **At 1,440 records only the team answered**, with Terra and with Sol. No
  Build arm answered at that size.
- **Luna never used `reduce`, and that is where the team failed.** It fanned
  out, but took back prose answers (9,263 to 14,893 characters) and had to
  add them up itself. At 240 records it named the right tool one reject
  short (92 of 999; the count is 93), which the grader accepts on the rate.
  At 720 it cut slices of 120 records, about two thirds of a worker's
  context before its instructions and tool calls: the workers read records
  5,323 times for 720 distinct, three slices failed their check, a `retry`
  did not change the outcome, and it declined.
  At 1,440 it wrote `check` beside `tasks`, where it was dropped without a
  word, one slice returned no counts, and it declined. These are failures of
  the plan, not of the orchestrator's context, which peaked at 26%.
- **The loop recovered from a bad plan when the model re-planned.** Terra
  first cut 1,440 records into four slices of 360. Each worker read 20 to 41
  records and said its counts were partial and must not be used, and the
  checker rejected all four. The result reported four unfinished slices;
  Terra ran the task again with slices of 30 and all 48 finished.
- **The team costs more where Build can cope.** With Sol at 240 records the
  team took 1.8 times as long and 2.3 times the uncached input. At 720 it
  took half the time (190 s against 370 s) for 1.3 times the uncached input;
  counting cache reads it used 359k prompt tokens against Build's 598k.
- No arm named the REJECT-row tool. Every failure was a refusal; the one
  inexact answer was Luna's count at 240 records.

**First attempt (`b85a13f`, Sol).** The first runs of reduced fan-out were
correct at 240 and 720 records and graded wrong at 1,440. There the team's
totals were exact (T4: 508 of 5,260), but the host compacted the root agent
before it answered and its final message listed per-tool counts without
naming the tool or the rate. The cause was not the team's digest. OpenCode
hands the last message of every finished child session to its parent, so more
than 60 worker reports entered the root agent's context after `alg_team` had
returned one row. At 240 records, where nothing was compacted, the root
agent's largest request was 21,229 tokens (65% of its window); with the
fix it was 3,227. `97ec760` removes those messages for team workers, supplies
a word-for-word record when they alone make the host compact, and restates
the user's request after any other compaction. The three `b85a13f` rows stay
in the CSV.

**What the comparison does not control.**

- Each cell is one run with one seed. Differences of a few seconds or a few
  thousand tokens are within noise.
- Counting is the friendliest case for this design: every slice is
  independent and the answer is a sum. Work whose slices depend on each
  other, or whose result is not a set of numbers to add, is not measured
  here.
- The plugin, not a model, cuts the range and adds the counts. Build has to
  keep its own tallies. That is the design under test, and it is also an
  advantage Build does not have.
- After a compaction the plugin restates the user's request and the latest
  run's result to the root agent. Build has only the host's summary.
- The loop measured here is the team's: plan, fan out, reduce, check a
  sample, retry or re-plan what failed. It is not the read-only
  investigation ledger's `graphLoop`.
- These results record that a compaction happened, not who wrote it. Sol's
  ALG run at 1,440 records shows one; the conversation held under 4,000
  tokens at the time, which is the case the plugin answers with its own
  record, but the stored result cannot confirm it. Later runs record the
  author of each compaction.

**Luna again after the plan checks (`22227aa`).** The next commit refuses a
task option written beside `tasks`, points a fan-out that was not reduced at
`reduce`, marks a slice whose worker was compacted and tells the
orchestrator to cut smaller, and records in the harness who wrote each
compaction and how many tasks outgrew a worker. Only Luna's ALG arm was run
again. Its Build rows are the ones from `97ec760`. Terra and Sol were not
rerun: they did not take the paths those changes touch.

| Model | Records | Build | ALG team |
| --- | ---: | --- | --- |
| Luna | 240 | declined, 676 s, 68 calls, 316k input + 120k cached | correct, 196 s, 9 calls, 6 worker sessions, 94.2k input + 91.0k cached |
| Luna | 720 | declined, 16 s, 4 calls, 12.3k input + 7.4k cached | right tool, counts not exact, 241 s, 7 calls, 37 worker sessions, 510k input + 369k cached |
| Luna | 1,440 | declined, 24 s, 5 calls, 16.9k input + 14.4k cached | right tool, counts not exact, 282 s, 14 calls, 25 worker sessions, 506k input + 316k cached |

| Model | Records | Evidence | Build: peak context | Build: evidence it read | ALG: peak context | ALG: evidence it read | ALG: returned by the team |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | 240 | 136,151 bytes | 41,417 (126%), 18 compactions | 2,070,440 chars | 7,166 (22%) | 4,756 chars | 6,248 chars |
| Luna | 720 | 409,055 bytes | 11,243 (34%) | 24,495 chars | 6,703 (20%) | 5,260 chars | 6,418 chars |
| Luna | 1,440 | 817,862 bytes | 15,910 (49%) | 37,043 chars | 23,823 (73%), 1 compaction (1 written by a model) | 25,314 chars | 102,359 chars |

| Model | Records | Slices and checks | Tasks done / failed | Record reads (distinct) |
| --- | ---: | --- | --- | --- |
| Luna | 240 | 6 sessions in 2 runs, 0 reduced fan-outs | done 6, 1 too large for a worker | 743 (240) |
| Luna | 720 | 37 sessions in 3 runs, 1 reduced fan-out | done 37 | 1,469 (720) |
| Luna | 1,440 | 25 sessions in 2 runs, 1 reduced fan-out | done 25 | 1,443 (1,440) |

- **All three runs gave a graded answer, against one of three before.** Only
  the 240-record answer had the exact counts. At 720 records the answer was
  259/2710 (the count is 264/2710) and at 1,440 it was 500/5158 (the count
  is 508/5260). The grader accepts both on the rate.
- **720 records.** The first fan-out was again not reduced. The next call
  ran the same range with `reduce: "sum"` and one key per tool, and the
  answer came from those totals with the root agent at 20% of its window.
  The harness keeps the first 2,500 characters of a tool result, so the hint
  that follows a fan-out that was not reduced is not itself in the evidence.
  The undercount is the workers': with 40 records each, some missed records,
  and no check was run.
- **1,440 records.** Luna used `reduce`, but asked each worker for one total
  over all tools and a per-tool breakdown in prose. Summed totals over all
  tools cannot answer a per-tool question, so it read all 24 slices one by
  one, was compacted by a summary a model wrote, and read them again:
  102,359 characters returned and a peak of 73% of its window. Terra and Sol
  had asked for one key per tool. The tool's description says to name the
  data keys; it does not say that every number the answer needs must be one
  of them. Its first call also named a checker as a task's specialist and
  was refused, and it then ran without a check.
- **240 records.** It ran four plain tasks of 60 records each, after two
  calls were refused (an unknown specialist, then a checker named as a
  task's specialist). One worker was compacted and its task was marked; the
  answer was exact all the same.
- These are single runs. They show what happened after the change, not how
  much of it the change caused.
