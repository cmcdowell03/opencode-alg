# Can ALG correct an incorrect measurement and preserve a good answer?

**The safeguard caught both historical errors when given a correct independent
calculation. It approved both when the calculator repeated the owner's
mistake.** These are controlled replays in installed OpenCode. Selecting
the right formula without help and changing the owner's behavior are still
open questions.

**Live status for the new problems** — no model calls were issued. The
scripted tests below demonstrate the behavior of the installed machinery.
A spontaneous correction after compaction remains unmeasured.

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
against both baselines. The three study directories currently return
`not-issued` with nine qualified and zero live assignments each.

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
