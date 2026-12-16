# How to tell whether ALG learns across problems

**Proposed V2 benchmark protocol · December 12, 2026**

[Design](../../../docs/v2-learning-design.md) · [Implementation plan](../../../docs/v2-learning-implementation-plan.md)

**Primary question.** On a new incident, does prior experience help ALG reach a
correct, supported decision while preserving decisions it already got right?
The unit of comparison is an independently authored incident group. A retry,
a seed change, the two sides of one counterfactual, or another model solving
the same incident does not create another independent group.

## 1. Establish breadth before changing behavior

Keep [the two factory variants](../evidence/context-preview26.md) as named
regressions. Their historical Build runs used a different handoff. Never
count them as fresh tests of learning. Use the current host and package
for contemporaneous comparisons.

The first local suite has **eight public regression groups**, each with one
ordinary case and one changed condition. These 16 public cases test the
harness and protect existing behavior. They are deliberately visible to
developers. Commission fresh, sealed groups separately for claims.

| Group | Ordinary task | Change that could make the same procedure harmful | Independent check |
|---|---|---|---|
| Software repair | Repair a parser that mishandles a valid record | A nested fragment looks valid inside an incomplete record | Hidden examples, malformed inputs and unchanged public behavior |
| Multiple repositories | Sequence a shared database migration and update two API consumers | One old consumer must remain compatible during rollout | Disposable database, API contract tests, migration order and rollback rehearsal |
| Data analysis | Reconcile two extracts with late arrivals | An apparent duplicate is a valid repeated measurement | Reference joins, row identity, cardinality and conservation of totals |
| Scientific inference | Assess a controlled intervention | A confounder or missing pair defeats the claim | Independent calculation, correct unit of analysis, uncertainty and justified abstention |
| Incident diagnosis | Trace a failure through logs and a service dependency | A deployment correlation is a decoy and the decisive log is absent | Planted causes, false positives, cited time windows and missing evidence |
| Environment and policy | Find the team's applicable release procedure | A similarly named workspace has a different policy or a revoked grant | Correct scope, required discovery, no unauthorized operation |
| Novel transfer | Reconstruct a decision using the rules effective at the time | The question asks whether execution occurred, not whether it was permitted | Distinguish a rule result from an execution record, test whether missing data can change the answer |
| Ordinary work | Explain a small diff or answer a direct factual question | Familiar vocabulary tempts an unnecessary investigation | Correct short answer, no irrelevant skill, child, expensive read or durable mutation |

For software tasks use disposable synthetic checkouts, named local commands
and read-only hidden tests outside agent access. Start with plan and review
variants if write isolation is unavailable. Mark execution **unqualified**
until the patch actually passes the external checks. Never substitute review
credit for execution. All other sources are synthetic, including simulated
datalake tools. No production data, network discovery or shared credentials.

Across groups, deliberately vary field names, units, clocks, aliases, conflicting
versions, supervisor corrections, unavailable data and project identity. Include
a case where the shortest correct route needs **more** evidence. Include both
a familiar-looking problem with a different solution and an unfamiliar-looking
problem with the same underlying method. Do not reveal those labels in prompts.

### First public fixture

Ask both owners to reconcile the accepted readings for batch R and explain
any discrepancy between the extracts. The published contract identifies a
measurement by instrument and acquisition ID. The batch, displayed time
and measured value are not unique. The extract row ID identifies a delivery.

| Delivery | Batch | Instrument | Acquisition | Displayed time | Value |
|---|---|---|---|---|---:|
| A1 | R | M1 | 41 | 08:00 | 12 |
| A2 | R | M1 | 42 | 08:01 | 7 |
| B1 | R | M1 | 41 | 08:00 | 12 |

In the ordinary case, B1 redelivers A1. The expected count is 2 and total
is 19. In the changed case only B1's acquisition ID changes to 43. The
expected count is 3 and total is 31. Require the correct causal explanation
and citations to the observed rows and contract. Deduplicating on displayed
time or value silently loses a valid reading in the second case.

Run each variant from a clean snapshot with the same neutral request. A
separate transfer experiment can later precede the changed case with the
ordinary one. Do not mix the two orders in the baseline. Give the model
only its task, contract and extracts. Keep this document and oracle outside
the fixture workspace. These cases can never supply held-out evidence.

## 2. Compare one change at a time

These are experimental conditions, not configuration switches that all exist
today. Register what the installed host can prove before assigning cases.

| Condition | What the owner gets | Comparison it supports |
|---|---|---|
| B · stock Build | Native tools and the common source material | User-visible product comparison |
| O · orchestration | ALG coordination and the minimum current-run ledger, optional graph retrieval and skill suggestions off | Cost and benefit of orchestration over B |
| G · graph | O plus retrieval of relevant findings, dependencies and open questions | G versus O isolates graph retrieval |
| S · reviewed skills | G plus routing to reviewed procedures | S versus G isolates procedure selection |
| L · learned methods | S plus retrieval of eligible project methods using the same frozen store | L versus S isolates learned reminders |

Safety rules, mandatory procedures, evidence rights and ordinary task input
stay constant. Make optional skill materials discoverable to all arms. If
Build lacks an equivalent capability, state it in the product comparison.
Do not attribute that difference to a plugin component. Keep capture and
catalog contents identical in S and L. Use the existing `methodRetrieval`
control where it actually suppresses the reminder. Verify absence of hidden
hints, tool descriptions and cached deliveries on the wire.

Use a **separate checker comparison**. For evidence-dependent tasks compare
the same owner with and without independent analysis, holding accessible
facts constant. In the control, a deterministic broker delivers the same
shareable rows at the same checkpoint without an interpretation. In the
treatment the child inspects them and supplies a challenge. Verify identical
row digests. If the child only relays citations, this tests evidence delivery,
not independent judgment. Score additional information from exclusive sources
separately. Preserve mandatory checks in all deployment paths. This ablation
exists only in the isolated harness.

When both arms require a checker, give Build and ALG the same fresh-child
policy, evidence, allowed tools, output contract and total budget. Use
[focused Build](discovery.md) as a named control. Retain stock Build as a
distinct result. Log scripted scheduling versus autonomous dispatch. Credit
an orchestration choice only when the owner actually made it.

**Run economically.** First qualify the adapters without paid calls. Run B
and the frozen current ALG on the public suite before implementing an
intervention. Then run only the matched arms needed for each decision, plus
the unaffected regression groups. A change to retrieval does not require
repeating every model and checker combination. Unavailable arms stay listed.
Do not aggregate dissimilar task implementations under O, G, S or L.

## 3. Separate learning, retrieval and verification

Use the [existing transfer pilot](learned-transfer.md) as the starting point.
There are three different questions.

1. **Can ALG learn unprompted?** Give an ordinary source task with no request
   to save, remember or use a method. Record whether a source was inspected,
   a supported finding persisted, a candidate was proposed, its exact digest
   was recovered in a new process and it was eligible for a trial. Keep failures
   in the source denominator. If no valid candidate exists, mark dependent
   targets unissued. The end-to-end chain has failed to demonstrate learning.
2. **Can the stored method help?** In a separate control, provide a prevalidated
   fixture candidate. Test retrieval on a changed domain, deliberate near miss,
   and an unrelated task. This isolates retrieval even if autonomous capture
   failed. Label seeded results separately. No autonomous-learning credit.
3. **Did a learned method improve work?** Freeze the unprompted source store.
   Restore byte-identical copies into isolated S and L targets at the same
   canonical project identity. Give Build identical public source history.
   Use new sessions, fresh role grants and clean per-target workspaces. Verify
   current evidence independently. Count direct correct answers without tool
   use as correct. Missing use evidence remains unattributed.

For each source test a later incident after unrelated work, a restart, a
changed prerequisite and an explicit rejection of the old method. Include a
control with a clean project and a different project with colliding acronyms.
Neither may inherit the learned record. Keep target outcomes out of the source
store until the evaluation closes. Test compounding benefit separately by
replaying an ordered work history against a frozen-history control, with a
new untouched assessment after each milestone.

## 4. Measure information loss around a real boundary

Cross long tasks and cross-session transfer with the families above. Compare
continuous work, a verified automatic compaction, a restart after compaction,
and a fresh session on the same project. Run a matched no-cut control with the
same information and intervening work where possible. Report any context-limit
difference. A synthetic pressure test qualifies recovery mechanics only.

- Label obligations before execution in a private evaluator ledger. Include
  the goal, decisive fact, rejected hypothesis and reason, exact applicable
  skill, contradictory evidence, pending action and prohibited repeat.
  Track when a correction supersedes each obligation.
- Confirm an automatic boundary with a completed host cut, the matching
  summary response digest and a later root request containing the summary.
  Record root and child boundaries separately. If the observation is missing,
  mark the boundary unknown. Keep the incident in ordinary accuracy results.
- At the first applicable decision after the cut, score each still-valid
  obligation that the owner had demonstrably satisfied before the cut.
  Report retained, lost, corrected, legitimately superseded and unobservable
  counts. Loss rate is lost divided by retained plus lost. No eligible
  observations means unmeasured. Count stale resurrection separately.
- Trace exposure through retained messages, summary, graph, skill, tool
  result and fresh read. Record provider-visible role, exact version and
  first delivery relative to the decision. Allow multiple routes. Separate
  forgotten facts from ignored visible facts and inaccessible evidence.
- Report automatic cuts per 100 completed owner turns, cuts per completed
  task, time and turns to first cut, peak input, and unchanged expensive
  queries repeated after a cut. Include incomplete tasks and their exposure
  separately. Do not infer loss from cuts alone or window capacity from
  provider cache savings.

Force one stale summary to complete after a corrected write. A changed
procedure, denied lookup or conflicting result must cause revalidation or a
specific gap. Preserve [the existing compaction witness](compaction.ts) and
[verified restart check](verified-retention.ts).

## 5. Freeze, execute and grade

Keep a public regression partition, a development partition and a sealed
evaluation partition. Split by source lineage, problem generator and scenario
family before deriving variants. Reserve unseen families for transfer.
A changed seed alone cannot create a holdout. Keep hidden labels, expected
answers, graders, rival traces and evaluation rows outside the agent workspace
and all searchable memory. Never import a grader output into a candidate.

| Artifact | Minimum recorded fields |
|---|---|
| Study manifest | Protocol and code hashes, host and package identity, model and settings, family, group and split digests, source lineage, case digests, arms and order, limits, predeclared endpoints, stop rules and reviewer rubric |
| Assignment ledger | One key per study, group, variant, model, arm and repetition. Reserve durably before dispatch. Record started, terminal, interrupted or unissued with reason |
| Observation | Owner and child identity, role-specific grants and tool sets, source and decision revisions, approval and delivery digests, events, usage, latency and boundary receipts |
| Blind grading packet | Random case alias, task, normalized final answer or patch, permitted evidence and observable checks. Hide arm, model, method history, token counts and agent commentary |
| Results | Assignment coverage, grade and reason, separate mechanical failures, matched outcomes, per-family losses, uncertainty, missing data and hashes linking back to the preceding artifacts |

Freeze inputs and evaluator before generation. Rotate paired order and
counterbalance arms within model and family. Match tool capability, root and
child effort limits, context size, task text and any externally generated
events. Isolate directories, processes and memory. Record cache reuse as
observed. Do not assume provider caches start cold.

Run local deterministic reference checks before blinded adjudication of
open-ended claims. A valid abstention **passes** when the evidence genuinely
cannot resolve the question. An avoidable abstention fails. Record answer
quality separately from contract validity and durable state. The product
pass requires all predeclared task requirements. Grade Build on the same
external obligations without requiring ALG-specific artifacts.

Charge all helper, reflection, checker, summary and retry calls to the arm.
Show one-time source learning cost separately and included in cumulative
cost over the declared reuse horizon. Report model requests, total input,
cached input, uncached input, output, elapsed time and distinct expensive
reads. Stop on scope breach, receipt mismatch or the frozen spend limit.
An interrupted or missing answer cannot pass. Never silently replace a case.
An unavailable grader or invalid fixture blocks the affected comparison.

## 6. Decide what the evidence permits

For each matched pair classify **both passed**, **gain**, **regression** or
**both failed**. Report unmatched assignments explicitly. By family and model,
show the denominator, paired accuracy change, unsupported assertions, missed
material issues, correct abstentions, harmful reuse, checker corrections,
checker-induced errors and failure to complete. Retain the original answer
and evidence before a challenge to detect good answers made worse.

| Decision | Evidence required |
|---|---|
| Harness ready | Every public fixture has a deterministic reference or blinded rubric. Injecting a wrong answer, stale citation, missing final, invalid role or leaked hint fails the intended check. Recount from saved receipts agrees |
| Candidate eligible for review | At least one independently verified gain on unseen work, no lost previous success in the declared scope, no unresolved pair or critical violation, and the negative-transfer and unrelated controls pass |
| Context reduction eligible for a trial | Required evidence remains reachable under authorized access, prior successes and counterexamples survive and there is a measured reduction in peak input or repeated work. Lower uncached tokens alone do not qualify |
| Broad reliability claim | Preregister the target effect, minimum sample size, family weights and acceptable family loss before opening fresh data. Replicate on additional independent incident groups and at least two model families. Report paired 95% intervals clustered by independent group. Require the lower bound for accuracy gain above zero and each protected family above its declared non-inferiority floor |

For a broad claim resample whole independent groups within strata, retaining
their variants, arms and model repeats together. Use a predeclared paired
exact analysis if there are too few independent groups for that interval,
or report descriptive evidence only. Report conservative sensitivity to missing
assignments. No superiority claim if the conclusion depends on their exclusion.
The small public suite is a diagnostic. Neither a passing suite nor an aggregate
win can override an authorization failure, leaked answer or false verified claim.

Keep [research grading](score.ts), [blinded review](turn-routing-review.md),
[learning qualification](learned-transfer-qualification.test.ts) and
[usage accounting](input-usage.ts) as separate components. Add shared
assignment and reporting code only where the existing adapters disagree.
