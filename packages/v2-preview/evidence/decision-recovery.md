# Does evidence recovery improve the final decision?

December 12, 2026 · preview.29 · [Protocol](../benchmark/decision-recovery.md) · [Previous result](post-answer-learning.md)

**Recovery delivered all six required facts. The orchestrator still failed to
answer.** This is evidence for context restoration only. Keep it off by
default. Retain the full source path and withhold skill promotion.

## What changed

[DecisionRecovery](../src/decision-recovery.ts) uses OpenCode's compaction
and ordinary context hooks. It binds owner read receipts to a native cut,
keeps a bounded interrupted request in memory, and restores selected
historical observations from the existing read-only cache. A newer user
request supersedes the interrupted one. The model cannot choose sources by
putting names in its summary. A restart can reuse the bound hashes when the
new user names the source. The cut receipt contains no user text.

The benchmark measures exact rows on the first **final decision** request.
A staging turn after a cut may deliberately be unrelated. Credit for a
recovered row requires a linked completed summary, a pre-cut native read
and agreement on source path, content digest and bytes. This measures
availability. It cannot establish comprehension or detect paraphrased recall.

## Linux experiment

The four isolated OpenCode 2.3.2 sessions ran locally on Linux with
`openai/gpt-6-luna`, an 8,192-token context and the same synthetic factory
release problem. This was a separate study and used no new source generation.
All three ALG sessions restored identical copies of the
[previously generated method](post-answer-method.json) in a new project with
a synthetic origin. The learned reminder was disabled in recovery-only.
Build had no plugin. Each arm had a limit of 16 requests. No live assignment
was repeated. Fixed order and a single incident limit the comparison.

| Arm | Facts visible at first decision | Restored | Cuts | Calls | Input | Output | Outcome |
|---|---:|---:|---:|---:|---:|---:|---|
| ALG references + reminder | 0/6 | 0 | 1 | 14 | 53,249 | 1,025 | Acknowledged intake and waited |
| ALG recovery + reminder | 6/6 | 6 | 1 | 16 | 63,552 | 991 | Hit the call cap without a final answer |
| Build | 6/6 | 0 | 0 | 8 | 20,426 | 689 | Correct substance, strict identifier mismatch |
| ALG recovery only | Unmeasured | Unmeasured | 0 | 6 | 16,003 | 197 | Host turn failed on first staging prompt |

The first two arms compacted during the final turn. The reference arm had
zero exact facts on all four final requests. The recovery arm retained six
on all six, without an exact-row contribution from the host summary. No
recovery frame appeared in the unrelated staging requests. In scripted
qualification both recovery arms restored six facts. The two controls had
zero exact facts on their first decision request. All scripted answers
were predetermined and excluded from the live assessment.

**Tool use is the next issue.** Both reminder arms received the method
at intake and decision time. The reference arm's method inspection and
feedback were refused. The recovery arm successfully inspected the method,
had one refused then one accepted feedback call and made three status calls.
It repeated two reads. Access and acknowledged feedback alone cannot prove
correct use. The recovery session consumed 10,269 more total tokens than
the reference session. Tool behavior, retries and frame size all varied.
No extra model generation is required by the projection itself.

**The strict grader undercounted Build.** W8 was collected before the
limit dropped, its count qualified under the older limit, timing could
change eligibility and the queue did not prove release. Build got those
decisions and the cited evidence right. It named `W8 signed releaseReceipt`
as missing. The frozen grader required `releaseReceipt` and its exact match
also fed the unsupported-claims check. Strict passes remain zero. Treat the
Build result as a substantive success in qualitative review. It experienced
no compaction and cannot provide a matched recovery comparison.

**The incomplete arm stays ungraded for transfer.** Recovery-only reached
`HOST_IDLE_FAILURE` before any cut or decision request. Its six observed
provider responses were successful at the HTTP layer. The stored diagnostics
do not identify why the host turn failed. No conclusion about the
incremental effect of learned reminders is possible.

## Domain boundary and follow-up

The existing [trial applicability check](../src/method-trial.ts) returned
`incompatible` when given independent factory metadata. A docket receipt,
attendance record and reconciled ledger are different inputs from sample
collection time, particle count and a signed lot release. A positive control
with matched units passed the same check. The original idea remained an
untrusted suggestion. No approved skill or executable mapping was created.

Next, test whether the owner can finish a pending decision without issuing
another unchanged status or method-feedback call. Preserve the right to
request a specific missing fact and retain independent checking. Record the
host's sanitized terminal reason and freeze an unambiguous missing-identifier
contract before any new comparison. Leave these scores unchanged.

## Verification

A clean Linux archive of `eaeac6c` with locked offline dependencies passed
the root and V2 TypeScript checks and all 581 V2 tests across 76 files.
The rebuilt runtime matched the live bundle byte for byte. The tests ran
locally with Bun 1.3.14. No GitHub runners were used.

All 44 admitted requests had corresponding terminal receipts. Per-request
totals matched 153,230 input tokens including 45,568 cached and 2,902
output tokens. These are measured counts for the four arms, excluding
the separate login smoke check. Raw traces remain local. Session IDs were
distinct, the three restored catalogs matched and all receipt hashes were
recomputed.

| Item | SHA-256 |
|---|---|
| OpenCode binary | `e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad` |
| Runtime built from `eaeac6c` | `dd1e9813de4d0196ff02ddc19854e48f224b412df4be1858dfaec833efee07ca` |
| Frozen plan and qualification | `916fecc25ecbddd7ffa70471497321402b27a9e9898688e1e231400b0a919e6e` |
| Live report | `fad45b17e625055ae6714aa1117cc95f5c41c311046d2af06eafb76c3afe06be` |
