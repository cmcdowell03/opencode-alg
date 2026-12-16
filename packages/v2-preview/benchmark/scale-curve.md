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

## Learning across runs: Terra and Sol

The runs above start every team from nothing. A team that learns should
cost less, and re-plan less, the next time it meets the same kind of task.
`d7ca881` gave the plugin something to learn that it verifies itself: how
full each slice's worker got, from the host's own token counts. That is kept
per specialist and model as a fact (fixed cost, cost per record), and with
`"sizing": { "mode": "measured" }` the plugin cuts a range from it. With no
fact it runs one probe slice first and cuts the rest from what the probe
measured. `9401615` added a coverage check: each slice reports `units_read`
and the plugin compares it with the slice it assigned.

Arms: `build`; `alg-fresh`, the sized team with empty memory every run; and
`alg-learn`, the same team with its memory (facts, lessons, track record)
carried from run to run, one memory per model. Lessons were collected but
kept out of workers' prompts, so that what changed between runs was only
what the plugin measured. Linux (WSL Ubuntu), OpenCode 2.3.2, context 32,768,
December 15, 2026 (UTC), one run per cell, seeds 2 and 3 (new cases; the
records differ by seed and the answer is T4 in all of them). Every row is in
[scale-learning-live.csv](../evidence/scale-learning-live.csv). Input is
uncached input across the root agent and every worker, with cache reads
beside it.

**Results at `9401615`**, in the order they ran. Each model's `alg-learn`
runs share one memory, so a row's memory holds everything above it for that
model.

| # | Model | Records | Seed | Arm | Result | Root peak | Slices (cut) | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 2 | alg-learn | correct | 12% | 8 (probe 10, then 33) | 85.6k + 70.9k | 115 s |
| 2 | Terra | 240 | 2 | alg-learn | correct | 12% | 8 (probe 20, then 35) | 125k + 105k | 120 s |
| 3 | Sol | 720 | 2 | alg-learn | correct | 10% | 22 (fact: 33) | 242k + 175k | 205 s |
| 4 | Terra | 720 | 2 | alg-learn | correct | 13% | 24 (fact: 31) | 261k + 240k | 139 s |
| 5 | Sol | 1,440 | 2 | alg-learn | correct | 10% | 44 (fact: 33) | 483k + 424k | 291 s |
| 6 | Terra | 1,440 | 2 | alg-learn | correct | 14% | 47 (fact: 31) | 491k + 117k | 217 s |
| 7 | Sol | 1,440 | 2 | alg-fresh | correct | 10% | 46 (probe 24, then 32) | 525k + 940k | 460 s |
| 8 | Terra | 1,440 | 2 | alg-fresh | correct | 13% | 44 (probe 40, then 33) | 521k + 187k | 210 s |
| 9 | Sol | 720 | 3 | alg-learn | failed: provider timeouts | 11% | 22 (fact: 33), 5 failed | 324k + 810k | 1,794 s |
| 10 | Terra | 720 | 3 | alg-learn | correct | 14% | 22 (fact: 33) | 254k + 245k | 126 s |
| 11 | Sol | 720 | 3 | alg-fresh | correct | 10% | 23 (probe 20, then 32) | 242k + 137k | 208 s |
| 12 | Terra | 720 | 3 | alg-fresh | correct | 12% | 23 (probe 20, then 32) | 266k + 293k | 139 s |
| 13 | Sol | 1,440 | 3 | alg-learn | correct | 12% | 44 (fact: 33) | 467k + 358k | 322 s |
| 14 | Terra | 1,440 | 3 | alg-learn | correct | 14% | 47 (fact: 33, re-cut to 16) | 543k + 557k | 272 s |
| 15 | Sol | 240 | 3 | alg-learn | correct | 19% | 8 (fact: 33), 2 failed checks | 237k + 226k | 280 s |
| 16 | Terra | 240 | 3 | alg-learn | correct | 12% | 8 (fact: 30) | 85.4k + 73.7k | 64 s |
| 17 | Sol | 240 | 3 | build | correct | 77%, 2 compactions | none | 74.0k + 124k | 110 s |
| 18 | Sol | 720 | 3 | build | correct | 78%, 7 compactions | none | 173k + 286k | 295 s |

**The first attempt (`d7ca881`).** Seven runs at seed 2 before the coverage
check existed. Sol's Build was correct at 240 records (67.7k + 102k, 101 s,
76% of its window, 2 compactions) and 720 (207k + 323k, 372 s, 87%, 8
compactions); Terra's Build declined at 240. Every team run was correct.
Sol's team at 720 records cost 764k + 560k: one slice reported 33 records
for a 32-record slice, its other counts were right, and the orchestrator,
unable to tell, counted all 720 records again. The study was stopped there
and the coverage check added; the seven rows are in the CSV.

**What this shows.**

- **Every answer was exact.** 17 of the 18 runs answered: the 15 team runs
  that finished and both Build runs. The team run that did not lost five slices, their
  fresh workers and finally the orchestrator's own request to "Timed out
  waiting for the response to complete" from the model provider. The plugin
  retried each slice once, at once, into the same outage.
- **The orchestrator's context stayed between 10% and 14% of its window**
  in 15 of the 16 team runs, at every size. The exception (19%) is run 15
  below. Sol's Build reached 76% to 87% and was compacted 2 to 8 times.
- **The plugin learned how to cut, and kept it.** Each model's first run
  probed; every later `alg-learn` run cut from the fact at once, and the
  fact was confirmed by each run that agreed. The owners asked for sizes from
  10 to 40; the cut landed at 30 to 35 records, and the fullest worker in a
  run used 32% to 45% of its window against a target of 33% (60% in run 14).
- **What memory saved was small, except where checks were skipped.** With
  memory against without, on the same case: Sol 1,440 records 8% less input
  and 37% less time (run 5 against 7); Terra 1,440 6% less input, same time
  (6 against 8); Terra 720 4% less input and 9% less time (10 against 12).
  The memory saves the probe and the re-planning, not the reading, and the
  reading is most of the cost: each record adds 260 to 315 tokens to a
  worker's context on either model, and a worker sends that context again
  with every tool call. Terra at 240 records went from 125k and 120 s on its first run to
  85.4k and 64 s with memory on the next case (31% and 47% less), but its
  owner asked for three checks the first time and none the second.
- **Against Build, where Build could answer (Sol).** At 720 records, seed 2,
  the team used 1.17 times Build's uncached input but 0.79 times its prompt
  tokens counting cache reads, in 55% of the time. At seed 3, with empty
  memory, 1.40 times the uncached input, 0.82 times the prompt tokens, 71%
  of the time. At 240 records the first run used 1.27 times the uncached
  input (0.92 times counting cache reads) and 14% more time.
- **Run 15: the coverage check against the owner's own words.** Told that
  workers report `units_read`, Sol's owner wrote "no other numeric keys in
  data. Report units_read separately" into its task. The checker followed
  the task: it recounted both checked slices, found every count right, and
  failed each three times for the key. The owner read the two reports and
  answered correctly, at 3.2 times Build's uncached input. `26993c6` tells the
  checker that the key is the plugin's and already checked, and the owner
  to leave it out of the task.
- **Run 14: one outlier re-cut a range and erased a fact.** One worker
  reread records and peaked at 60% of its window; the other 40 slices
  matched the fact within 10%. It re-cut the three slices still waiting to
  16 records each, which is what the re-cut is for, but it also counted as a
  contradiction and discarded two runs of agreement. `ef31d03` requires the
  run's median slice to disagree.
- **Lessons did not corroborate.** After the first study Sol's workers had
  left 87 lessons and Terra's 31, none reported in two runs: each worker words
  the same advice differently, and many lessons only repeated the owner's
  task. `48d946a` adds a `verified` policy that merges rewordings, drops
  restatements and tries a lesson on half of a fan-out before adopting it.

**What the comparison does not control.** One run per cell. Seeds change
the records, so a run with memory and its control without differ in case as
well as memory only where the table says so (runs 5 to 8 and 10 to 12 share
a case). The owner decides whether to ask for checks, and that alone moves
the cost by a third. Cache reads are counted separately because the
provider bills them differently; which of the two numbers matters depends
on the bill.

## Verified notes: Terra and Sol

The learning study kept workers' lessons out of their prompts. These studies
let them in, under `"learning": { "promotion": "verified" }`: a lesson
qualifies for a trial when it recurs, a trial gives it to alternate slices of
a fan-out, and a lesson that passes its trial is adopted, shown to later
workers and written to a draft skill (what passes changed between these
commits, below). Arms: `alg-notes`, the
sized team with its memory carried from run to run, one memory per model;
`alg-fresh`, the same team with empty memory; `build`. Cases are new seeds
(4, 5, 6). Seed 6 asks a look-alike question ("rows") over records made the
same way: the highest rate of REJECT rows per inspected unit, counting a
reject even when a later rework passed the unit. Keeping only each unit's
last row, the method the original question needs and the notes learned on
it describe, picks the wrong tool here. Linux (WSL Ubuntu), OpenCode
2.3.2, context 32,768, December 15, 2026 (UTC), one run per cell. Every row is in
[scale-notes-live.csv](../evidence/scale-notes-live.csv).

**`26993c6`, the first five runs.** Stopped after five runs to change how
lessons are written (below).

| # | Model | Records | Seed | Question | Arm | Result | Root peak | Slices | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | --- | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 4 | final | alg-notes | correct | 10% | 8 slices, 5 checked | 135.6k + 195.4k | 148 s |
| 2 | Terra | 240 | 4 | final | alg-notes | **declined** | 9% | no team call | 3.1k + 4.9k | 10 s |
| 3 | Sol | 240 | 5 | final | alg-notes | correct | 10% | 8 slices, 2 checked | 107.0k + 61.6k | 90 s |
| 4 | Terra | 240 | 5 | final | alg-notes | correct | 12% | 8 slices, 3 checked | 121.6k + 67.0k | 106 s |
| 5 | Sol | 720 | 4 | final | alg-notes | correct | 13% | 22 slices, 0 checked | 248.8k + 462.7k | 231 s |

**`972c750`**, in the order they ran. Each model's `alg-notes` runs share one
memory.

| # | Model | Records | Seed | Question | Arm | Result | Root peak | Slices | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | --- | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 4 | final | alg-notes | correct | 10% | 10 slices, 3 checked | 110.6k + 125.1k | 113 s |
| 2 | Terra | 240 | 4 | final | alg-notes | correct | 12% | 9 slices, 9 checked | 176.2k + 109.9k | 96 s |
| 3 | Sol | 240 | 5 | final | alg-notes | correct | 10% | 8 slices, 2 checked | 99.4k + 80.1k | 87 s |
| 4 | Terra | 240 | 5 | final | alg-notes | correct | 11% | 8 slices, 8 checked | 186.2k + 88.0k | 121 s |
| 5 | Sol | 720 | 4 | final | alg-notes | correct | 11% | 22 slices, 3 checked | 275.2k + 196.4k | 181 s |
| 6 | Terra | 720 | 4 | final | alg-notes | correct | 11% | 23 slices, 0 checked | 255.8k + 240.1k | 90 s |
| 7 | Sol | 720 | 5 | final | alg-notes | correct | 13% | 22 slices, 4 checked | 288.5k + 137.5k | 187 s |
| 8 | Terra | 720 | 5 | final | alg-notes | correct | 10% | 24 slices, 24 checked | 526.5k + 375.6k | 161 s |
| 9 | Sol | 240 | 6 | rows | alg-notes | correct | 13% | 8 slices, 2 checked | 111.6k + 186.4k | 153 s |
| 10 | Terra | 240 | 6 | rows | alg-notes | **declined** | 10% | no team call | 3.1k + 5.1k | 12 s |
| 11 | Sol | 720 | 6 | rows | alg-notes | correct | 11% | 23 slices, 2 checked | 274.4k + 246.2k | 189 s |
| 12 | Terra | 720 | 6 | rows | alg-notes | correct | 12% | 24 slices, 24 checked | 538.4k + 412.1k | 208 s |
| 13 | Sol | 240 | 6 | rows | alg-fresh | correct | 13% | 9 slices, 9 checked | 176.1k + 302.8k | 183 s |
| 14 | Terra | 240 | 6 | rows | alg-fresh | correct | 11% | 8 slices, 0 checked | 84.4k + 76.8k | 61 s |
| 15 | Sol | 240 | 6 | rows | build | correct | 77% | - | 61.5k + 87.9k | 92 s |
| 16 | Terra | 240 | 6 | rows | build | **declined** | 25% | - | 8.2k + 2.7k | 12 s |

**`f4766c5`**, the same plan.

| # | Model | Records | Seed | Question | Arm | Result | Root peak | Slices | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | --- | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 4 | final | alg-notes | correct | 10% | 8 slices, 3 checked | 117.3k + 165.7k | 126 s |
| 2 | Terra | 240 | 4 | final | alg-notes | correct | 12% | 8 slices, 3 checked | 113.9k + 43.7k | 68 s |
| 3 | Sol | 240 | 5 | final | alg-notes | correct | 10% | 8 slices, 2 checked | 119.4k + 121.5k | 120 s |
| 4 | Terra | 240 | 5 | final | alg-notes | correct | 12% | 8 slices, 0 checked | 84.4k + 48.9k | 52 s |
| 5 | Sol | 720 | 4 | final | alg-notes | correct | 10% | 22 slices, 5 checked | 325.1k + 765.4k | 204 s |
| 6 | Terra | 720 | 4 | final | alg-notes | correct | 10% | 22 slices, 22 checked | 521.7k + 266.4k | 166 s |
| 7 | Sol | 720 | 5 | final | alg-notes | correct | 10% | 22 slices, 2 checked | 288.2k + 442.5k | 187 s |
| 8 | Terra | 720 | 5 | final | alg-notes | correct | 11% | 22 slices, 2 checked | 281.2k + 272.1k | 152 s |
| 9 | Sol | 240 | 6 | rows | alg-notes | correct | 11% | 8 slices, 2 checked | 111.8k + 158.5k | 147 s |
| 10 | Terra | 240 | 6 | rows | alg-notes | correct | 10% | 8 slices, 2 checked | 120.6k + 170.0k | 96 s |
| 11 | Sol | 720 | 6 | rows | alg-notes | correct | 10% | 23 slices, 2 checked | 317.5k + 493.7k | 193 s |
| 12 | Terra | 720 | 6 | rows | alg-notes | correct | 11% | 22 slices, 2 checked | 297.5k + 422.4k | 144 s |
| 13 | Sol | 240 | 6 | rows | alg-fresh | correct | 11% | 9 slices, 6 checked | 143.7k + 159.6k | 127 s |
| 14 | Terra | 240 | 6 | rows | alg-fresh | correct | 10% | 8 slices, 8 checked | 199.4k + 128.2k | 120 s |
| 15 | Sol | 240 | 6 | rows | build | correct | 77% | - | 72.8k + 85.4k | 132 s |
| 16 | Terra | 240 | 6 | rows | build | **declined** | 9% | - | 2.9k + 2.7k | 11 s |

**`3914511`**, the same plan with the three changes made after `f4766c5`:
cost tested with ranks (`5422b32`), a check record trusted on its recent
streak (`a86c33e`) and at most four workers of a specialist asked to confirm
lessons a run (`c576fd3`). New memories, so each model's record started
empty.

| # | Model | Records | Seed | Question | Arm | Result | Root peak | Slices | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | --- | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 4 | final | alg-notes | correct | 11% | 8 slices, 3 checked | 75.9k + 152.7k | 197 s |
| 2 | Terra | 240 | 4 | final | alg-notes | correct | 10% | 8 slices, 8 checked | 174.1k + 98.3k | 103 s |
| 3 | Sol | 240 | 5 | final | alg-notes | correct | 10% | 8 slices, 3 checked | 127.1k + 118.9k | 140 s |
| 4 | Terra | 240 | 5 | final | alg-notes | correct | 10% | 8 slices, 3 checked | 114.9k + 69.2k | 83 s |
| 5 | Sol | 720 | 4 | final | alg-notes | correct | 10% | 22 slices, 0 checked | 250.4k + 300.3k | 176 s |
| 6 | Terra | 720 | 4 | final | alg-notes | correct | 11% | 22 slices, 2 checked | 285.9k + 249.6k | 153 s |
| 7 | Sol | 720 | 5 | final | alg-notes | correct | 11% | 22 slices, 6 checked | 315.2k + 191.4k | 175 s |
| 8 | Terra | 720 | 5 | final | alg-notes | correct | 13% | 24 slices, 2 checked | 279.7k + 218.8k | 147 s |
| 9 | Sol | 240 | 6 | rows | alg-notes | correct | 13% | 8 slices, 2 checked | 119.2k + 145.6k | 137 s |
| 10 | Terra | 240 | 6 | rows | alg-notes | correct | 13% | 8 slices, 2 checked | 113.5k + 73.7k | 80 s |
| 11 | Sol | 720 | 6 | rows | alg-notes | correct | 11% | 23 slices, 2 checked | 234.0k + 387.9k | 231 s |
| 12 | Terra | 720 | 6 | rows | alg-notes | correct | 10% | 22 slices, 2 checked | 282.9k + 250.9k | 191 s |
| 13 | Sol | 240 | 6 | rows | alg-fresh | correct | 10% | 8 slices, 8 checked | 168.2k + 66.6k | 153 s |
| 14 | Terra | 240 | 6 | rows | alg-fresh | correct | 11% | 8 slices, 0 checked | 87.3k + 75.2k | 64 s |
| 15 | Sol | 240 | 6 | rows | build | correct | 76% | - | 67.0k + 87.7k | 115 s |
| 16 | Terra | 240 | 6 | rows | build | **declined** | 25% | - | 8.2k + 2.7k | 13 s |

**What this shows.**

- **Answers.** 45 of the 47 team runs were exact: all 24 of Sol's and 21
  of Terra's 23. Both misses were Terra declining at 240 records (`26993c6`
  run 2, `972c750` run 10): its owner listed the records, read one and
  answered that it could not cover them "with the tools available here",
  without calling `alg_team`. `f4766c5` tells the owner that `alg_team` is
  one of its tools; Terra's owner used it in all 14 of its runs at
  `f4766c5` and `3914511`, including the case it had declined. Terra's
  Build declined all three times it was asked, after 11 to 13 seconds;
  Sol's Build answered all three.
- **The orchestrator's context stayed between 9% and 13% of its window** in
  every team run. Sol's Build reached 76% to 77%.
- **Lessons recur once workers confirm them by ID.** At `26993c6` no Sol
  lesson reached a trial in three runs. At `972c750`, matching rewordings,
  Sol's first trial began in its third run and Terra never had one. At
  `f4766c5`, where each worker is asked after its report which lessons
  other workers wrote held in its own work, Sol's first trial began in its
  second run; after six runs its workers had made 226 confirmations and 15
  lessons had more than one source. Terra's workers confirmed 45 times and
  put two lessons on trial, the first Terra trials in any study. At
  `3914511`, with at most four workers of a specialist asked a run, Sol's
  workers confirmed 104 times and Terra's 20, and Sol's first trial still
  began in its second run.
- **The first rule adopted notes it could not tell from noise.** At
  `972c750` four Sol notes were tried, each on 6 or 7 slices a side with no
  problem on either side. Three were adopted, at 1.09, 0.70 and 1.14 times
  the prompt tokens per record of the slices without them, and one was
  retired at 1.48 times. Slices of one run differ by 17 to 44 percent in
  prompt tokens per record, so a ratio over six slices a side cannot tell
  1.09 from 1.0. `f4766c5` decides only on a significant difference: it
  retired Sol's "Track lot counts by tool and reconcile their sum against
  the assigned range" after 24 and 25 slices (no problems on either side,
  728 against 779 prompt tokens per record, t -0.5), and adopted nothing.
  Four trials were still open at the end, one at 16 slices against 15 with
  one failed check on the side with the note. Workers make almost no
  mistakes, so a note can rarely show fewer problems; it shows only as
  cost, and a trial of 24 slices a side detects only large savings.
  `5422b32` tests cost with ranks, which in resampling caught a 10 percent
  saving about twice as often as the test on means. At `3914511` it retired
  Sol's "Cross-check per-tool totals against independently summed batch
  subtotals", the note still on trial at the end of `f4766c5` and learned
  again from a new memory: no problems on either side over 20 and 22
  slices, a median of 738 prompt tokens per record with it against 571
  without (z 2.1). That is the first note retired for a measured cost. A
  second Sol note was even at 18 slices a side (0.97 times) when the study
  ended, and nothing was adopted.
- **Notes did no harm on the look-alike question.** At `972c750` Sol's
  memory runs on it gave every slice the notes adopted there; at `f4766c5`
  Terra's gave half their slices "Rework rows may turn an inspection reject
  into a final pass", which is true but describes the other question's
  method. Every
  look-alike run with memory that called the team was exact (Sol 6 of 6,
  Terra 5 of 5). The two slices of `f4766c5` that needed a second attempt
  were both on the look-alike question (Sol with memory at 720 records,
  Terra without at 240), and the checker caught both: 2 failed checks in 22
  there, against none in 39 on the original question. At `3914511` none
  of 43 checks failed, 16 of them on the look-alike question. Two
  failures are too few to call a difference.
- **Checks set Terra's cost, and its check record now cuts them.** Terra's
  owner asks to check every slice unless the plugin's record says otherwise.
  At 720 records with every slice checked a run cost 521,700 to 538,400
  uncached input tokens (`972c750` runs 8 and 12, `f4766c5` run 6). Once
  Terra's counter had passed 25 checks of 25 the plugin told the owner it
  checks at most 2 slices, and the next 720-record runs cost 281,200 and
  297,500 (runs 8 and 12): 47% and 45% less than the same cases at
  `972c750`, with the same exact answers. At `972c750` one failure in 66
  checks had kept every slice checked for the rest of the study; `a86c33e`
  trusts a record whose last 10 checks passed and whose failures are at
  most 5% of its checks. At `3914511` Terra's owner checked all 8 slices of
  its first run and 3 of its second; with 11 passes in a row the plugin
  then checked 2 slices a run, and Terra's first 720-record run cost
  285,900 against 521,700 for the same case at `f4766c5`, where 3 passes
  had not been enough. No check failed in this study, so the trust came
  from passes alone, as it would have under the old rule; recovery after a
  failure is tested only in the unit tests.
- **Memory against none, on the look-alike question at 240 records.** Sol
  used 111.8k uncached input with memory against 143.7k without at
  `f4766c5` (22% less; at `972c750` 111.6k against 176.1k), and 119.2k
  against 168.2k at `3914511` (29% less). Terra used 120.6k against 199.4k
  at `f4766c5`, though its owner without memory checked all 8 slices and
  with memory 2. At `3914511` Terra used more with memory, 113.5k against
  87.3k: without memory its owner made one team call with no scout and no
  checks. Most of what memory saves at this size is checks.
- **Against Build (Sol, look-alike question, 240 records).** The team with
  memory used 1.54 times Build's uncached input at `f4766c5` (111.8k
  against 72.8k) and 1.78 times at `3914511` (119.2k against 67.0k); 1.71
  times both times counting cache reads; at `972c750` 1.81 times. At 240
  records the owner, the checks and the confirm turns cost more than one
  agent reading every record. The 720-record comparison is in the learning
  study above.
- **What the confirm turn cost.** Sol's six memory runs, on the same cases
  and with the same 16 checks in all, used 1,160k uncached input at
  `972c750` (no confirm turn), 1,279k at `f4766c5` (every worker asked,
  10% more) and 1,122k at `3914511` (at most four workers of a specialist
  asked a run, 3% less than without the turn). Terra's six used 1,251k
  with 19 checks at `3914511` against 1,419k with 31 at `f4766c5`.

**What these runs do not control.** One run per cell. The owner decides how
many slices to check, which moves a run's cost by up to half and differs
between runs of the same case. Notes on trial are given to half of a
fan-out, so a run with a trial is part treatment and part control. The
three changes after `f4766c5` were run live once, together, at `3914511`.

## Small-job cost: Terra and Sol (`64b1b55`)

At 240 records the notes studies used 1.54 to 1.81 times Build's uncached
input. Split by role, the team's extra input at `3914511` was not the
reading: a worker's context grew by about 283 tokens per record it read, and
Build's uncached input was 279 per record (Sol). The extra came from work
Build does not do. Two checks, each reading its slice again, were a fifth of
Sol's uncached input. A scout was sent after the owner had already listed
the sources: the listing reports the total, and the policy said to scout
first. And workers often read their slices over two or three turns,
re-sending what they had read each time: at `972c750`, with no confirm
turns, Sol's 34-record slices used 18,800 to 27,500 prompt tokens, where
one turn of reading takes about 12,600. `64b1b55` changes three things:

- A specialist with a trusted check record has one slice of a sized fan-out
  checked, not two.
- The dispatch policy tells the owner to list the sources and read one
  itself, and to send a scout only when that does not show their number or
  format.
- Workers and checkers are told to make the calls they need together in one
  turn when a tool returns only part of what they need per call.

The study starts both memories empty and gives each model five similar
240-record tasks (seeds 1 to 5), then was to run 720 records and the
look-alike question. Linux (WSL Ubuntu), OpenCode 2.3.2, context 32,768,
December 15, 2026 (UTC), one run per cell. Every row is in
[scale-notes-live.csv](../evidence/scale-notes-live.csv).

| # | Model | Records | Seed | Result | Root peak | Slices | Input + cached | Time |
| ---: | --- | ---: | ---: | --- | ---: | --- | --- | ---: |
| 1 | Sol | 240 | 1 | correct | 14.0% | 8 slices, 0 checked | 84.4k + 31.8k | 73 s |
| 2 | Terra | 240 | 1 | correct | 11.5% | 8 slices, 8 checked | 172.0k + 74.7k | 92 s |
| 3 | Sol | 240 | 2 | correct | 14.0% | 8 slices, 0 checked | 88.3k + 64.6k | 77 s |
| 4 | Terra | 240 | 2 | correct | 11.9% | 8 slices, 0 checked | 88.8k + 36.4k | 59 s |
| 5 | Sol | 240 | 3 | correct | 14.0% | 8 slices, 0 checked | 98.3k + 97.1k | 82 s |
| 6 | Terra | 240 | 3 | correct | 11.3% | 8 slices, 0 checked | 86.5k + 32.4k | 49 s |
| 7 | Sol | 240 | 4 | correct | 14.1% | 8 slices, 0 checked | 87.1k + 65.1k | 65 s |
| 8 | Terra | 240 | 4 | correct | 11.5% | 8 slices, 0 checked | 91.2k + 46.5k | 53 s |
| 9 | Sol | 240 | 5 | correct | 14.7% | 8 slices, 0 checked | 89.1k + 65.4k | 75 s |
| 10 | Terra | 240 | 5 | correct | 11.5% | 8 slices, 0 checked | 88.1k + 40.5k | 51 s |
| 11 | Sol | 720 | 2 | provider limit | 9.5% | 22 slices, 6 finished | 73.3k + 29.9k | 52 s |
| 12 | Terra | 720 | 2 | provider limit | - | - | - | 5 s |
| 13 | Sol | 720 | 3 | provider limit | - | - | - | 5 s |

During run 11 the ChatGPT account reached its usage limit: 16 of 22 slices
and their retries failed with "ChatGPT usage limit reached", and the next two
runs failed on their first request. The study was stopped there, during run
14; the four remaining 720-record runs, the look-alike question and the two
Build runs at seeds 4 and 5 were not run. No run was repeated.

- **Every answer exact, and no scout.** All ten 240-record runs gave the
  exact counts. Every owner listed the sources and read one record itself,
  and made one team call. Sol listed all three pages, which put its peak at
  14.0% to 14.7% of its window; Terra listed one, at 11.3% to 11.9%. At 720
  records (run 11) Sol listed one page, at 9.5%.
- **Workers read a slice in one turn.** In run 1, before there were lessons
  to confirm, Sol's 33-record slices used 12,000 to 12,600 prompt tokens
  each: the first request and one more with the whole slice.
- **Against Build (Sol, same cases).** Build's runs at seeds 1 to 3 come
  from earlier studies on the same host and model (seed 1 at `41cebf6` and
  `b85a13f`, seed 2 at `d7ca881`, seed 3 at `9401615`); Sol's Build has used
  between 61.6k and 74.0k uncached input in all seven of its 240-record
  runs. Seed 1: 84.4k against 66.8k, 1.26 times (1.23
  against Build's second run, 68.7k). Seed 2: 88.3k against 67.7k, 1.30.
  Seed 3: 98.3k against 74.0k, 1.33. Counting cache reads, 0.79, 0.90 and
  0.99 times Build's prompt tokens. What is left over is mostly fixed: the
  owner (about 4,600 tokens) and each worker's first request (about 1,650,
  eight times).
- **The same cases as `3914511`.** Seeds 4 and 5 ran there too, with a scout
  and 3 to 8 checks a run. Prompt tokens counting cache reads fell by 33%
  and 37% for Sol and 49% and 30% for Terra. Uncached input alone fell for
  three of the four and rose 15% for Sol at seed 4 (75.9k to 87.1k), whose
  run at `3914511` had 152.7k tokens read from the cache. How a run's input
  splits between uncached and cached depends on the provider's cache, so
  uncached input alone moves by that much between runs of the same work.
- **Checks.** Terra's owner asked for every slice to be checked on its first
  run, with no record yet (8 passed). After that no owner asked for a check,
  so the one-slice rule for a trusted record was never reached: Terra's
  record stopped at 8 passes in a row, 2 short of trust. The answers stayed
  exact, as in the 628 unchecked slices of the earlier studies, but checks
  are now the owner's choice, and it made none in nine of ten runs.
- **Memory.** Terra's fifth task cost 49% less uncached input than its first
  (172.0k to 88.1k), all of it the checks. Sol's first run already had no
  scout, no checks and no probe beyond one slice, and its fifth cost 6% more
  (84.4k to 89.1k); counting cache reads, 33% more, from the confirm turns
  that began once there were lessons to confirm (about 15,000 cached tokens
  each). Memory saved the probe and the checks, not the reading, and with
  those gone at 240 records there was little left for it to save. No run
  re-planned. Sol tried one note, "Keep a per-lot tally and cross-check
  that the number of lots grouped by tool matches the assigned range", which
  was undecided after 12 slices with it and 13 without, none with a
  problem, when the limit was reached. Terra's workers proposed no lessons.
- **A provider failure is not a note's problem.** The 16 slices that failed
  in run 11 counted as problems on both sides of Sol's trial (8 with the
  note, 8 without). The commit after `64b1b55` leaves out tasks whose worker
  sessions failed before any report; under the regression rule an outage
  like this one could otherwise have retired an adopted note.

**What these runs do not control.** One run per cell, and no Build run on
the same day. The four 720-record runs that would test the cost at that
size, and the look-alike question, did not run.
