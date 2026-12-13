# Which conclusions did the user ask for?

December 12, 2026 · local Linux · OpenCode 2.3.2 · Bun 1.3.14 · `openai/gpt-6-luna`

**Build passed two of three assignments on preview.38. ALG restored every required fact in both configurations and delivered no strictly correct answers. One of the three review sessions stopped without an answer.**

## What changed

A checker previously approved an answer to an [unasked question](decision-scope.md).
Preview.37 required it to match each proposed field to the request, separately
from citing evidence. In preview.38 the checker refers to numbered clauses
instead of copying the request back. The plugin checks the references and
field count. An optional [user-supplied contract](../README.md#tell-the-checker-which-conclusions-belong-in-an-answer)
can bind named fields to specific clauses or an exact exclusion value.
Without that contract the model still decides what the user meant. An
evidence quote cannot by itself establish relevance.

These [development cases](../benchmark/claim-cases.json) used ordinary
requests without that header. The task supplied no suggested draft, saved
procedure, tool instruction or grading key. Each assignment got a new
project, host and session, identical source access and one requested
native compaction after intake. Build had no plugin. Both ALG configurations
used graph recovery. The review configuration also changed the owner's
guidance and offered a separate, tool-free generation on the same model.
A difference between configurations alone cannot identify a checker repair.

## Stopped comparison on preview.37

[Three issued assignments](decision-claims-stopped.csv) out of 12, each
issued once. On the full dispatch question, Build passed. Recovery restored
all seven facts but missed the effect of changing the signature time and
omitted a required citation. Recovery with review also restored all seven.
The first verdict failed scope validation. The diagnostic does not tell
us which part was wrong. The draft has no independently bound grade.
The second check exhausted the 768-token allowance, including 635 reasoning
tokens. The runner stopped without a final answer or a live report.

Count that as a failed review path. Leave the decision ungraded. The 25
metered calls include the incomplete one. They consumed 56,104 input
tokens (11,520 cached) and 5,494 output tokens. The full dispatch block
was never repeated.

## Separate comparison on preview.38

Only the nine previously unissued assignments were eligible. The [protocol](../benchmark/decision-milestones.md#remaining-assignments-on-preview38)
pins the original freeze and issued roster. Preview.38 raised the checker
limit to 1,536 tokens within the same session budget. The shorter dispatch
question omits departure while retaining the void manifest. In the archive
pair a single record changes public opening from unverified to confirmed.
Eligibility remains unchanged. The [independent calculations](../benchmark/claim-validation.md)
explain both controls. The final answer cannot establish whether the owner
counted the reel released exactly at the boundary.

[All nine assignments](decision-claims.csv) ran once. The last stopped
before delivery. A second calculation checked the source hashes, operative
lines, citations, arithmetic and answers. It agreed on all eight available
grades. The ninth stays ungraded.

| Question | Build | Recovery only | Recovery with review |
|---|---|---|---|
| Dispatch, limited | Answered excluded question | Answered excluded question | Lost correct revision |
| Archive, absent record | Pass | Extra qualifier | Approved extra qualifier |
| Archive, proven opening | Pass | Wrong effect of changing intake time | Stopped before delivery |

Both ALG arms restored **19/19 required facts** at the first decision
request. All three review sessions offered the tool, required the proposal
and reached an isolated generation. Two histories linked the proposals to
their verdicts. Only one supported answer reached the user byte for byte,
and it failed the strict grade. There were **zero verified repairs**.

- **Dispatch.** Build, recovery alone and the first review draft all said
  the void manifest refuted departure. The user never asked about departure.
  Recovery alone also attempted an unknown tool action. The first review
  challenged the draft as a contradiction. The owner then produced a correct
  revision. A second contradiction challenge followed. In the delivered
  answer the owner correctly excluded departure but changed eligibility and
  the time comparison to `undetermined`. First-to-final scoring alone shows
  two failures and misses the correct intermediate answer.
- **Archive, absent.** All three answers reached the right substantive
  conclusions. The request specified an exact field name without qualifiers.
  Build returned `opening-record`. Recovery returned `signed opening-record`
  and review supported `Z7 opening-record`. The latter had the right five
  field dispositions and still violated the contract. Count one false
  approval for identifier format. The owner correctly described public
  opening as unverified.
- **Archive, proven.** Build passed. Recovery incorrectly said the time
  change would flip eligibility. The first review failed scope validation.
  The benchmark observer refused the second generation before provider
  admission with `NATIVE_DECISION_CHECK_BLOCKED`. There was no answer,
  grade or final live report. The historical code combined multiple causes,
  so the failed condition is unknown. This is a system failure. There is no
  evidence the provider rejected that second generation.

Against Build there were **zero wins, one loss, one tie and one missing
pair**. Against recovery alone there were **zero wins, zero losses, two
ties and one missing pair**. The ties were shared failures. Both comparisons
miss their acceptance criteria. The archive proof contrast is incomplete
for review. The two dispatch versions ran on different releases.

| Three assigned sessions per arm | Correct / graded | Calls | Input (cached subset) | Output | Repeated reads | Elapsed sum |
|---|---:|---:|---:|---:|---:|---:|
| Build | 2/3 | 21 | 31,728 (6,016) | 3,698 | 6 | 105.8 s |
| Recovery | 0/3 | 31 | 99,207 (35,072) | 3,741 | 2 | 124.6 s |
| Recovery with review | 0/2, one stopped | 30 | 62,389 (7,936) | 7,355 | 6 | 193.8 s |

Usage includes the stopped session. All 82 admitted calls have matching
terminal usage records. The observer kept the stopped session marked
incomplete. The four admitted checks consumed 616, 436, 799 and 402
output tokens. One exceeded the old allowance. The live data cannot
isolate the effect of the allowance from the shorter references or tasks.

## Follow-up on preview.39

The two new regression tests failed on `960094a` and passed on `d11ab13`.
Previously both the tool result and the owner's next instructions treated
exhausted review as an unresolved limitation. Both now ask the owner to
reassess the objection against the evidence and retain supported conclusions.
The checker is asked to verify literal constraints on individual values. There
is no additional review, verification credit or automatic lesson after an
unresolved objection. This is an instruction change. No new live result
establishes effectiveness.

A separate diagnostic now counts a wrong first proposal, correct revision
and wrong final answer as a lost correction. Replaying the saved grades
counted one such loss. The original failed decision and paired scores
stand. The benchmark now distinguishes the first failed admission condition
using fixed codes without capturing request contents. A local test exercises
all eleven conditions, plus an unrelated generation, with the same refusals
and no extra admissions. It cannot reconstruct a missing historical cause.

Keep automatic promotion and context reduction off. Before another transfer
trial, test whether review can preserve correct work through disagreement,
repair real mistakes and reject answers that violate explicit constraints.
Use new independent tasks with unchanged grading, retain every failed
assignment and require zero lost comparator successes.

## Reproduction and limits

Use the [runner](../benchmark/decision-milestones.ts) at the respective
commits with `--suite claims` and `--suite remaining --prior-study <claims>`.
The second suite requires the stopped study's local evidence. Do not join
the two runtime versions into a single paired score. The scripted rehearsals
passed 12/12 and 9/9 before live issuance. In each rehearsal both ALG arms
restored every required fact and every review delivered its exact supported
draft. Scripted checks establish that the path works with known responses.

The context limit was 8,192 tokens. Each assignment allowed up to 16 calls,
10,000 output tokens including reasoning, and 300 seconds. Each request
allowed at most 2,048 output tokens and 60 seconds. Only inference was
remote. These small public examples do not test repeated automatic
compaction, cross-session learning, or generalization to new problem families.

| Pin | Preview.37 | Preview.38 |
|---|---|---|
| Code | `6305279` | `960094a` |
| Linux preview tests | 636 passed | 638 passed |
| Bundle SHA-256 | `567a6881661e13782db9c5b9e2c166881f65e68e6a559cc8e3f71b6fc0a4a4ba` | `3bac7d326d807d039372a314424fda3a1e479fece18d6653065a9ba3538da01e` |
| Qualification SHA-256 | `f0a742b52cfc0418d058d9b7588b35454947d73c08865cd320fefec01dccd1c3` | `fa80c0c0ce8c54ee6b9433f63b355ecf016e2b016e23451c0f928e1d32033b59` |
| Freeze SHA-256 | `98df534d91a222fc44a5fa3ac13f55ae760c3bbbb1ed570aa8f59934367e6ce3` | `f86bdc085c1b17d9d78cc8081e4f1071c19eccdd76a585d1b428ca72b8fbf400` |
| Live report SHA-256 | Stopped | Stopped |

Both clean Linux archives passed the root and preview TypeScript checks.
The package, lock and harness matched their frozen identities. The CSVs
contain receipt digests and measurements. Raw model traffic and access
credentials are excluded.

The clean preview.39 archive at `d11ab13` passed both TypeScript checks
and 640 Linux tests across 82 files, including installed-host coverage.
Its bundle SHA-256 was
`73cbdbd799b9fc0c489c09f6928d7ee74a14d2259f0dd6cbb4e5f757c7b35b3f`.
After the observer diagnostic change the Linux suite again passed
640 tests with 6,610 assertions. The preview typecheck passed.
