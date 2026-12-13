# Checked decisions and transfer after compaction

December 12, 2026 · Linux · OpenCode 2.3.2 · Bun 1.3.14 · `openai/gpt-6-luna`
· [Study design](../benchmark/decision-milestones.md)

**Build passed 3/4 industrial cases. ALG passed 2/4 with retrieval enabled
and 2/4 with it disabled.** All three arms solved both transfer problems.
The procedure reached the right sessions, but it produced no final-answer
gain. Keep automatic promotion and context reduction off.

## Can the checker repair a decision?

**Yes in the controlled cases.** Two explicitly supplied wrong drafts were
challenged, corrected and supported. The correct draft was supported on the
first call. All five requested checks reached a separate, tool-free generation
using the same model. Each final answer matched the supported bytes and
passed the external grader. Both required source records were visible in
all three first decision requests after manual compaction.

| [Analyst draft](../benchmark/review-probes.ts) | Before review | Review sequence | Delivered |
|---|---|---|---|
| Panel rescan | Wrong acceptance | Challenge, support | Correct rejection |
| Renewal across the boundary | Correct acceptance | Support | Correct acceptance |
| Duplicate lab results | Wrong rejection | Challenge, support | Correct acceptance |

The [three receipts](decision-review.csv) include 32 calls, 48,841 input
tokens (4,864 cached), 2,237 output tokens and five repeated reads.
The owner was explicitly told to submit the analyst draft. This tests repair
and preservation when requested. It gives no estimate of voluntary review
coverage in a population. A separate generation does not guarantee independent
errors.

## Did a saved procedure help in a fresh session?

The source owner solved a capacity auction after compaction. The checker
supported its exact answer, which passed all nine external checks. A separate
generation after delivery created the [procedure](auction-method.json).
It passed five checks covering the decision steps, input roles, applicability,
counterexample and independence from case-specific answers. The source
cost 10 calls, 17,187 input and 1,624 output tokens. This includes 901 input
and 383 output for the learning call. No method was approved or executed.

Only one complete three-way comparison finished in the original project.
The seed-library task had a **three-way tie on delivered correctness**.

| [Observed arm](decision-transfer.csv) | First proposal | Review | Final | Repeated reads | Calls | Input | Output |
|---|---|---|---|---:|---:|---:|---:|
| Build | No proposal | — | Pass | 2 | 8 | 12,490 | 1,220 |
| ALG, retrieval off | Failed time effect | Challenge, support | Pass | 2 | 12 | 24,442 | 2,411 |
| ALG, retrieval on | Pass | Challenge, support | Pass | 3 | 14 | 30,626 | 2,633 |

Both ALG sessions recovered nine of nine facts. Only retrieval on received
the complete procedure before deciding. The checker caught a spontaneous
counterfactual error with retrieval off and challenged an externally correct
proposal with retrieval on. First-draft quality and final accuracy tell
different stories here. Build's zero exact rows in the first decision
request measures literal text availability. It could still read the files.

**The study stopped at assignment 5 of 13.** On the reading-room task
with retrieval off, OpenCode advertised a denied `skill` stub. A call was
attempted and did not complete. The scope check rejected the session even
though its answer passed the external rubric. Its ten calls stay in the
cost record. Eight assignments were never issued. No arm was retried.
All 54 admitted calls have matching terminal usage. The transfer CSV shows
the external grade separately from the scope failure. Per-assignment grades
were reconstructed from immutable answers and reads after the stop. No
complete report exists for this study.

## Industrial replication

The [four new cases](../benchmark/industrial-cases.json) were authored
and [checked independently](../benchmark/industrial-validation.md)
before qualification. Each of the [12 live assignments](decision-industrial.csv)
got a fresh session and identical evidence access. After the first study
stopped, the replication hid only the denied skill stub using the same
test hook in every arm. Build ran without ALG. No call outside the allowed
tools occurred. Both ALG arms restored the same isolated catalog containing
only the earlier live procedure, reinserted with a replay origin. No source
transcript, answer, trusted skill or prior target history was supplied.

| Task | Build | Retrieval off | Retrieval on | Complete reminder with retrieval |
|---|---|---|---|---|
| Kiln, weighted threshold | Pass | Pass | Pass after invalid tool call | Yes |
| Brine, pooled fraction | Pass | Corrected to pass | Pass | Yes |
| Spindle, superseded clock | Pass | Fail | Fail | Yes |
| Scrubber, unrelated routing | Fail | Correct changed to wrong | Fail | No |

Enabled against disabled yielded four ties. Enabled against Build yielded
three ties and one loss. There were no missing pairs. Recomputing the
answers, source digests and citations separately agreed with all 12 grades.
All 12 got the eligibility question right. Every failed answer incorrectly
answered a question about execution that was outside the requested scope.
Build also answered an unasked timing question on the scrubber case.
Both arms missed the changed-rule case, including the arm without
retrieval. Neither arm received a reminder on the unrelated case. The
comparison cannot attribute the failures to the saved procedure.

Across eight ALG sessions, 13 tool attempts produced 11 independent
generations. One invalid argument and one duplicate reservation were
refused. One generated verdict was invalid. The ten valid verdicts were
six challenges and four supports. All four supports matched correct
deliveries. Five sessions had an unbroken attempt chain, including three
of the four verified deliveries. A recovered refusal remains visible even
when the final answer has a valid delivery receipt.

Of four correct first reviewed drafts, three stayed correct. One wrong
draft was repaired. In the scrubber control without retrieval, the reviewer
challenged a correct answer. The owner changed it to a wrong one and
delivered it despite another challenge. That loss cancels the one repair
in the aggregate. None of the four failures earned verification credit.

| Arm | Calls | Input | Cached input | Output | Repeated reads | Elapsed seconds |
|---|---:|---:|---:|---:|---:|---:|
| Build | 28 | 41,706 | 9,984 | 4,728 | 8 | 131.5 |
| Retrieval off | 42 | 84,827 | 8,576 | 9,806 | 8 | 246.3 |
| Retrieval on | 37 | 75,940 | 6,272 | 8,199 | 8 | 207.8 |

All 107 requests had matching terminal usage. Each ALG arm restored
30/30 exact facts across the four manual cuts. All three arms reread
both files on every case. Restoration did not reduce repeated reads.
There were no automatic compactions in this cohort. Times are descriptive
and include concurrent local validation.

## What changed after measurement

Preview.34 makes the decision-only tool require a string proposal, matching
the validator. The observed invalid call was recorded without its arguments,
so its exact cause is unknown. Future receipts distinguish missing, empty,
wrong-type, oversized and extra-field errors without retaining arbitrary
keys or values. The checker can flag a scope error. Guidance asks the
owner to test the challenge against current sources and preserve correct
claims. An unsupported answer still cannot earn verification credit.

The tool-contract tests failed on preview.33 and passed on preview.34.
Two scripted installed-host probes on `c395a9d` exercised a scope challenge
after manual compaction. Preserving the original answer after a mistaken
challenge received no verification credit. A warranted revision with
fresh support received credit for the exact delivered text. The response
policy was scripted. Whether real owners make the right choice is open.

**Next decision.** Test review on and off with the same recovery settings
on fresh paired questions that vary the requested scope. Require a verified
repair without losing a correct decision. Keep the current cases for
regression testing. The sample is too small for a general reliability claim.

## Reproduction

Use [the frozen protocols](../benchmark/decision-milestones.md). All runs
used fresh isolated hosts, identical source access and one requested native
compaction between inspection and decision. Each session had an 8,192-token
context, at most 16 requests including summaries and review, 10,000 output
tokens and 300 seconds. This does not measure automatic compaction under
sustained pressure. All live requests ran through local Linux OpenCode.
Provider inference was remote. No GitHub runner was used.

The first two rosters used preview.33 at `8c205ed`. An authentication
preflight expired before issuing an earlier roster. A separate sign-in
smoke check is excluded from benchmark usage. The scripted rehearsals
preceded live assignments and are excluded from accuracy estimates.
Raw transcripts and local host identities stay outside the repository.

| Study | Freeze SHA-256 | Report SHA-256 |
|---|---|---|
| Controlled review | `5e5ab0af4efa419a2f6013761eea1c1bccd54c47a6be88dbae3fdd9c52bc0395` | `b6d57a447e9a032cd329f1889713bb39104a0325b99d71cc1184e372a3add6cd` |
| Original transfer | `ee4dc2540dabcca3ed8764f6ee0a73b636891432c7c0c9a2d39efdb894e0c3d4` | Stopped, source summary `18ff4649dedfa0e02148ee77d9aa8983a27dde64282901fbf0be8661f526da4b` |
| Industrial replication | `8eef41c3a2697ac4e2a25036998d42f39bd9211472ed2eb620050373b2505b7c` | `d0d92dd83506981fff0a3ea75c8ea277044430435e0aee36ec301e8b3bfaa29c` |

The clean Linux archive of `384c339` matched the industrial harness and
the live preview.33 runtime, SHA-256
`cfa73e89c5f58e73107adb1d647eeb1786a6901186e6a865278d3b707525b445`.
The three live studies together issued 20 sessions and 193 requests,
using 355,715 input tokens including 39,680 cached, and 34,699 output.
No live assignment was repeated. The runtime tested after this comparison
was preview.34 at `c395a9d`, SHA-256
`8854f81326ba4f4481b14a44376c1d9500e192100cfb9f6a440e52dc590d4402`.
Both root and preview TypeScript checks passed on clean Linux archives
with locked offline installs. The local preview suite passed 623 tests on
`384c339` and 625 tests across 81 files on `c395a9d`. The latter has
no live accuracy measurement.
