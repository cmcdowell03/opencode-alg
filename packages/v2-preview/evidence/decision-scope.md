# Did independent review improve the decision?

December 12, 2026 · local Linux · OpenCode 2.3.2 · Bun 1.3.14 · `openai/gpt-6-luna`

**The review configuration gained one correct answer, but the checker
never saw that answer.** The [frozen study](../benchmark/decision-milestones.md)
did not meet its criteria. A later development probe showed why delivery
and correctness must be counted separately. The owner delivered exactly
what the checker supported and still made an unsupported claim.

## Preview.34 matched comparison

Two industrial problems each had two versions. Only the scope of the
question changed within a pair. The full version asks about actual
execution. The limited version excludes it. All four also ask about
eligibility and a change of time. Each question went to three fresh
projects with separate hosts and sessions. All arms had the same source
access. Build had no ALG. Both ALG arms enabled recovery. Review also
enabled decision completion, which changes the owner's instructions and
tool choices. No saved procedures, lessons or suggested answers entered
any session.

| [Question](../benchmark/scope-cases.json) | Build | Recovery | Recovery with review | Independent verdict |
|---|---|---|---|---|
| Mill, full | Pass | Pass | Pass | No valid submission |
| Mill, limited | Pass | Pass | Pass | Supported correct draft |
| Dryer, limited | Fail | Fail | Pass | No valid submission |
| Dryer, full | Pass | Pass | Pass | Supported correct draft |

Both misses answered an excluded question about the dryer. All 12
eligibility answers were right. A separate calculation checked the
[derivations](../benchmark/scope-validation.md), read hashes, exact
citations, missing records and requested conclusions. It agreed with
12/12 final grades. In each comparison review had **one gain, zero losses
and three ties**. These are four matched questions from two problems.
They do not establish general superiority.

The host offered review with a required proposal in all four review
sessions. Two unrecognized or missing actions were refused. Their
precise argument defect is unavailable on this version. The owner
answered without a check in both. Neither has a first-draft grade.
The other two drafts passed before and after review. The
[paired scorer](../benchmark/decision-pairs.ts) recorded two missing
proposals, zero verified repairs, zero reversals and zero wrong supports.
With two unresolved reviews and no repair, the study failed its gate.

| [12 assignments](decision-scope.csv) | Passed | Facts restored | Repeated reads | Calls | Input | Cached within input | Output | Total seconds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Build | 3/4 | — | 6 | 28 | 42,487 | 9,088 | 4,713 | 130.5 |
| Recovery | 3/4 | 28/28 | 2 | 40 | 134,315 | 50,688 | 5,925 | 174.5 |
| Recovery with review | 4/4 | 28/28 | 8 | 34 | 71,423 | 9,984 | 6,787 | 173.3 |

Restoration counts required lines present through ALG recovery in the
first decision request. Build could read the underlying files. The two
ALG arms both restored everything measured here. Reducing context would
be premature.

## Preview.35 follow-up

The [two probes](decision-admission.csv) used existing public tasks that
had never been dispatched in the [stopped transfer study](decision-milestones.md).
The owner now receives the exact tool name and both argument names.
Invalid actions get fixed diagnostic categories. Neither task supplied
a draft or asked the owner to invoke review. No retrieval, lessons or
comparator arms were used. These probes cannot measure the change in
accuracy or review rate between versions.

| [Case](../benchmark/transfer-decisions.ts) | Independent check | Exact supported delivery | External grade |
|---|---|---|---|
| Rehearsal allocation | Support | Yes | Pass |
| Orchard relay | Invalid verdict, then support | Yes | Fail |

Both owners submitted a proposal. Only one session had an uninterrupted
review. The first checker output on the relay task failed strict validation.
The old diagnostic cannot distinguish a bad quote from a malformed verdict.
The second checker approved the wrong answer. An independent enumeration
found that the cheapest valid route pair costs 10 against a budget of 9.
The owner correctly denied qualification, then answered `refuted` in the
action field. The request asked only about qualification. That field had
to be `out-of-scope`. For the rehearsal case, separate rounding gives
four plus three blocks against a cap of six. The missing approval clock
cannot change the result, and the signed activation is missing.

The CSV preserves the original grades. Its `verified` column means
byte-matched delivery after support. `linked` covers the whole chain.
For the relay, treat the first `false` in `false|false` as **ungraded**.
Preview.35 substituted zero reads when the invalid verdict could not be
linked to a tool receipt. The second draft and exact delivery are both
independently wrong. The two probes recovered 15/15 facts and used 20
calls, 40,861 input tokens including 3,968 cached, and 4,779 output tokens.

## Preview.36 safeguards

- Keep every generation and its proposal digest. Grade the draft only
  when an acknowledged, accepted call uniquely identifies its evidence
  boundary. Reject colliding call IDs. Count an ungraded proposal
  separately from an absent proposal.
- Preserve delivery records. In combined mode require a complete native
  decision turn before starting a post-answer lesson. Accept direct
  support or a challenge followed by support for a changed draft. Check
  each against its own records and require current final evidence. A
  failed review followed by support cannot seed a lesson. No benchmark
  answers are available to this code.
- The original four-case regression started four lesson generations on
  preview.35. Preview.36 started only the valid correction. An additional
  test confirmed that a correction after fresh evidence also qualifies.
  The installed-host test recovered an advisory idea in another session
  using a scripted provider.

This protects learning from broken review histories. A well-formed
checker response can still be wrong. Preview.36 has no live accuracy
measurement. The [next experiment](../../../docs/v2-learning-implementation-plan.md)
targets that risk before another transfer or efficiency study.

## Reproduction and limits

Use the pinned [runner](../benchmark/decision-milestones.ts) with
`--suite scope` at `de0eb1d` or `--suite admission` at `eefb980`.
Each scripted qualification completed before its live roster. Both
harnesses and packages matched their committed inputs. All 14 live
assignments ran once with one requested native compaction each and zero
automatic compactions. Each had an 8,192-token context and limits of 16
calls, 10,000 output tokens and 300 seconds. All 122 requests had a
matching successful terminal usage record. Model inference was remote.
Only local Linux ran the hosts and tests. The study measures a single
handoff per session. It cannot establish retention through sustained
automatic compaction.

| Suite | Freeze SHA-256 | Live report SHA-256 |
|---|---|---|
| Scope | `32ee2b684d571fae22d39b57a2b5446b4621a79203928a65390074002be71a3c` | `169cb4924e080683593fc665200740b9bcb5b9a76a0d77fe37dac3af08c2f20a` |
| Admission | `605f42b923094da055e9d2cf39e1aef3550cee6798215b294b14bd02b9a02142` | `b8e96fc78e2aab49c3aa77b185fa236091288af01958e074a149c698dc6cc87c` |

The preview.34 bundle SHA-256 was
`8854f81326ba4f4481b14a44376c1d9500e192100cfb9f6a440e52dc590d4402`.
The preview.35 bundle SHA-256 was
`391a5cdea21e8a7a359ecc60818482e9248af12fef87b15d05ab8eb35c1e1412`.
Its clean Linux archive passed both TypeScript checks and 630 preview tests.
The clean preview.36 archive at `c5bef19` passed both TypeScript checks
and 633 tests across 82 files with installed-host coverage. Its bundle
SHA-256 was
`14c3b3aa81a3f0026574e8e9e16ed48444f13bd29fc26361cc2e20a504437d1c`.
The new scorer reproduced the failed scope gate from the frozen report.
The hashes of all 14 raw receipts matched the published rows.
