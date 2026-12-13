# Can ALG turn recovered evidence into a checked decision?

December 12, 2026 · [Protocol](../benchmark/decision-completion.md) · [17 live assignments](decision-completion.csv) · [Previous comparison](decision-recovery.md)

**Keep decision completion opt-in.** ALG recovered the evidence when it
reached a decision after compaction. Only one checked answer in each live
pilot reached an independent verdict and matched the delivered text.
Both were correct. Build solved both of those cases too. These runs give
no evidence of a strict win over Build or of a benefit from the saved idea.

## What the measurement covers

OpenCode 2.3.2 ran locally on Linux with Bun 1.3.14. Live calls used
`openai/gpt-6-luna`. Each assignment started a fresh session in an isolated
host, with an 8,192-token context and limits of 16 provider requests,
10,000 output tokens and 300 seconds. Summaries and reviews count. Each
pilot used a separate roster frozen after scripted qualification.
No live assignment was retried. All 183 admitted requests had terminal
usage matching their session receipts. The CSV includes per-session hashes,
counts and failure categories. Raw histories stay local.

Build ran without ALG. Recovery used the orchestrator with graph recovery
and method reminders. Checked added an isolated, tool-free generation
on the same model. Cold disabled reminders while keeping review enabled.
All ALG sessions restored an identical catalog within each pilot, seeded
with an [earlier civic method](post-answer-method.json) and a synthetic
origin. No recipe ran. The reviewer saw the question, sources and proposal.
It could share the owner's reasoning errors. Verification required a
matching generation, acknowledged support and an idle receipt for the
exact final bytes. The offline grader separately scored correctness.

## Pilot 1 · preview.30 · `7a00256`

| Arm | Completed | Strict pass | Verified | Calls | Input | Output | Status calls | Repeat reads |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Checked | 1/3 | 1/3 | 1 | 46 | 200,276 | 5,805 | 10 | 4 |
| Recovery | 2/3 | 1/3 | — | 41 | 174,937 | 5,752 | 11 | 2 |
| Build | 3/3 | 2/3 | — | 21 | 58,726 | 2,137 | 0 | 0 |
| Cold | 0/1 | 0/1 | 0 | 16 | 64,850 | 1,992 | 2 | 2 |

- All three main arms passed manufacturing release. Cold hit the call cap.
- Only Build passed the lift exception. Recovery failed citations and
  missing evidence. Checked hit the cap. This was a lost Build success.
- On transmission, Build failed action and missing evidence. Neither ALG
  arm reached an ordinary decision request before the cap.
- All five ALG sessions reaching an ordinary decision request after a cut
  recovered 7/7 operative facts each. The other two have no visibility
  measurement. Build had no cut. Four capped sessions count as failures.
- The grader flagged unsupported claims on 0/1 completed checked answers,
  1/2 recovery answers and 1/3 Build answers. The small denominators matter.

Unrelated staging turns consumed work. Preview.31 narrows available tools
during explicit inspection and no-tool requests and carries that restriction
over native compaction. Its comparison used fresh cases, so changes between
pilots cannot be attributed to this intervention alone.

## Pilot 2 · preview.31 · `0d5e9d1`

| Arm | Completed | Strict pass | Verified | Calls | Input | Output | Status calls | Repeat reads |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Checked | 3/3 | 1/3 | 1 | 29 | 96,251 | 4,851 | 0 | 0 |
| Build | 3/3 | 1/3 | — | 21 | 57,753 | 1,692 | 0 | 0 |
| Cold | 1/1 | 1/1 | 0 | 9 | 31,283 | 1,544 | 0 | 0 |

All seven sessions saw 7/7 facts at the first decision request. None
compacted. The checked arm received a reminder on each decision. There
were zero paired gains and zero lost successes against Build. Both failed
the unsupported-claims check on two completed answers. The check includes
citation and gap validity. It does not establish fabrication.

| Case | What the grader found |
|---|---|
| Wafer metrology | All arms passed. Only checked delivered an exact supported answer. Cold passed without a verdict. |
| Replication | Checked answered `undetermined` for a timestamp question that was out of scope. Build failed citations. |
| Rebate | The net amount was 76 credits, below both thresholds. Checked correctly found the time immaterial but listed it as required missing evidence. Build also missed eligibility and the time effect. |

**Review admission was the main mechanical failure.** Checked and cold
made eight review attempts. Seven returned the same combined refusal
before a generation. Only one generated a verdict. No wrong answer had
a supported delivery, but neither wrong checked answer was reviewed.
There is no live evidence that a challenge improved a decision.

## Follow-up · preview.32 · `b9c1cba`

The prior implementation hashed a changing assistant row during the tool
call. A controlled change to timing alone reproduced a refusal on
preview.31. The recorded live diagnostic cannot establish which refusals
had this cause. The new path excludes only its own running row after
matching the native message, call, owner and proposal. Every freshness
check repeats the match. The source ledger and earlier history remain
subject to validation. A changed proposal, second tool, different call,
changed source history or newer user request stops review. Distinct
diagnostics separate an unavailable context from incomplete evidence,
request scope, invalid proposals and call mismatches.

A second regression showed that a new receipt for identical source bytes
hid repeated work. Guidance now compares authorized tool, path and digest.
This leaves source freshness and trust decisions unchanged. Both regression
tests failed against preview.31 and passed against preview.32.

The installed-host scripted comparison passed 7/7 on preview.32. All four
ALG sessions recovered 7/7 facts after compaction and matched their exact
reviewed deliveries. A separate installed-host test took a checked answer
through post-answer learning, then restored only the method catalog in two
new sessions. Only the enabled session received the idea. Neither received
the old answer. Scripted responses test delivery and isolation only.
Preview.32 has no live accuracy measurement.

## Decision for the next experiment

First measure whether eligible proposals reliably reach review on new
cases with real compaction. Include a plausible wrong proposal, a
contradiction, an immaterial missing field and a changed source. Count
admission failures, support for incorrect answers, corrected challenges,
changed deliveries and call caps separately. Require evidence that a
review repaired a decision without losing a correct one. Then compare
fresh sessions with the same lesson enabled and disabled, plus Build.
Keep automatic promotion and context reduction off until there is a
reproducible benefit. The two pilots cannot establish a 95% completion
rate or an 80% reduction in redundant work across tasks.

## Reproduction identifiers

Both TypeScript checks passed on clean Linux archives with locked offline
dependencies. The preview.32 archive reproduced the qualified JS bundle
byte for byte. All test execution was local.

| Preview | Linux V2 tests | Scripted qualification | Runtime SHA-256 |
|---|---:|---:|---|
| .30 | 601 passed | 10/10 | `7ace2f7ccddf668c44566fe662fba4be9f548c9b2b8047eae704de626d015280` |
| .31 | 605 passed | 7/7 | `dfa11a373bd4867dad3d0ccf28d7c03e456979ff3454c693334436bb806a9587` |
| .32 | 607 passed | 7/7 | `b1f2acdb1a4dc65f0e7ce8671c7211bbff108b90c271b9275cf9ae39b865f29c` |

An initial .31 scripted check supplied fewer than eight non-space
characters in a quotation. The qualifier was corrected before freezing
the live roster. No live results were discarded.

| Preview | Freeze SHA-256 | Live report SHA-256 |
|---|---|---|
| .30 | `fcef196f7a43507fcebc73341e79333979c52b1f7d1d7ac14ec2210945ec60fc` | `dd5595a615543a70a81f71c13615165db868e8e77157de66e5ec6016fb32997b` |
| .31 | `7829950b996ce64f249f06c30757057f7bd4c805805330581196105cd8effcfa` | `8f899d408733de00390fe5478d1a8a9dedfea9aac10a6c86547d0df1da0db3e2` |
| .32 | `76e25fe42fbbab2814f0a9776e46a3937e6a9173fd30f86260843d6cae6ce963` | Scripted only |
