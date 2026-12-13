# ALG V2 phased implementation plan

**First experimental cycle · December 12, 2026**

[Design spec](v2-learning-design.md) · [Benchmark protocol](../packages/v2-preview/benchmark/generalization-protocol.md) · [Current preview](../packages/v2-preview/README.md)

The starting point is preview.26 on OpenCode 2.3.2, implementation
`ab53c6e` and [measured evidence](../packages/v2-preview/evidence/context-preview26.md)
at `7c192da`. The combined dependency and implementation baseline is
`v2-preview.26` at `7160536`. The [first public comparison](../packages/v2-preview/evidence/generalization-preview26.md)
records the frozen assignments, failures and decisions. Two comparisons remain
unmatched. Keep execution, live retention and independent transfer unqualified.

The [preview.27 trial report](../packages/v2-preview/evidence/learning-trials.md)
records the decisions and reproducible checks for the first pass through
this plan. Shadow retrieval, the opt-in checker composition, passive
experience capture and seeded advisory trials are available for review.
An uncoached correct answer yielded a lead and no supported method. Leave
the dependent live comparisons unissued. Phase 6 did not meet its entry
condition. The Phase 7 retry trade lost a prior success, so retain the
existing topology. The steps below remain the criteria for later trials.

**Update after preview.33.** The [Linux decision studies](../packages/v2-preview/evidence/decision-milestones.md)
qualified a real procedure and demonstrated delivery in fresh sessions.
The four industrial comparisons produced no improvement from retrieval and
lost one Build success. Both ALG arms recovered all required evidence.
One wrong draft improved after review and one correct draft deteriorated.
Phase 5 remains open. Leave the context and topology defaults unchanged.

**Update after preview.35.** The [paired scope study](../packages/v2-preview/evidence/decision-scope.md)
yielded one gain over each comparator and three ties. The gain occurred
without a checker verdict. A separate probe found a supported but incorrect
answer. Preview.36 excludes incomplete review histories from new lessons
and separates an ungraded proposal from a missed review. A complete review
history can still contain a mistaken judgment.

**Update after preview.39.** The [claims study](../packages/v2-preview/evidence/decision-claims.md)
stopped on the third assignment of preview.37. On the nine remaining
assignments with preview.38, Build passed two of three questions. Both ALG
arms restored all 19 required facts. Recovery alone passed zero of three.
Review failed two and stopped before answering the third. The owner lost a
correct revision after a second objection. Another answer had the right
conclusions but the checker approved an invalid field identifier.
Preview.39 changes the final guidance and reports lost corrections.
The local regression tests passed.

**Update after preview.40.** In the [fresh preview.39 comparison](../packages/v2-preview/evidence/decision-adjudication.md),
both ALG configurations recovered every required fact. Build and recovery
alone passed two of four questions each. Review passed one and approved
two wrong calculations. Preview.40 records why a review was refused and
can diagnose the original draft without granting credit. Its live effect
is unmeasured.

**Update after preview.41.** In the [Linux calculation comparison](../packages/v2-preview/evidence/decision-calculation.md),
recovery passed the coating problem that Build missed. Independent
review challenged a wrong draft, then a race in the benchmark stopped
the revision. We fixed the observer and ran only the three unissued
library assignments. All three passed. The reviewed answer matched a
second calculation after an invalid first attempt. Neither problem
shows a verified repair. Installed controls also show that a checker
can support the same faulty formula as the author.

**Update after preview.42.** The [live Linux comparison](../packages/v2-preview/evidence/decision-verification.md#live-comparison-on-linux)
found no reviewed accuracy gain over Build on seven graded pairs.
Terra and Sol answered every problem correctly in every arm. Luna
stopped on a provider error after five grades. Its recovery-only arm
missed one measurement despite restoring all six facts. The reviewed
arm answered correctly in a separate session without a valid calculation.
None of the three models demonstrated a verified repair.

**Next decision.** Can we preserve the approved answer through delivery
and reliably obtain a calculation before challenging a draft?

- Reproduce the three Sol whitespace changes offline. Test delivery of
  approved bytes and require a new review for a changed answer. Keep
  the exact check, including negative controls for changed numbers,
  signs and quoted evidence.
- Exercise the program, dependency and literal failures with synthetic
  inputs. Keep the [shared-error and mistaken-challenge controls](../packages/v2-preview/evidence/decision-verification.md#historical-errors-reproduced-offline).
  Valid arithmetic can still encode the wrong formula.
- Freeze fresh questions with competing plausible calculations before
  comparing models again. Keep first-draft grades, unresolved reviews,
  lost successes and verified corrections separate for each model.
  Require a naturally incorrect measurement, independent disagreement
  and challenge, a corrected revision and exact supported delivery on
  each model with no lost successes. Keep transfer, promotion and
  efficiency experiments on hold pending that evidence.

1. Record which conclusions the user requested, excluded or left ambiguous.
   Separately track which conclusions the available evidence supports.
   For structured tasks, take scope from the declared task contract. For
   free text, require the reviewer to justify each asserted conclusion
   against the current request. Treat unclear scope as unresolved. A
   required output field alone does not establish that a user asked the
   underlying question. Keep grading keys outside the host.
2. Test counterexamples offline first. Vary scope while holding records
   fixed, then vary proof of execution while holding the request fixed.
   Protect legitimate corrections after a new observation. Keep broken
   attempts in the denominator even if a later proposal is supported.
   Include a second mistaken challenge, a genuine evidence gap, and a
   correct conclusion with an invalid value inside a collection. Check
   owner delivery and independent support separately. Diagnose refusals
   using the first failed observer condition. Never replay a spent session.
3. Freeze fresh, independently checked cases. Compare Build, recovery
   alone and recovery with review. Require a linked check for every
   eligible decision, a verified repair of a naturally wrong first draft,
   zero false approvals, zero lost initial or corrected drafts and zero lost
   comparator successes. Show costs and paired results per independent
   problem. A win without a check earns no checker credit.
4. Once review qualifies, repeat the fresh-session comparison with and
   without a learned method against Build. Require a gain on a new
   problem, preserved prior successes and clean changed-rule and unrelated
   controls. Keep automatic promotion and context reduction disabled.
   Reserve broad claims for the preregistered independent-family analysis
   in the [benchmark protocol](../packages/v2-preview/benchmark/generalization-protocol.md).

## Sequence and release decisions

| Phase | Decision | Default while measuring |
|---|---|---|
| 1. Benchmark breadth | Which failures can we reproduce beyond the factory example? | Frozen runtime |
| 2. Graph memory | Can an owner reconstruct the right evidence and gaps across sessions? | Compute in shadow, then test retrieval in isolation |
| 3. Independent checks | Can one decision survive graph routing, a challenge, compaction and restart? | Explicit opt-in to the combination |
| 4. Experience capture | Can useful events survive even if the model answers directly? | Project-local observation only |
| 5. Skill evolution | Does a reviewed adaptation improve later decisions without harmful transfer? | Isolated trials and exact approvals |
| 6. Context management | Can we reduce active input without losing established successes? | Full evidence path remains available |
| 7. Graph evolution | Can a different team or loop outperform the fixed workflow? | Proposals only until independently qualified |

Use separate reviewable changes. Keep the installed preview and prior package
available for comparison. Never make a new behavior the default on the
strength of a scripted result. A negative result can close a phase with a
documented decision to keep the existing path.

## Phase 1 — broaden benchmarks first

**Scope.** Work under `packages/v2-preview/benchmark/` and its tests.
Reuse the installed local host and a frozen package. Keep runtime prompts,
selection rules, permissions, tool schema, context budget and grader
thresholds unchanged during baseline collection. Use local Linux/Bash
first and local Windows/PowerShell for portable harness checks. No GitHub
runners. Scripted qualification makes no provider calls. Keep live
execution separate, explicitly enabled and capped in the frozen manifest.

### First implementation change

1. **Inventory and freeze.** Record host and package digests, repository
   revision, model configuration, source and procedure hashes, checker
   policy, context, limits, privacy boundary, grader and arm order.
   Adapt the [transfer protocol](../packages/v2-preview/benchmark/learned-transfer-protocol.ts)
   and [assignment state](../packages/v2-preview/benchmark/learned-transfer-state.ts).
   Preserve existing pilot manifests and results unchanged.
2. **Build one complete comparison.** Start with [the reconciliation fixture](../packages/v2-preview/benchmark/generalization-protocol.md#first-public-fixture). Give each
   owner a local pair of synthetic extracts. One case has a late duplicate.
   In the other, two rows share a key but represent distinct measurements.
   Compute the reference answer independently. Check identity, counts, totals
   and citations. Run Build and the existing read-only ALG path on both
   variants. No model prompt names an ALG tool or tells it the intended fix.
3. **Prove the grader can fail.** Intentionally drop the second legitimate
   reading, cite an obsolete row, supply the right number with the wrong
   explanation, remove the final answer and present a foreign receipt.
   Each mutation must fail its intended check. A correctly supported
   abstention must pass its own missing-evidence control.
4. **Prove the comparison can resume.** Interrupt before dispatch, after
   reservation, after an unknown response and during scoring. Reconcile
   existing receipts. Regrade without contacting a model. Never redispatch
   an ambiguous assignment or infer success from an empty record.
5. **Publish one local report.** Include the manifest, assignment ledger,
   private trace digests, blinded grades, matched outcomes and an independent
   recount. A second reader must reproduce the counts from receipts without
   the provider, answer key in the model workspace or a live source service.

Proposed interfaces are a case adapter, a study manifest and a scorer.
Keep them small. Case adapters prepare private fixtures, expose public inputs,
collect observable effects and produce a blind packet. The runner owns arm
isolation, sequencing and cost. The scorer cannot call a provider or change
the assignment ledger. Each case declares which owner, checker and execution
profiles it supports. Log unsupported cells before scheduling.

### Complete the baseline

- Extend that vertical slice to all [eight public groups](../packages/v2-preview/benchmark/generalization-protocol.md#1-establish-breadth-before-changing-behavior).
  Keep the existing factory pair separately. Add long-session overlays to
  data analysis and incident diagnosis, and project separation to environment
  and transfer. Use [natural long cases](../packages/v2-preview/benchmark/natural-long-cases.ts)
  and [blinded review](../packages/v2-preview/benchmark/turn-routing-review.md).
- Qualify every supported host adapter under deterministic transport. Seal
  untouched transfer groups outside the runtime workspace. The first live
  diagnostic should cover both sides of each available group before spending
  on repetitions. Rotate order, keep each model in a separate stratum and
  report the planned upper bound on requests and cost before generation.
- Use stock Build and the frozen ALG profile appropriate to each family.
  Add the matched focused-checker control wherever unequal evidence access
  could explain a difference. Label existing graph-only and native paired
  paths separately. No current run qualifies as integrated learning.
- Group failures by missing evidence, failed retrieval, ignored visible
  instruction, unsupported inference, harmful advice, checker error, stale
  state, authorization, transport, grading or exhaustion. Inspect **previous
  successes lost** before choosing the first runtime intervention.

**Exit.** All 16 public cases have reviewable oracles, assignments and
a recorded supported scope. The mutation controls and recount pass. Every
supported comparison has a baseline or an explicit blocker. Resolve gaps
in any affected family before claiming progress there. Record which
observed failure each next change targets. If a grader is wrong, version it
and rescore both arms from retained evidence where possible.

## Phase 2 — connect graph memory without changing answers

**Build.** Start with [the investigation ledger](../packages/v2-preview/core/investigation.ts),
[evidence reads](../packages/v2-preview/src/evidence-reads.ts), the active
question, method origins and approval pins. Define a read-only query taking
project, principal, incident, operation and exact revisions. Return applicable
facts, provenance paths, contradictions, prior rejections, pending obligations,
eligible methods and coverage gaps. Keep the view reconstructible from records.
Add a stable handoff reference for authorized continuation across sessions.

**First run in shadow.** Capture only counts, reason codes and digests of
what would be selected. Compare against an independent list of decisive
evidence. The outgoing request, tool inventory, ledger and job count must
be unchanged. Next enable retrieval for a matched G versus O study.
Keep all original context. Exercise multiple projects, alias collision,
supersession, partial catalog, expired fact, missing source and revoked access.

**Exit.** Rebuilding the view after restart produces the same authorized
references on unchanged inputs. Drift invalidates exactly the affected
findings. An unchanged expensive search uses its verified result or looks
up outstanding work. Required unknowns remain visible. Disable projection
and rebuild the index from source if any isolation or freshness test fails.

## Phase 3 — integrate independent verification

**Build.** In [plugin setup](../packages/v2-preview/src/index.ts), separate
owner checkpoint admission, graph projection and native evidence delivery.
Retain the current incompatible-mode guard until the new combination passes
its own installed-host fixtures. Introduce a shared checkpoint reader for
both owner paths. Preserve the graph's no-progress behavior, exact readback
and the paired screen's ability to record a first question. Produce only
one active question and one correction per verified notice.

Reuse [the child verifier](../packages/v2-preview/src/child-audit.ts) and
[screen journal](../packages/v2-preview/src/evidence-screen.ts). Keep a
citation relay distinct from an independently reasoned challenge. Bind
a challenge to the acknowledged owner call and exact evidence set. Require
a linked owner resolution. A checker can neither write owner decisions nor
approve its own advice.

**Exit.** Test existing graph-only and paired-only configurations alongside
the opt-in combination. Inject a wrong project, swapped child, stale revision,
unrelated intervening write, forged citation, partial page, duplicate wake,
withdrawn grant and compaction racing the correction. Require zero false
verified closures, duplicate writes and unauthorized deliveries. Recover
the exact valid correction after restart. Compare against the identical-row
control and count harmful reversals. Fall back to the prior configuration
on failure, leaving an unresolved check visible.

## Phase 4 — capture experience before automating skill updates

**Build.** Observe committed events in the owner and checker paths. Write
idempotent project-local references using existing storage primitives.
Record the failure, evidence that changed the result, revision and scope.
Extend [method routing](../packages/v2-preview/src/method-routing.ts) to
consume eligible observations. A hook may flag an opportunity even if the
owner never calls `method_save`. Preserve the supported-finding requirement
for a candidate. An optional bounded proposal pass runs after the answer.

**Exit.** Replay an ordinary successful task, a direct answer, a checker
correction and a rejected method through interruption and restart. Each
event appears once. No candidate arises from unsupported text. Evaluate an
uncoached live source separately from seeded retrieval. If the source fails
to produce a qualified method, report that break in the chain. Keep seeded
diagnostics usable and the learned-transfer claim closed. Disable intake
without affecting ongoing investigations.

## Phase 5 — improve skills and prove transfer

**Build.** Add structured applicability and counterexample checks before
using [method memory](../packages/v2-preview/src/method-memory.ts). Link
a skill revision to its method, dependencies and tested scope. Reuse
[the approval contract](knowledge-environment-contract.md#review-and-approval-records)
and paired outcome checks. Keep proposal, trial, approval, loading, tool
execution and observed benefit as separately attributable events.

**Test.** Compare S against G for approved skill routing and L against S
for learned methods. Pair the old and candidate version under identical
conditions. Include a different domain, a misleading similar task, an
unrelated question, changed units, conflicting policy, a fresh session
after interference and a case where additional evidence is essential.
Use only current source receipts. Run a withdrawal during a request and
a rollback after restart. Verify that no old approval or executable pin
transfers to changed content.

**Exit.** Require the [review criteria](../packages/v2-preview/benchmark/generalization-protocol.md#6-decide-what-the-evidence-permits)
and a separate scoped approval. A negative or unresolved result leaves the
last valid version in force, subject to revalidation. No eligible version
means a visible gap. Report storage success and actual benefit separately.

## Phase 6 — test reversible context reduction

Run only after Phases 2–5 protect decisive evidence and detect losses.
Start with a single class of superseded, reproducible tool output.
Log proposed omissions and authorized recovery results in shadow. Then
compare full context against references, keeping the graph, method version
and checker fixed. Test new evidence, forgotten disconfirming facts,
permission changes, long unrelated work and multiple automatic cuts.
An inaccessible required fact must force a gap or authorized revalidation.

**Exit.** Preserve prior supported answers, required procedure delivery,
challenge resolution and effective recovery. Report measured peak input,
verified cuts, obligation loss, false resurrection and total work including
rereads. Keep full context as the default if a prior success regresses or
the only observed gain is cache reuse. Disable by restoring the existing
projection under current permissions.

## Phase 7 — evaluate graph improvements

Allow the owner to propose a versioned change to one graph at a time.
For example, add a data-quality specialist before a materials analysis
when source timing is disputed. Record the hypothesized failure, target
scope, parent graph, specialist roles, sources, topology, checker independence,
budgets and stop conditions. Validate against the [graph evolution design](v1-graph-evolution-adversarial-review.md)
before any isolated trial. This phase does not depend on shipping a context
reduction.

**Exit.** Compare with the unchanged graph under equal evidence rights and
total effort. Reject cycles without a progress condition, weakened checker
separation, expanded permissions, or an improvement that disappears on a
fresh group. A proposal cannot rewrite a running graph. Keep the prior graph
available for rollback and require separate approval for default use.

## What to review after each phase

Publish the exact change, baseline and candidate identities, measured
scope, wins, lost successes, inconclusive cases, complete assignment counts,
checker corrections and harms, resource usage, and unresolved design risks.
Link to private receipts by digest without committing raw source content.
State one decision per change — retain the current behavior, continue an
isolated trial, propose scoped approval, or revert.

The first intervention targets failed finding writes and irrelevant work.
Keep direct answers intact and show the owner exact authorized evidence
references only when the active investigation calls for them. Compare the
same owner with and without retrieval before making an attribution.
