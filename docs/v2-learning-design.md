# ALG V2 design for learning across investigations

**Draft for review · December 12, 2026** · [First trial results](../packages/v2-preview/evidence/learning-trials.md)

[Benchmark protocol](../packages/v2-preview/benchmark/generalization-protocol.md) · [Phased implementation plan](v2-learning-implementation-plan.md) · [V2 host design](opencode-v2-design.md)

## The decision

Can an experienced ALG installation solve a new problem more reliably than
the same installation with its prior experience withheld? A useful memory
must also help the owner recognize when an old solution would be wrong.

Start by broadening the benchmark. Preserve the current context and evidence
paths while testing a shared read-only view of investigation state. Integrate
independent verification before learned procedures can influence decisions.
Only then test whether replacing any context with references is safe.

The first target is local OpenCode 2.3.2 on Linux, with portable file formats
and local Windows compatibility checks. The implementation stays model
agnostic. Keep V1 working independently. No external graph service, embedding
index, model training, shared team database or permission expansion is needed
for the first delivery.

## What exists at preview.26

| Existing behavior | Design consequence |
|---|---|
| [The paired investigation](../packages/v2-preview/evidence/context-preview26.md) passed four live cases. Its two related variants ran without live compaction | Preserve both as regressions. Cache reuse measures input processing. It does not establish retained knowledge or a smaller working set |
| [Plugin setup](../packages/v2-preview/src/index.ts) requires graph mode for method learning and rejects a native paired checker with graph mode | A passing paired run has not exercised the combined system. Build and qualify a composition path before changing the guard |
| [Active questions](../packages/v2-preview/src/active-question.ts) already identify contested findings, missing evidence and sources to revalidate | Extend this decision logic and its bounded projection. Avoid a second planner |
| [Method memory](../packages/v2-preview/src/method-memory.ts) records project-local versions, origins, lineage and events. [Routing](../packages/v2-preview/src/method-routing.ts) uses task text, exclusions and role clues | Retain candidate discovery. Add evidence-based applicability before a recommendation becomes actionable |
| [The live transfer pilot](../packages/v2-preview/benchmark/learned-transfer.md) requires an unprompted source. [Earlier trials](../packages/v2-preview/README.md#reuse-an-investigation-method) could end without a saved method | Capture learning opportunities from observed events. Preserve the distinction between a hint, a saved idea and independent evidence of benefit |
| [Procedure approval](../packages/v2-preview/src/procedure.ts) verifies the configured procedure. [V1 paired evaluation](../src/skill-evaluation.ts) checks outcome provenance and regressions | Reuse these rules with explicit adapters. V2 does not inherit V1 storage, SDK bindings or publishing authority |

## One question, two loops

The **investigation loop** answers the user's current question. The **learning
loop** evaluates whether a method deserves future use. An answer can be
correct while contributing no reusable knowledge. A failed approach can
supply an important counterexample.

```mermaid
flowchart TD
  Q[Current question and constraints] --> V[Authorized view of the graph]
  V --> O[Owner chooses the next action]
  O --> E[Observed evidence and findings]
  E --> D[Owner checkpoint]
  D --> C[Fresh checker with separate grants]
  C --> H[Verify child evidence and challenge]
  H --> R[Owner resolves or records a gap]
  R -->|Changed question or evidence| V
  R -->|Supported conclusion or explicit gap| A[Answer with evidence]
  R -->|Eligible event| X[Project experience]
  X --> P[Versioned proposal]
  P --> T[Independent evaluation on new incidents]
  T -->|Eligible for review| B[Scoped approval and rollback record]
  B -->|Recheck on a later request| V
```

A direct answer remains available for simple work. A checker is required
only where the governing procedure or investigation contract requires one.
Learning cannot delay the answer, reopen a settled task, retry an unknown
remote outcome, or award itself a favorable grade.

## Graph memory

### Ownership and identity

Keep the authoritative records in their existing stores. Start with a
deterministic join of the minimum records needed for the active question.
Materialize a disposable index only if local measurements justify it. Deleting
that index must leave decisions, permissions, approval and evidence intact.

| Record | Identity and source | Useful relationships |
|---|---|---|
| Environment fact | Project, approved environment identity, resource, validity interval and source revision | A repository consumes an API, a dataset uses a clock, an alias denotes a resource in this scope |
| Investigation | Project, owner session, incident, decision revision and evidence revision | Pursues a goal, supersedes a decision, owes an action, rejects a hypothesis for a reason |
| Evidence and finding | Source receipt, content digest, row reference, finding ID and provenance digest | Supports, contradicts, depends on, would falsify or leaves a gap |
| Method | Project, immutable method digest, originating finding and parent digest | Applicable under conditions, excludes a counterexample, adapts an earlier method |
| Skill and recipe | Exact procedure and source hashes, approval revision, optional interpreter pin | Describes a method, requires another procedure, permits a particular implementation |
| Verification and outcome | Owner checkpoint, checker identity, input digests, result digest and evaluated incident group | Challenges a claim, verifies a check, records a gain, regression or inconclusive result |

Evidence-backed links retain origin, scope, observed time, effective time
when known, validity and supersession. Keep event time, ingestion time and
decision time distinct. A link inferred from text can locate a candidate.
It cannot prove a join, establish a resource identity or authorize a tool.

A fresh session can discover eligible **project** methods and authorized
historical references. It receives no inherited child access, open grant,
owner identity or assumption that old evidence is still current. Continuing
the same incident across sessions requires an explicit scoped handoff.
Otherwise start a new incident and bind the method to fresh evidence.
Retain project isolation even when two directories or acronyms match.

### What reaches the orchestrator

1. At session start and before a consequential decision, identify the
   operation, goal, environment, binding constraints and unresolved obligations.
   If a required fact is missing, first consult allowed project standards,
   procedure metadata and observed receipts. Surface the smallest unresolved
   question when those sources are insufficient.
2. Start from the active question. Follow its supporting and contradictory
   findings, invalidated sources, outstanding checker challenge and relevant
   procedures. Walk dependencies with cycle detection. Expose omitted counts
   and coverage limits. A partial catalog cannot establish absence.
3. Evaluate candidate methods against the current evidence. Recompute when
   the operation, evidence, permissions, procedure or question changes. A
   new source can reveal a need for a skill after the initial plan.
4. Supply the smallest **sufficient** view. Preserve explicit instructions,
   hard constraints, the decisive facts, uncertainty, disconfirming evidence,
   rejected approaches and the next unresolved action. Include the exact
   required procedure steps and a way to inspect authorized supporting rows.
   Expand detail when a disputed conclusion depends on it.
5. Before committing, recheck owner, grants, source versions, procedure pin
   and expected decision revision. Reject stale writes and reread state.
   A repeated request with no meaningful evidence change should yield control
   instead of starting another graph pass.

Keep provider instructions stable when possible. Place recorded observations
in labeled, untrusted data messages. Use a single owner projection with
[the existing brief](../packages/v2-preview/src/brief.ts) responsible for
scrubbing stale keyed entries. Verify the actual message role, revision,
delivery time and content digest. If a newer decision invalidates an earlier
recommendation, withdraw the projection and mark the affected finding for
review. Leave unrelated findings usable.

### Compaction, restart and expensive work

Commit acknowledged decisions, pending checks and source references as work
happens. A compaction hook may race a write. On the next real request rebuild
from current scoped records, even when a summary arrived later than the
decision it describes. Carry the reason for an earlier rejection, so the
owner can distinguish a duplicate attempt from a legitimately changed input.

For expensive operations, consult the existing work ledger and validated
result manifest before another submission. Match normalized inputs, resource
and snapshot identity, operation version, validity and visibility. Reuse
a valid result or reconcile a running job. Revalidate only the affected
dependencies on drift. A missing receipt or ambiguous outcome allows lookup,
not blind replay. Unrelated work may continue. For page readers, a reference
without a verified accessible result is a gap, never a fabricated cache hit.

During the initial integration, preserve the existing context in full and
compute proposed omissions off the request path. Later trials must show
that every omitted item can be recovered under current permissions. If an
essential item cannot fit, split the investigation or surface the gap.
A rollback must never restore withdrawn access.

## Skill applicability and evolution

Keep four separate concepts. An **experience** records a particular event.
A **method** describes the transferable reasoning. A **skill** is a reviewed
procedure for applying that method. A **recipe** is an executable implementation
with its own pin. Improving one does not grant authority to the others.

### Selection

Reuse the [applicability contract](alg-v1-applicability-measured-improvement-design.md#result-semantics).
Evaluate decision type, required evidence roles, identity and join semantics,
units and clocks, applicable policy, exclusions, counterexample, version and
permissions. Two columns with the same units may describe different quantities.

| Result | Owner behavior |
|---|---|
| Applicable | Present why it fits, the evidence it needs and what would disprove it. Load an approved exact version when required |
| Incompatible | Exclude it and retain the reason for this incident |
| Unknown | Seek the missing discriminating fact, or continue without an optional recommendation |
| Stale | Refresh the affected source or approval before relying on it |
| Conflict | Expose both claims and pause only the affected operation until resolved |

Apply mandatory rules before ranking optional methods. Among eligible
alternatives prefer closer evidence-role matches and independently measured
benefit in similar conditions. Display distinct wins, losses, unknowns and
the scope of the comparison. Do not convert usage frequency into truth or
let a popular method overrule an exclusion. A tie with a material consequence
requires clarification or a discriminating check.

### Capture without relying on a voluntary save

Observe existing host and ledger events. Capture a bounded reference when a
checker corrects a finding, a failed action repeats unchanged, a procedure is
adapted, a method is rejected for a concrete reason or an independent check
confirms a previously uncertain conclusion. A model's claim of success
alone is insufficient.

Use one idempotent observation per project, incident, event kind, decision
revision and evidence digest. Store references, reason codes and necessary
provenance. Exclude secrets, raw transcripts and unapproved source content.
Keep the experience local to its permitted scope. On restart reconcile
events against committed records. An uncertain write cannot create a second
lesson. If there is no supported finding, keep the observation as an open
lead. Never fabricate support to satisfy `method_save`.

An optional bounded background pass can draft a candidate from eligible
events. It has no authority to execute a new recipe, edit configuration,
publish a skill or change a live decision. Record its cost. Dedupe related
incidents before assigning evidence weight. Preserve explicit decline,
execution, reported use and independently graded outcomes separately.

### Promotion and rollback

| Transition | Required evidence |
|---|---|
| Observed → proposed | Supported source finding, transferable rule, required roles, applicability, counterexample, origin and exact parent if adapted |
| Proposed → isolated trial | Verified lineage, allowed data scope, reviewed trial policy, frozen comparison and independent evaluator. Candidate text stays advisory |
| Trial → eligible for review | Paired gains on unseen work, no lost prior success in scope, no unresolved assignment, successful exclusion and unrelated controls |
| Eligible → approved | Application-level policy authorizes this exact digest, scope and operation through a separate approval decision |
| Approved → suspended or retired | Revocation, changed dependency, failed integrity check or a verified material regression. Preserve the historical record and invalidate dependent recommendations |

The harness may load and approve within a preauthorized application policy.
Without a matching rule, leave the proposal pending. The authoring model
cannot alter the policy, be its sole verifier or attest its own improvement.
An approval receipt includes the policy revision, evaluation digest, scope,
approving actor and prior version. Keep recipe execution separately pinned.
A changed instruction, mapping or interpreter requires a new identity.
Rollback selects a previous version only after its current prerequisites and
grants are checked. If none qualifies, withhold the procedure and explain why.

## Independent verification in graph mode

The preview.26 native paired path expects a screen checkpoint and a single
verified child. Graph mode has distinct opening, status and no-progress
semantics. Simply deleting the configuration guard would leave these
contracts unresolved.

The preview.27 candidate now supports a narrow opt-in composition using
`readOnlyScreen.nativeChecker.graphReview` with `graphLoop` and without
turn routing. It separates relays from challenges and requires an owner
proof for a linked review. The installed test exercises a relay. Measuring
the effect of a reasoned challenge on live decisions remains open.

- Normalize either owner path to one durable checkpoint reference with
  project, session, incident, acknowledged tool call, revision, runtime,
  owner evidence digest, procedure pin and pending question. Use the
  committed revision even after intervening writes. A reused or failed call
  cannot masquerade as a newly committed checkpoint.
- Give the fresh child the question, testable claim where needed, falsifier
  and its own granted sources. Withhold the parent's preferred conclusion,
  learned ranking, prior verdict and unrelated memory. For a genuinely blind
  check derive the result before revealing the owner claim. Distinguish
  independent derivation from review of a supplied claim.
- Reuse [child verification](../packages/v2-preview/src/child-audit.ts) and
  [screen validation](../packages/v2-preview/src/evidence-screen.ts). Verify
  project, parent, role, ordering, exact read coverage, current permissions,
  source digests and disclosure policy. A completion message locates evidence.
  It cannot supply an unverified result.
- Bind a challenge to its originating checkpoint. A newer unrelated revision
  makes the challenge stale. If the owner already committed the response to
  this exact challenge, recover the linked result without another write.
  Replace revision adjacency as a sufficient test with explicit linkage in
  the combined path. Recheck source validity and grants on every recovery.
- The owner records support, revision, disagreement or insufficient evidence.
  A necessary unresolved challenge blocks a verified closure. Bound retries
  by unique new evidence and the run allowance. No recursive checker swarm.
  A separate blinded evaluator judges whether the final result improved.

## Worked example

A particle investigation initially attributes defects to the last logged
chamber. An independent clock audit shows that some events reached the log
after the relevant decision. The owner corrects its finding and preserves
both the rejected attribution and its cause.

The proposed method requires subject identity, measurement time, availability
time, clock provenance and effective rule interval. It excludes questions
that require proof of a physical action. A later investigation of a release
decision uses different column names. ALG can offer the method after mapping
the roles, then obtain the local evidence. It must not infer that release
actually occurred without an execution record. A different factory with the
same chamber labels gets neither the first factory's rows nor its permissions.

Credit transfer only if an independent test finds that the method helped
on the new decision and did not cause the false execution claim. The
[implementation plan](v2-learning-implementation-plan.md) makes that
comparison a prerequisite for wider use.
