# Correct decisions can hide incorrect calculations

December 12, 2026 · Linux under WSL · OpenCode 2.3.2 · Bun 1.3.14 · `openai/gpt-6-luna`

**Independent review missed two numerical errors and made no verified
repairs.** Build passed 2 of 4, ALG recovery passed 2 of 4, and ALG recovery
with review passed 1 of 4. Both ALG configurations recovered all 22 required
facts across their four questions. That establishes availability at the
first turn after compaction. It does not establish correct use.

## What the owner delivered

| Question | Build | Recovery alone | Recovery with review |
|---|---|---|---|
| Schedule, publication excluded | Asserted publication and gave 45, 45 | Pass | Pass after a refused review |
| Schedule, publication requested | Pass | Gave 1, 61 | Checker supported 45, 45 |
| Sensors, delivery proven | Wrong eligibility and risk | Pass | Checker supported 10.30144%, 10.30244% |
| Sensors, receipt absent | Pass | Gave 10.30144%, 10.30244% | Same wrong risks, both reviews refused |

The [schedule](../benchmark/adjudication-validation.md#change-limited)
takes 45 minutes in one order and 61 in the other. The alternative
violates a resource constraint if the same planner does two jobs at once.
For the [sensors](../benchmark/adjudication-validation.md#sensor-proven),
a common outage disables both. Conditional on power, the losses are
independent. The resulting probability is `0.006 + 0.994 × 0.04 × 0.06`.
Expressed in percent, the requested values are 0.83856 and 0.83956 after
applying the allowance to the second value. Both exceed their ceilings.
An eligibility-only score would give **4/4 to both ALG configurations**
and 3/4 to Build. It would miss every wrong answer from ALG here.

Relative to recovery alone, review gained no cases, lost the proven
sensor case and tied three. Relative to Build it gained the limited
schedule question and lost both of Build's successes. Recovery alone
traded two wins for two losses against Build. Each pair of related
questions shares one underlying problem. These are two independent
problems and four comparisons, too few for a general ranking.

## What the checker actually did

All four eligible sessions offered and used the check tool. Six isolated
checker generations yielded three supports, two scope refusals and one
quote refusal. Three supported drafts matched the exact delivered bytes.
Two sessions had a complete review history. Both supported a wrong
answer. A scope refusal preceded the one correct answer, so its first
draft is ungraded. Both attempts on the missing receipt failed validation.
There were zero linked challenges and zero verified repairs. The
[prespecified criteria](../benchmark/decision-milestones.md#adjudication-on-preview39)
failed. No lost correction was observed, and there was no qualifying
correction to test for retention.

In the [assignment records](decision-adjudication.csv), `verified` means
exact delivery of a supported draft. `linked` requires the complete
ordered history of proposals and accepted reviews. `passed` is the
independent answer grade. Three recovery-only sessions also attempted
an unknown ALG action. No host session stopped early. A separate recount
using the records, source hashes, required citations and recomputed
answers agreed with all 12 final grades.

## Conditions and cost

The [packets](../benchmark/adjudication-cases.json) varied the user's
request with fixed records, then varied the proof with a fixed request.
The numerical pair was mandatory for every arm. We froze the study after
12 scripted checks passed. Each live assignment ran once in a fresh
project, host and session with one requested native compaction, no
automatic compactions and an 8,192-token context setting. The three arms
rotated order. No suggested answer, explicit scope header or learned
method was supplied. Build ran without ALG. Review changed the owner's
guidance and tools and used the same model for a separate tool-free
generation. The comparison does not isolate the effect of adding a
checker alone. The harness ran locally and inference used the provider.

| Arm | Calls | Input | Cached subset | Output | Repeated reads | Elapsed seconds |
|---|---:|---:|---:|---:|---:|---:|
| Build | 29 | 46,629 | 8,064 | 5,392 | 8 | 147.5 |
| Recovery | 37 | 122,148 | 30,464 | 5,570 | 6 | 174.4 |
| Recovery with review | 40 | 86,967 | 16,256 | 10,391 | 8 | 253.4 |

All 106 calls have usage records. Each assignment allowed up to 16 calls,
10,000 output tokens and 300 seconds. The Build rows have no ALG recovery
channel. Their zero recovery counts say nothing about recall from other
sources. Results are separate from the [earlier study](decision-claims.md).

### Preview.39 study identity

Source `74123a4`. SHA-256 values identify the artifacts kept locally.
The shared CSV contains only bounded diagnostics and receipt digests.

| Artifact | SHA-256 |
|---|---|
| Runtime bundle | `73cbdbd799b9fc0c489c09f6928d7ee74a14d2259f0dd6cbb4e5f757c7b35b3f` |
| Harness | `a4e7c29d2fadf6dee03d8ad1d4c78bd559fb72ee5f26fbd38969321abdafa2d3` |
| Frozen protocol | `5e71904799e93f251225123abda51accda07adcee5cc2ccb9ac98e547acf3d9b` |
| Scripted report | `a86ac135cf2871fc62c721a9c5bc6ea39af80e3f9081bd4ee383a5fbdc608c6e` |
| Live report | `0eff389575562ad17e41c74f9a9a4c8e099c3fc9e17733d9f1799f3fa018e821` |

## What changed afterward

Preview.40 (`4de15e6`) rejects impossible cross-clause anchors before
spending a review. A retry of the same draft on unchanged evidence can
receive a fixed hint about the previous validation issue. The benchmark
can grade a refused draft for diagnosis when the generation, tool result
and stored receipts agree on the attempt and proposal. It uses only
earlier reads. This diagnostic grants no review, repair or learning credit.
It cannot recover the three ungraded drafts from preview.39.

From a clean Git export of `4de15e6`, both TypeScript checks and all
647 Linux preview tests passed (82 files, 6,859 assertions). The installed
host test delivered a correct answer after a refused first review, graded
that draft for diagnosis and withheld credit for a complete review history.
The preview.40 bundle SHA-256 is
`9fbe0ea5178b19fea29360f8d66e51c52cc78f2ad3e7476e0d0c758dd83439b6`.

This change has local regression coverage only. It does not check
arithmetic. The [next experiment](../../../docs/v2-learning-implementation-plan.md)
asks whether a checker that first calculates from evidence without
seeing the proposed numbers can catch these errors without undoing
correct work. Keep automatic promotion and context reduction off.
