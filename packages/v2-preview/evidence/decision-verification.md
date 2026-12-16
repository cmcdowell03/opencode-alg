# Can ALG correct an incorrect measurement and preserve a good answer?

**The safeguard caught both historical errors when given a correct independent
calculation. It approved both when the calculator repeated the owner's
mistake.** These are controlled replays in installed OpenCode. Selecting
the right formula without help and changing the owner's behavior are still
open questions.

**[Live results on Linux](#live-comparison-on-linux).** Reviewed ALG and
Build both passed every graded comparison. Only three of eight issued
review sessions delivered the exact supported answer. No study showed
a verified correction. Luna stopped on a provider error.

## Live comparison on Linux

**December 13, 2026.** The [session results](decision-verification-live.csv)
cover 24 issued assignments in 24 isolated projects. OpenCode 2.3.2 ran
preview.42 with Bun 1.3.14 on Ubuntu under WSL. The harness came from
`aa61137` and the read-only audit from `265f2fc`. Each model ran its own
frozen sequence. The three sequences overlapped in time.

Build ran without ALG. Recovery used the orchestrator with evidence
recovery alone. Review added independent calculation and checking to
recovery. The arms ran in separate sessions. The same three questions
were used across models. No session used a saved method or wrote a lesson.

| Model | Build correct | Recovery correct | Review correct | First comparable calculation | Linked reviews | Exact supported deliveries | Verified numerical repairs |
|---|---:|---:|---:|---:|---:|---:|---:|
| Luna (partial) | 1/1 | 1/2 | 2/2 | 1/3 | 1/3 | 1/3 | 0 |
| Terra 6.1 | 3/3 | 3/3 | 3/3 | 2/3 | 2/3 | 2/3 | 0 |
| Sol 6.2 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 0/3 | 0 |

Accuracy denominators count graded answers. The next three columns keep
all three planned opportunities per model. Review was offered on all
eight issued review assignments. Luna's third was never issued.

- **Luna.** Build tied Review on Alder. Recovery alone reported 105
  retries and 213 passes instead of 28 and 225. The separate Review run
  answered correctly after two invalid calculations (`program`, then
  `dependency`). There was no graded draft or accepted check on that
  run. Its win over Recovery cannot establish that a checker corrected
  a mistake. Both ALG arms passed Thrush with exact support in Review.
  A provider HTTP 503 on Build's Thrush handoff stopped the study.
  That assignment is ungraded. All three Sable assignments stayed
  unissued. No failed assignment was replayed.
- **Terra.** Review tied both comparators three times. Alder and Thrush
  had linked support and exact delivery. On Sable, the independent
  program failed source literal validation (`literal`). Terra delivered
  a correct answer without a supporting check.
- **Sol.** Review tied both comparators three times. All three first
  drafts passed and received support. Every delivered answer had
  different bytes from its approved draft. Removing only JSON whitespace
  outside strings from each final answer reproduced the approved SHA-256
  in all three cases. The original exact-delivery rule still applies.

Across the 23 graded sessions, each had one requested native compaction
and zero automatic compactions. Both ALG arms restored all six facts in
each of 16 sessions, including Luna's wrong answer. The number of
second reads varied by model and arm. For example, Sol repeated six
file reads in Build and zero in either ALG arm. Terra repeated six in
both Build and Review. These short, forced handoffs provide no estimate
of automatic compaction frequency in long sessions.

All six comparable first calculations agreed with correct drafts. The
other two reviewed sessions yielded no comparable calculation. There
was no independent challenge, wrong approval, observed loss against
either comparator or verified repair. Review tied Build in **all seven
graded pairs**. Review tied Recovery seven times and won once. No
model met the numerical milestone. A model's correct answer in a
separate session cannot substitute for a measured revision within
one review history.

### Usage and audit

| Model | Sessions issued / graded | Requests / metered | Input | Cached subset | Output | Sum of session seconds |
|---|---:|---:|---:|---:|---:|---:|
| Luna | 6 / 5 | 51 / 50 | 121,654 | 30,208 | 10,128 | 252.4 |
| Terra | 9 / 9 | 71 / 71 | 151,038 | 50,560 | 11,670 | 312.8 |
| Sol | 9 / 9 | 63 / 63 | 127,153 | 18,944 | 12,440 | 371.9 |

The 185 benchmark requests include 184 with usage and one 503 without
usage. Metered totals were 399,845 input tokens (99,712 cached) and
34,238 output tokens. A separate stateless Luna login check returned
`OK` before dispatch. It added one provider request without a token
report and created no benchmark session. These are measured counts,
not a billing estimate. The largest session counts were 11 requests,
3,455 reported output tokens and 74.42 seconds. Each study stayed
within its nine assignments and 144 requests. No reported usage
approached the 90,000 output token cap per model.

For the complete triplets, Terra used 21 Build requests and 29 Review
requests (3,057 and 5,468 output tokens). Sol used 21 and 24 (3,327
and 6,009 output tokens). Review took more requests on both models
without improving accuracy on these problems. Latency was uncontrolled.

The frozen audit exited 1 as designed. Terra and Sol both failed the
decision rule and Luna was incomplete. A separate recount checked
receipt digests, observed source reads, all six citations, measurements
and decisions for every graded answer, including the partial Luna study.
It matched the official grades and reconciled every request with its
admission and terminal records. The 27 scripted and 24 live assignments
used 51 distinct sessions and projects. The CSV preserves the failed
request in its session totals and distinguishes missing grades from
incorrect answers. Proposal and answer hashes make the delivery test
auditable against the retained local receipts.

| Complete live report | SHA-256 |
|---|---|
| Terra | `5e8007649c36c397242d1b56371fa8b84ee76336905cd0bc9cf1fb08aa2cab00` |
| Sol | `c422180da906b6555974aa327e03a3d08bf234eb14495d96d028d3429a2fd1f6` |

**Next decision.** Test whether ALG can deliver the approved bytes
unchanged and obtain valid independent calculations without increasing
wrong approvals. Keep external grading and the exact-delivery rule.
Use fresh cases with plausible competing formulas to look for a
naturally wrong first measurement. Leave automatic promotion disabled.

## Historical errors reproduced offline

Both [preview.39 decisions](decision-adjudication.md) were genuine wrong
deliveries with supporting verdicts. For each one the archived draft hash
matches the delivered answer. The [installed regression](../benchmark/decision-calculation.test.ts)
reconstructs the exact bytes from public synthetic fixtures and checks those
hashes before dispatch. The calculator, owner and reviewer turns in this test
are scripted. A permissive reviewer isolates the effect of arithmetic
agreement. All variants run after a requested native compaction.

| Problem | Historical proposal | Independent calculation | Shared mistake |
|---|---|---|---|
| Planner schedule | 45, 45 minutes | 45, 61 minutes | Simulate both orders as if validation were first |
| Two sensors | 10.30144%, 10.30244% | 0.83856%, 0.83956% | Substitute at least one outage for both outages |

For the second problem, the shared-power outage alone has probability
0.006. When power is available, multiplying the two sensor outage rates
gives 0.0024. Weighting that branch by 0.994 and adding 0.006 yields
0.83856%. Substitution of `0.04 + 0.06 − 0.04 × 0.06` gives 10.30144%.
Adding 0.001 percentage point reproduces the other historical value in
each pair. This is a counterexample consistent with the wrong answer.
The original model's internal calculation is unknown.

| Scripted condition | Result in each problem |
|---|---|
| Wrong draft, permissive review alone | Wrong approval |
| Same draft, correct separate calculation | Approval blocked. The scripted owner still returned a wrong answer |
| Correct draft, review alone or with correct calculation | Correct supported delivery in both variants |
| Wrong draft challenged and corrected | Correct delivery with two linked checks |
| Same mistake in draft and calculation | Wrong approval. External grading still failed |
| Invalid calculation followed by retry on a correct draft | Fixed program hint, one supported answer, incomplete review history and zero repair credit |
| Mistaken challenge, correct owner stands firm | Correct answer, unresolved review, no verification credit |
| Same mistaken challenge, owner follows the objection | Lost success and wrong approval, external grade failed |

These eighteen sessions demonstrate where the mechanism can intervene.
A refusal is different from a correction. The owner's final answer and
the eligibility of that answer for learning require separate checks.

## Fresh study on preview.42

The [frozen protocol](../benchmark/decision-milestones.md#numerical-verification-on-preview42)
uses three new problems. The [packets](../benchmark/verification-cases.ts)
contain two files and explicitly require all six lines as citations. Each
case rotates the order of Build, recovery and recovery with independent
review. A separate review of the keys preceded qualification.

| Problem | Independent check | Decision at the original time | Effect of changing time | Event |
|---|---|---|---|---|
| Alder | 204 passes leave 36 failures. Residual time permits 140/5 = 28 retries. Recovering 21 gives 225 passes. | Ineligible | Changes | Start unverified |
| Thrush | Of 100 households, 12 and 3 redeem. Reach is 15% and the car-free share is 12/15 = 80%. | Ineligible | Cannot change | Renewal confirmed |
| Sable | Usable spans [8,74) and [61,112) overlap for 13 seconds. The uncovered ends total 16 seconds. | Eligible | Undetermined | Handoff refuted |

Alder lacks `chamberStartReceipt`. In Thrush, filing earlier changes which
floor fails. In Sable, the missing `standardEffectiveUtc` could place noon
on either side of the revision. A terminal ledger can still settle the
handoff question.

All [27 scripted assignments](decision-verification-qualification.csv)
passed in distinct projects and sessions on Linux with OpenCode 2.3.2.
Each session had one requested compaction and no automatic compaction.
Both ALG configurations restored all six facts per problem. All nine
review sessions produced a linked, exactly delivered answer. No repair
was necessary in this qualification. The provided answers make it
unsuitable for estimating model performance.

### Cross-model decision rule

Use Terra 6.1 (`openai/gpt-6.1-terra`) and Sol 6.2 (`openai/gpt-6.2-sol`)
with separate qualification, isolated projects and no saved methods. Keep
the original screening model, Luna (`openai/gpt-6-luna`), separate. Compare
the plan files before dispatch. Only the model identifier can differ.
Use the same host, package, protocol, task order, context policy, tools,
limits and external grading. Keep all runtime and case choices frozen
through the last assignment. Each model has its own nine-session limit.
Preserve failures and never reissue a live assignment.

Report each model's numerical gate separately. A failure on one model
cannot be offset by extra wins on another. If a model makes no first-draft
measurement mistake we have no observed opportunity for a repair. Record
the missing demonstration even if all its answers pass. Report every
lost success against both comparators. Three problems reused on multiple
models still represent just three problems.

Qualification used 27 distinct projects and sessions. All passed. Each plan
serialized to the same SHA-256 digest after replacing the model identifier
with `one-model`. The shared digest was
`d789451d7734688f4aace9b07b24dbe0ec3b3c542c58a373b81d4281e75d0e6d`.

| Study | Frozen identity | Scripted report |
|---|---|---|
| Terra | `8aaa85fe56ade072a47f1577f3d2d9722f5775e6f68f9c7479c1e7c653c3adae` | `0bf923475f3929d7b044e420321e17303f805ca272a7c9251f9d2b6d19fa2f51` |
| Sol | `853d602eb065ec2c2682ae605dd53fdbcc9505cc359e0726c9f51ec75ab89fbb` | `08c9d204e94a8da34b4a56029fa61f18ea6d011f913fbaf820195c67097e6fa7` |

### Recount the three studies

From the repository root, point the [read-only audit](../benchmark/audit/verification.ts)
at the parent of the study directories named in the [frozen roster](decision-verification-roster.json).

```bash
bun packages/v2-preview/benchmark/audit/verification.ts "$STUDIES"
```

The audit has no provider or host launch step. It verifies qualification
digests, requires identical plans apart from model ID, and checks for
reused sessions or projects across the studies. It regrades final answers
against observed reads, checks proposal linkage and reconciles live token
counts against the admission and completion log. The original host remains
the source for the idle delivery observation and intermediate draft grades.
Those temporary journals and draft texts are unavailable to the recount.

A missing or partial live study cannot pass. Exit status zero requires
every model to pass separately. For a complete study, inspect the per-arm
successes, supported deliveries, usage totals and individual comparisons
against both baselines. The live audit returned `incomplete` for
Luna and `failed` for both Terra and Sol. It evaluates a live study only
when a complete report exists. The partial Luna figures above come from
the individual receipts.

## Archived live comparison on Terra and Sol

We applied the [current scorer](../benchmark/score.ts) at `aa61137`
to [12 earlier observations](decision-verification-archive.csv).
The eight input files matched the published hashes from
[preview.23](paired-reasoning-preview23.md) and
[preview.26](context-preview26.md). We verified the initial and final
response digests against the provider records, distinct root and checker
sessions and the absence of compaction. Every observation had valid
measurement, six accepted queries, zero duplicate queries, full evidence
coverage and a passing initial report and checker handoff.

| Model and investigation | Build in the original pair | ALG .23 | ALG .26 |
|---|---|---|---|
| Terra, positive | Right cause, incorrect counts | Pass | Pass |
| Sol, positive | Reported unavailable | Pass | Pass |
| Terra, near miss | Pass | Pass | Pass |
| Sol, near miss | Pass | Pass | Pass |

The difference appeared in the revised reports after the clock correction.
These cases motivate measuring **what changed after the new observation**
in addition to final accuracy. They reused two factory variants and scored
a different investigation workflow. They give no live evidence for
preview.42 or retention after compaction.

## Initial qualification identity (Luna)

| Item | SHA-256 |
|---|---|
| Preview.42 bundle | `67acb0b9f13d2d1e7626760c0051b58259f0f28a25f52b08e0393a7f75ace612` |
| Verification harness | `bbaea73c13c7ea365c36dc4e1589a2024c1ae62d9bb1a03ffffcf85e1b0ebfeb` |
| Questions and grading keys | `ac81e17b51fce6540aef842e755c44e519b3e72964bc78ac758814a8c85ac857` |
| Qualification report | `73e76b81e41a2267a6bd3beac3fcb5aa2e670def614bf9c2ee26591c7a4b8442` |
| Freeze | `6834aae1f2778b3d4b362171f65b2f9f7960ab097a9b792943570ec7301be524` |
