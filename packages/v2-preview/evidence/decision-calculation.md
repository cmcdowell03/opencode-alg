# Does calculating first improve the delivered answer?

December 12, 2026 · WSL Linux · OpenCode 2.3.2 · Bun 1.3.14 · `openai/gpt-6-luna`

**We observed a correct challenge and one verified delivery in separate
problems. Neither demonstrated a verified repair.** Evidence recovery
alone beat Build on the coating calculation. The library calculation was
a tie. Keep independent calculation off by default. A checked delivery
after a refused attempt does not qualify a new lesson.

## Identical draft controls

The [previous study](decision-adjudication.md) exposed a wrong schedule
that a reviewer supported. The question required the duration of two
possible task orders. The correct pair was 45 and 61 minutes. We replayed
the *shape* of this mistake with an installed host and scripted responses
in six new sessions. No previous model session was reissued.

| Draft and independent check | What ALG recorded |
|---|---|
| Correct, permissive review only | Exact supported delivery |
| Correct, separate correct calculation | Exact supported delivery |
| Wrong second value of 45, permissive review only | Incorrect support |
| Same wrong value, separate correct calculation | Support blocked, owner still delivered the wrong value |
| Wrong, then challenged, corrected and rechecked | Supported correction |
| Wrong, calculation made the same scheduling error | Incorrect support, rejected by the external grade |

The [installed test](../benchmark/decision-calculation.test.ts) distinguishes
blocking a false approval from fixing an answer. Both safeguards matter.
A model that chooses the wrong relationship between tasks can produce a
perfectly valid arithmetic program for the wrong schedule.

## Live comparison

### Coating pool, original observer

[All three issued assignments](decision-calculation-stopped.csv) reached a
native compaction. The original study stopped in its third session. There
is no complete comparison report.

| Arm | Delivered result | Calls | Input | Cached subset | Output |
|---|---|---:|---:|---:|---:|
| Build | Failed the measurements with 753.2 kg and 94.15% | 7 | 10,741 | 2,304 | 1,074 |
| Recovery | Passed with 752.8 kg and 94.1% | 12 | 43,448 | 16,128 | 1,237 |
| Recovery with review | No final answer | 8 | 14,814 | 0 | 2,950 |

Both ALG arms restored all six facts. The first review draft passed
the decision, evidence and event checks. Its measurements conflicted
with the separate calculation. The reviewer challenged it. The owner
submitted a second proposal, but the observer refused admission for
its calculation with `NATIVE_CALCULATION_OVERLAP`. All eight admitted
requests eventually recorded successful terminal usage. The tool
failure left the revision ungraded. No verified repair and no measured
benefit from the checker. The delivered recovery success is a win over
Build on this problem only.

The [regression test](../benchmark/native.test.ts) reproduced a timing
gap. A stream can expose complete tool arguments before the observer
finishes recording the owner's usage. The original receipts establish
the overlap refusal but do not provide timestamps for individual
stream frames. The repaired observer holds the bounded primary response
until validation and receipt completion. A failing receipt releases no
tool arguments. This applies to all comparator arms in the measurement
profile. It can affect timing, so the two studies stay separate.

### Library matching funds, repaired observer

The [three previously unissued assignments](decision-calculation.csv)
ran once each after fresh scripted qualification. All three passed with
147 gross credits, 129 net credits and an unverified posting. The missing
record was identified correctly. Each session had one requested native
compaction and zero automatic compactions. Both ALG arms recovered six of
six required facts. The reviewed answer took 102.5 seconds, compared with
31.9 seconds for recovery and 31.0 seconds for Build.

| Arm | Exact delivery supported by checker | Calls | Input | Cached subset | Output |
|---|---|---:|---:|---:|---:|
| Recovery | No checker | 8 | 24,563 | 3,328 | 962 |
| Recovery with review | Yes, second attempt | 12 | 24,293 | 3,328 | 3,952 |
| Build | No checker | 7 | 10,700 | 2,304 | 1,129 |

The first calculation failed validation before the checker saw the draft.
`DECISION_CALCULATION_INVALID` does not establish which constraint failed.
The second calculation matched. The reviewer supported the exact answer
delivered to the user. There was only one graded proposal in this arm,
so the review history is incomplete and no correction can be inferred.
The archived CSV lists proposal grades in generation order. Its sole
`true` belongs to the second attempt. A separate recount agreed with the
five available final grades across the two studies. The stopped assignment
remains ungraded.

### Preview.42 follow-up

The solver now reports a fixed reason for invalid output, JSON, program
shape, dependencies, source selection, quotes, literals or arithmetic.
The next attempt on the same evidence receives a fixed instruction for
that reason. The failed program stays out of the retry. Proposal grades
in calculation studies are now aligned by attempt and proposal digest.
A missing review leaves an empty slot. We preserved the original .41
receipts. We checked their SHA-256 digests against both CSVs and applied
the new slot mapping offline. It returned `[false, null]` for coating
and `[null, true]` for the library. Here `null` means no graded proposal.
Neither chain was complete. The old receipts carry no detailed calculation
reason. The retry hint has no live result yet. A clean Linux export at
`adc3973` passed both TypeScript checks and 666 preview tests across
84 files with 7,302 assertions.

## How to interpret the evidence

- Every [new problem](../benchmark/calculation-cases.ts) uses two sources and
  six required lines. Each prompt specifies the requested quantities,
  their order and units. No draft, skill, scope header or suggested solution
  is given. The live host receives the packet alone. The external grader
  requires the decision, counterfactual, actual event status, missing
  identifiers, exact measurements and citations to observed source bytes.
- For the coating pool, 320 kg and 480 kg remain after the signed replacement.
  The expected rejected mass is 11.2 + 36 = 47.2 kg. That leaves 752.8 kg,
  or 94.1%, below the later 94.3% threshold and above the earlier 93.8%.
  The carrier receipt proves dispatch independently.
- For the library drive, the two eligible pools contribute 840/8 and
  560 × 3/40 credits. Deducting one fee of 18 gives 129 from 147. Either
  filing-time threshold passes. A queue entry cannot prove posting. The
  missing record is `matchPostingReceipt`.
- Each assignment has a separate project, session and host. The two ALG
  configurations recover evidence after the requested native compaction.
  Only the review configuration adds both a calculation and a reviewer.
  The live comparison cannot isolate their individual effects. The requested
  compaction tests handoff. Time to automatic compaction remains unknown.
  These two problems do not establish general superiority, long-session
  retention or transfer of a learned method.

## Reproducibility

Preview.41 at `331723e` and observer repair `12d9917`. The runtime bundle
and package manifest were byte-identical. The [protocol](../benchmark/decision-milestones.md#independent-calculations-on-preview41)
caps each session at 16 calls, 10,000 output tokens and 300 seconds.
Both TypeScript checks and all 662 preview tests passed on a clean Linux
export at `331723e`. After the observer repair both TypeScript checks and
663 tests passed. We qualified all six assignments with scripts before
live use and requalified the remaining three after the observer repair.
An expired login stopped preflight before any issuance. One separate
archived OpenCode availability request refreshed it. That request has
no study grade and is excluded from study usage. Inference used the
provider. No GitHub runners were involved.

| Artifact | SHA-256 |
|---|---|
| Runtime bundle | `2b28b4b7a5b17a7a28a468b4bd20eb377497fcd020dccfdfdc6ce7214462e9b4` |
| Benchmark harness | `53b45bf6b6ef94e68f4308e7bb1c9103ebf955af578e15786e3aaf72e11a64a4` |
| Original freeze | `787e52e6ab8cfdd260a0021979c1e0e7a05f00c197642944c50a6cd547a1d263` |
| Original scripted report | `13b924f7cda584ae45702156998691b75f2f8c1eb138533c5c938af54f636917` |
| Repaired benchmark harness | `d2f9e76349ca07318b5ea038954fbf8e62af4286bd398f50870bcb6945be3aa6` |
| Library freeze | `c8166923a8a70455fcc0dab8f1a2938f88c95d78e29214eb25bdc6ed0de9b628` |
| Library scripted report | `c44875adab3564117ebe40fd97a4c8769b8c28b6cbe1e816fd0bd13110a48988` |
| Library live report | `e8d013906d8e8383b210ac882d4394bf6d4a45df7b5aa2c3ff02b5ea3023af99` |
