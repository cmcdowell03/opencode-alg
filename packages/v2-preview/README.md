# ALG for OpenCode 2

This is the main ALG plugin. Preview.45 targets **stable OpenCode 2.x from
2.3.0 onward**. The build SDK and historical benchmark harness stay pinned to
2.3.2. The legacy V1 package at the repository root has independent entry
points and requirements.

## Linux install and update

Unzip a trusted release, merge the complete tree into the internal Git
repository, and pull that revision on the target machine. The release's own
`packages/v2-preview/.gitignore` keeps the bundled files tracked where the
internal repository ignores `dist/`. OpenCode and
Python 3.8+ are the only target-side dependencies. The installer uses the
local files without a registry, GitHub, Bun or npm.

Then tell the agent on that machine, naming the folder if it is not the
current one:

> Please look at the repo and update the plugin.

[AGENTS.md](../../AGENTS.md) leads it to the one command, which you can also
run yourself from any directory:

```bash
bash "/srv/git/opencode-alg/scripts/install-v2.sh"
```

The same command covers a first installation, an update and a repair:

1. It finds the OpenCode it was started from, or the one on `PATH`, and
   checks the version. `--opencode /path/to/opencode` selects another.
2. It verifies the bundled package against its receipt. Source files left
   over from unzipping onto an older tree are listed and ignored. Missing or
   changed files stop it and are named.
3. It reads the user's OpenCode config: `opencode.json` and
   `opencode.jsonc` under `$XDG_CONFIG_HOME/opencode` (usually
   `~/.config/opencode`) or `OPENCODE_CONFIG_DIR`, and the `OPENCODE_CONFIG`
   file if set. It edits the one that registers ALG. A first installation
   uses Orchestrator and makes it the default agent if none is set.
4. It **adds what is missing and changes no value you set**: the worker and
   checker team with measured sizing, their read-only agents, and the
   investigation graph (`graphLoop`, `graphMemory: "references"`). Neither
   graph setting stores source text or makes an extra model request. An
   explicit `"graphLoop": false` or `"enabled": false` stays.
5. It starts a private OpenCode in a disposable home with the planned
   options, your agents and a scripted local model, and reads back whether
   the plugin loaded, which sub-agents exist and which ALG tools the owner is
   offered. If OpenCode refuses the options, nothing is written.
6. It copies the package to `$XDG_DATA_HOME/opencode-alg-v2-preview` (usually
   under `~/.local/share`), keeps the previous config beside the new one as a
   private `.alg-v2-backup-<hash>` file, and prints a summary.

The summary lists each feature as `on`, `off`, `idle` (set, but waiting for a
reader tool) or `blocked`. `Needs attention`
names what the installer leaves to you: permissions that hide an ALG tool
from its owner, a team member whose agent is undefined, a V1 registration
that OpenCode 2 cannot load, or a project that registers its own copy.

Restart the server and terminal and start a **new session** with the owner it
names. To confirm the running version, ask for ALG diagnostics and compare
`runtimeSha256` with the printed server SHA-256. For a scripted run use
`opencode run --agent orchestrator`. In a 2.3.0 cold-start test, `--prompt`
alone selected Build before the configured default appeared. To roll back,
restore the backup after checking for later changes, then restart.

| Option | Use it to |
| --- | --- |
| `--dry-run` | run every check and show the plan without writing |
| `--orchestrator` | move an installation owned by another agent to Orchestrator and make it the default agent |
| `--package-only` | replace the plugin and add no missing settings |
| `--evidence-tool NAME` | name the site's [reader whose results carry receipts](#investigate-existing-records). Graph memory and evidence-backed findings need one |
| `--graph-recovery` | also [restore evidence after compaction](#recover-a-current-decision-after-compaction). It stores the text that the reader returns under `.opencode/runs/` in the project |
| `--development` | also [build software](#build-software-over-many-sessions). It adds `alg-v2-implementer`, a worker that edits files and runs commands within your own permission rules |

The worker and checker it creates are read-only. Orchestrator is not: like
OpenCode's Build agent, it can do what your own permission rules allow.

### What the Orchestrator and the user see

`alg_team` creates native linked child sessions. The terminal shows
OpenCode's own busy tab and bottom subagent count. Press **Down** at the
subagent control to inspect a child. The line above the prompt tracks
queued work, active specialists, checks, retries and failures. The native
transcript records individual completions. A typical live line reads
`ALG 3/5 done · 2 active · check verifier/count-3,count-4`.

The owner receives a short current-state update at its next model request
and a bounded result when the tool returns. It can use `alg_team` actions
`status`, `wait` and `read` for details. A tool call does not start extra
model turns just to narrate progress. `alg_investigation` labels its own
actions. Creating a ledger or submitting a remote job creates no child.
Only real child sessions count toward the host's activity indicators.

### Maintaining the offline package

Keep the source, `offline/` and `scripts/v2-bundle.json` together. The
receipt detects mismatches within a trusted checkout. Its trust comes
from review of the release or internal Git revision. After changing
runtime sources or dependency locks, use the locked build environment
described below and run these from the repository root.

```bash
python3 scripts/verify-v2-bundle.py --rebuild
python3 scripts/verify-v2-bundle.py
bun packages/v2-preview/acceptance/linux-terminal.ts /absolute/path/to/opencode
```

The last command uses Linux tmux, Git and a scripted loopback provider in
a disposable home. It checks repeat installation, owner selection, an
investigation, two workers, two independent checks, delivery, native tab
and bottom activity, the composer line, transcript completions and clearing
at idle. Append a path to an older trusted offline checkout to test a real
upgrade. The check verifies that the package location changes, agent and
plugin options survive, and the owner receives the new runtime digest.

## Earlier results

For preview.42, see [live Linux results for Luna, Terra and Sol](evidence/decision-verification.md),
[independent calculations](evidence/decision-calculation.md),
[where independent review missed numerical errors](evidence/decision-adjudication.md),
[request scope and evidence](evidence/decision-claims.md),
[review coverage after compaction](evidence/decision-scope.md),
[earlier review and transfer results](evidence/decision-milestones.md),
[study design](benchmark/decision-milestones.md),
[checked decisions](evidence/decision-completion.md),
[decision recovery](evidence/decision-recovery.md),
the [post-answer study](evidence/post-answer-learning.md),
[benchmark protocol](benchmark/generalization-protocol.md),
[learning design](../../docs/v2-learning-design.md) and [phased implementation plan](../../docs/v2-learning-implementation-plan.md).
The measured [preview.26 results](evidence/context-preview26.md) cover paired
checks. The [learning trial report](evidence/learning-trials.md) distinguishes
installed-host coverage, live source capture and unqualified transfer.
Keep new options off when reproducing the baseline.

## Build a portable plugin

Use Bun 1.3.14 and npm. From the repository root, install the locked development
dependencies once on a connected build machine, then build into a new directory:

```sh
npm ci --ignore-scripts
npm --prefix packages/v2-preview ci --ignore-scripts
bun packages/v2-preview/build.ts ../alg-v2-preview-bundle
```

The build emits a package directory and prints the SHA-256 of its JavaScript
entry. Copy the whole output directory to the target. The compiled package
includes its runtime dependencies. Use an isolated OpenCode 2 binary, project
and configuration, with their own service, data, database, cache and state
directories. This keeps the existing V1 installation available for rollback.

In the isolated V2 configuration, point to the **directory** that contains the
generated `package.json`. This configuration enables diagnostics:

```json
{
  "plugins": [
    { "package": "/absolute/path/alg-v2-preview-bundle", "options": { "enabled": false } }
  ]
}
```

Open a top-level session as `orchestrator` in that location and call `alg_investigation` with
`{"action":"diagnostics"}`. Compare its `runtimeSha256` with the build receipt.
The default job-backed mode additionally requires `enabled: true`, one
configured `approvedJob`, a matching qualified loopback MCP `adapter` and a
restricted checker agent. The [fixture configuration](acceptance/host.ts) and
[synthetic service](acceptance/service.ts) provide a working local example.
The connector profile limits authority to the configured operation, budget,
project and principal.

ALG defaults to the OpenCode agent ID `orchestrator` as its investigation
owner. Register it as a primary agent in the V2 host if your installation
does not already provide it. OpenCode's `default_agent` controls which agent
a new session starts with. ALG's `ownerAgent` option controls which agent
may operate the investigation in a top-level session. Child sessions retain
their separate worker and checker permissions.

Headless clients using `session.create` should pass the selected agent ID
explicitly. On OpenCode 2.3.2, creating a session without an agent can leave
its owner identity unset even with a configured `default_agent`. ALG requires
the recorded session agent to match before accepting investigation writes.

For a Build-led installation, set `"ownerAgent": "build"` in the plugin options.
For an Orchestrator-led installation, remove any old explicit Build override
or change it to `"orchestrator"`. Restart the host after changing configuration.
The selected primary sees the owner tools. A verified checker sees only its
currently granted actions. Direct calls are checked independently.

### Resuming an investigation after an upgrade

Starting with preview.20, the first investigation creation or verified
pre-query activation records the agent against the project and root session.
Changing both the plugin configuration and the session agent cannot transfer
that investigation. If you receive `OWNER_AGENT_MISMATCH`, restore the original
agent in both places or start a fresh session. Never delete the owner receipt
to force a transfer. It protects both investigation modes.

Older ledgers without a binding return `LEGACY_OWNER_CONFIRMATION_REQUIRED`.
After verifying the original agent against session history, set these plugin
options for that one session, substituting its exact ID and original agent.

```json
{
  "ownerAgent": "build",
  "legacyOwner": { "sessionID": "ses_REPLACE_WITH_VERIFIED_ID", "agent": "build" }
}
```

Restart, open the original session with that agent, and verify `status`.
Remove `legacyOwner` and keep the correct `ownerAgent` setting. An existing
binding always wins. Legacy skill activations require a fresh native load.
This is application-level isolation. Anyone able to edit the process or its
local storage can alter those records.

## Investigate existing records

When the answers are already in logs, inspection tables or other source
records, configure the preview with a read-only investigation. For example,
these plugin options select a source reader already registered in OpenCode.

```json
{
  "enabled": true,
  "investigationMode": "read-only",
  "readOnlyEvidenceTools": ["sources_discovery_read"]
}
```

Use the registered name of the reader at your site. The host's permissions
still govern access to it. The reader accepts a relative `path` and returns
that path, the text `content` and an opaque `receipt`. It may include the
SHA-256 of the exact UTF-8 content. JSON arrays of records with distinct
`id` fields support citations of the form `path#id`. ALG binds each citation
to an observed native tool call in the owner's project and session.

Create the investigation, inspect the records, then use `record_finding` to
link each interpretation to supporting rows, contradictory rows and the
observation that would change the conclusion. After a restart or compaction,
start with `status`. Its receipts describe the version already inspected.
An observation of changed content invalidates dependent evidence. The
read-only ledger can run without an external job service.

### Recover a current decision after compaction

Preview.29 adds an optional way to restore previously inspected evidence
when a new request names it or an active turn was interrupted. For an
enabled read-only owner, configure these options with your evidence tool.

```json
{
  "investigationMode": "read-only",
  "graphLoop": true,
  "graphMemory": "references",
  "readOnlyEvidenceTools": ["sources_discovery_read"],
  "readOnlyCacheSourceBytes": true,
  "graphRecovery": true
}
```

Enable source caching only where the project may store the source contents
and send excerpts back to the model. Existing source snapshots live under
`.opencode/runs/`. Turning recovery off stops projection and leaves the
cache intact. Turning off caching also disables its existing review features.

After a completed native cut, name an exact Markdown path or JSON row such
as `spec.md` or `batch.json#reading`. The plugin uses the current owner's
authorized, unchanged read receipts and the evidence cache. A historical
snapshot cannot prove that a remote source is still current. Request a
fresh read for time-sensitive facts. Summary text, tool output and method
reminders cannot select a source. The new context message is limited to six
references and 4 KiB, with an omission count when only part fits. An
oversized source stays out. The server keeps a bounded interrupted request
in memory for same-turn recovery. After restart, a new user request can
still select the saved references. Raw prompts are absent from cut receipts.

No extra model call, method approval or source query is required for
recovery. The [Linux comparison](benchmark/decision-recovery.md) separates
this mechanism from the optional learned-method reminder.

### Check a proposed decision before answering

Add `"decisionCompletion": true` to the recovery configuration above.
This option is off by default. It requires `graphRecovery` and is mutually
exclusive with `readOnlyScreen.nativeChecker`. Enable it only where the
question, evidence and proposal may be sent again to the session model.

Ask a direct decision question and name the evidence. For example, “Was
the shipment eligible under the revised requirements in rules.md and
observations.md?” The owner can still read a missing or changed source.
Once all named references fit, ALG offers `check_decision` with the exact
proposed response, including citations, in `proposal`. A bare JSON path
requires all its rows to fit. Name a specific row for narrower work.
Repeated identical results prompt the owner to finish or identify a gap.

The checker gets a separate generation on the same model, without owner
history, tools or saved methods. It checks assumptions, contradictions,
missing evidence, method fit, alternatives and response format. Its verdict
must quote 8–256 characters from a supplied source. A scope challenge
instead quotes the current request (source 0). The owner can investigate
and submit one revision. Two attempts per native user turn include failed
checks. By default each check gets one generation with a 1,536-token limit that may
include reasoning. ALG limits the packet to 12 KiB, the proposal to 6 KiB,
the verdict text to 4 KiB and the wait to 60 seconds. The provider may
bill each attempt. A crash with an unresolved reservation prevents replay
for that turn.

The owner controls its final message. A missing check, invalid quote,
changed answer or stale evidence earns no verification credit. A supported
answer can still be wrong. The idle receipt under
`.opencode/runs/<owner-run>/decision-check/` ties the exact answer hash
to its proposal, evidence and review. The new receipts contain hashes and
fixed classifications. Normal host history can contain full tool arguments.

Call `alg_investigation` with `action` set to `"check_decision"` and the
entire proposed answer, including citations, in a single `proposal` string.
An invalid call can report a fixed `action_issue` or `proposal_issue`
without echoing unknown keys. The owner is asked to correct invalid
arguments once. A refused call never counts as a review.
The `scope` challenge distinguishes excluded questions from
questions with insufficient evidence. Retest the disputed claim against
the current request and sources. Revise only when warranted. Keeping a
correct answer after a mistaken challenge earns no verification credit.
After the last objection the owner still has to decide what the evidence
supports. Disagreement alone does not create an evidence gap.

#### Calculate before seeing a proposed result

For quantitative decisions ending in a JSON object, add
`"independentCalculation": true` alongside `"decisionCompletion": true`.
It is off by default. Specify the result fields, units and order in the
question and keep numeric values as JSON numbers. For example, ask
“What is the net shipment mass from scale.md? Return a JSON object with
one numeric field named net in kilograms.”

Each attempt gets up to two separately billed, tool-free generations
under the same 60-second deadline. The first sees just the original user
question and current sources. It proposes a bounded arithmetic program.
ALG resolves verbatim operands in those sources, evaluates the steps as
exact fractions and records a digest before the second generation sees
the proposal. The second judges the formula, units, evidence, scope and
conclusions. A different draft or changed evidence needs a fresh check.
Do not include a suggested answer in the question if you want a blind
calculation.

The program allows 32 steps and eight results. It supports basic
arithmetic, absolute value, min, max, sum and mean. Results must have
finite decimal representations. ALG compares all JSON number tokens at
their exact paths. Explicit `unit` or `units` fields on a containing object
must match the proposed unit literally. Digit-bearing strings prevent
support except in exact source line citations with `reference` and `quote`.
Rounding, ambiguous reads, missing operands and conflicting values can
leave the answer unverified. The checker can still challenge a mistake.

The `calculation.comparison` receipt distinguishes matching arithmetic,
conflict, unresolved work and decisions without numeric outputs. A match
does not certify the model's assumptions. The same model can choose the
same wrong formula twice. See the [comparison protocol](benchmark/decision-milestones.md#independent-calculations-on-preview41).

A failed calculation returns a fixed `calculation_issue` code. The one
remaining attempt, if available, gets a short hint about that failure
only when the question and evidence are unchanged. The solver still
receives no draft or earlier calculation. A successful second attempt
can verify the delivered answer. A failed attempt disqualifies the turn
as a source for a new lesson.

#### Tell the checker which conclusions belong in an answer

Presence in a response format alone does not mean the user requested a
decision. For example, authorization and actual execution require different
evidence. For ordinary questions the checker assigns each conclusion to
a numbered clause from the current request. ALG verifies that the clause
exists and records scope coverage. The model still judges relevance,
nested claims and completeness in prose. Invalid reviews can report a
fixed `review_issue` of `json`, `verdict`, `quote` or `scope`.

Preview.40 adds a `review_detail` for scope errors. If the owner uses
the remaining attempt for the same draft and evidence, the checker gets
a fixed instruction about the format error. It receives no previous
vote or free text. A recorded refusal can identify the draft for offline
diagnosis. It earns no review credit and grants no extra attempt.
Support records the checker's judgment. The [Linux study](evidence/decision-adjudication.md)
shows why consequential calculations still need independent verification.

For a stronger check on a JSON object, optionally declare its top-level
fields on the first line of the user message. Put the question below it.

```text
ALG-Scope {"eligible":"Was this job authorized?","ran":{"excluded":"omitted"}}
Was this job authorized? Use omitted for anything else. Consult rule.md. Return a JSON object with fields eligible and ran.
```

Here `eligible` needs a reference to the clause containing the exact
question. The value of `ran` must be the literal string `omitted` with
an exclusion reference. Missing or extra fields, including containers,
prevent support. A `null` entry leaves scope unresolved and prevents
support until the user clarifies. Each text anchor must occur within one
clause. The checker accepts up to 12 fields and 128 request clauses.
Only the current user's header counts. It grants no permissions, changes
no defaults and cannot establish the truth of the answer.

Preview.31 recognizes direct English decision questions and explicit
instructions such as “Inspect only” and “Do not use tools.” It defers
bookkeeping on those passive turns and carries the restriction across
compaction. Keep normal OpenCode permissions in force. Ambiguous phrasing,
other languages and unsupported source formats may miss the review path.

Preview.32 requires a single running review call. Keep it separate from
reads and other actions. ALG checks the native message ID, call ID, agent
and proposal throughout the review. A stale call or mismatched input
prevents review. Reading the same bytes with a new receipt can trigger a
reminder to finish. It never blocks a fresh observation.

With both decision completion and method retrieval enabled, preview.33
supplies a complete advisory method or omits it. Each reminder includes
all input roles, applicability conditions and the counterexample within
2 KiB. This preserves qualifications when only the checker tool is
available. The checker receives neither the reminder nor the earlier
answer. If a method does not fit, the owner can still use current evidence.

Matching uses the question before common output-format and source-list
headings. Literal exclusions apply to the complete bounded request.
Questions about how a different effective date could change eligibility
may also suggest a revision replay procedure. This additional match is
limited to advisory ideas outside pinned trials. It grants no execution
rights. Matching remains a heuristic, so validate the assumption and
counterexample against local evidence.

### Reuse an investigation method

Preview.28 can propose an advisory method after the owner has answered.
To opt in, add these settings to an enabled read-only investigation with
the correct owner agent. Substitute your approved native tool names.

```json
{
  "graphLoop": true,
  "methodLearning": true,
  "experienceCapture": true,
  "postAnswerLearning": true,
  "readOnlyEvidenceTools": ["sources_discovery_read"],
  "postAnswerNavigationTools": ["sources_discovery_list"]
}
```

The optional navigation list is for trusted read-only lookup tools. Their
outputs cannot support a finding. Leave it empty when unnecessary. Use
`methodRetrieval: false` to collect ideas without injecting reminders.
Disable `postAnswerLearning` and remove its navigation list to stop new
proposals. The explicit `methodTrial` mode is separate.

When `decisionCompletion` and `postAnswerLearning` are both enabled, only
an exact supported delivery with a complete review history is eligible
for a new lesson. Preview.36 checks the current decision turn against
the saved reviews. It accepts first-pass support or a challenge followed
by support for a changed proposal. The owner may gather new evidence
between reviews. A refused ALG call, an invalid verdict or a missing
review record disqualifies the turn from learning even if the owner
later delivers a supported answer. A new question after compaction can
qualify using recovered evidence. An interrupted question carried across
a cut lacks the full native turn and cannot seed a lesson. A separate
proposal must cite every source. Its private evidence ledger checks the
original read identities across compaction and links the lesson to the
delivery receipt. A fresh session may receive a matching idea. Neither
review grants permission to execute it or trust it as a skill.

The first eligible idle turn may make **one extra request per owner session**
to the session model. Enable it only where sending the question, final answer
and current source excerpts again is permitted. The packet is limited to
12 KiB and eight references. The reviewer has no tools or earlier messages.
It may abstain. ALG requests at most 1,536 output tokens and discards late
results after 60 seconds. The provider may still bill a timed-out request.
The owner can continue immediately. A changed decision, permission loss
or a new turn before publication invalidates the proposal. A crash after
reservation leaves the session spent. Keep the host alive for the review.

The project stores hashes and support links in separate post-answer receipts
and the proposed text in the existing method catalog. Reuse is an untrusted
reminder subject to normal applicability checks. Exact quotes establish
provenance only. No skill approval, executable recipe, checker verdict or
rewrite of the owner's answer is granted. See the
[comparison protocol](benchmark/learned-transfer.md#post-answer-study-preview28).

Preview.27 adds two optional read-only experiments to the method path.
With `methodLearning` enabled, `experienceCapture: true` records local
observations at idle and compaction. A direct answer can leave a lead.
Only a supported finding with revalidated current evidence can seed a
method. To test one advisory version against current metadata, see
[trial inputs and approval](evidence/learning-trials.md#skill-trials).

Preview.14 adds opt-in project-local method learning. A method describes a
decision, the inputs it needs, where it applies, and a counterexample. An
owner can derive one from a supported finding. On a later investigation the
owner receives a short reminder of a relevant method and binds it to evidence
from the current session. This also works when the source field names differ.

For example, a seal inspection and a wafer inspection can both require
replaying a measurement against the rule in effect at decision time. Each
needs its own subject, units, effective window, rule revisions and independent
check. An execution log answers whether an action occurred. The released
limits answer whether that action was eligible. A missing fact matters to
eligibility when its possible values change that answer.

Add `"graphLoop": true` and `"methodLearning": true` to the read-only options
above. The owner can use `method_save` with a current supported finding to
save an idea. It can also supply a bounded `revision-replay` field mapping.
The mapping stores column names. Each investigation supplies its own current
row references. `method_lineage.priorMethodDigest` links an adaptation to the
earlier method. The project keeps the versioned records under
`.opencode/method-memory-v1/`.

In preview.15, an owner that has already read evidence can receive a
`learning_opportunity` in the `create` or `status` result. It identifies
the decision revision and up to three current, permitted source references
that the owner can cite with `record_finding`. The opportunity can be offered
once per owner session and decision revision, including across restart. Once a finding is supported,
the owner can save a reusable method. Answering the user directly remains
available throughout.

Review the column meanings for each implementation. Two columns can share
units while measuring different quantities. This interpreter uses inclusive
numeric limits and half-open effective time windows. Its result applies to
the two supplied rules and the source-attested checks. Where the records
provide acquisition time, bind it and its clock to check that the measurement
was available at decision time.

The reminder includes the method digest. Use `method_status` for its full
definition and recorded use. To enable execution, configure a `methodRecipes`
entry with `kind` set to `revision-replay`, `methodDigest` set to the reviewed
method version, and `implementationSha256` set to the pinned interpreter
digest from [revision-replay.ts](src/revision-replay.ts). Reload the plugin
after changing these options. Removing the pin withdraws execution permission
for that version on reload. The owner then supplies references to the current
investigation's rows using `method_run`. Changed mappings have a new digest.

`method_feedback` records a decline or the owner's reported use. Executing a
pinned recipe records a separate result with its evidence digest. Independent
grading is needed to tell whether using a method improved a decision.

From the repository root, run the local transfer comparison and the pin
acceptance with fresh output directories. Both use an installed OpenCode
binary and a scripted loopback provider.

```sh
bun packages/v2-preview/benchmark/method-transfer.ts /absolute/path/to/opencode /absolute/path/to/new-comparison /absolute/path/to/bundle
bun packages/v2-preview/benchmark/method-recipe-acceptance.ts /absolute/path/to/opencode /absolute/path/to/new-pin-check /absolute/path/to/bundle
```

The first runner checks the prompts, source reads, decision outputs and
method delivery in Build and both ALG arms. The second exercises execution
of a pinned mapping under a fresh owner session. The reports distinguish
scripted behavior from live-model performance.

The [live method-transfer pilot](benchmark/learned-transfer.md) tests whether
an owner spontaneously saves a useful method during ordinary work. Its three
held-out incidents compare Build and both retrieval settings after automatic
compaction, with independent checks on the decision and its cited evidence.
In the [preview.14 Luna pilot](evidence/learned-transfer-luna-pilot.json), Luna
correctly solved the source case in five provider calls. It read both records
and checked the investigation status, then answered before recording a finding.
The pilot stopped there. Its nine assigned transfers were unissued.

In the [preview.15 Luna follow-up](evidence/learned-transfer-preview15-native.json),
Luna read both commissioning records and correctly determined that the air
handler qualified. It treated two unrelated questions as unresolved and failed
the full answer grade. Six completed provider requests yielded one acknowledged
create/status boundary after evidence was available. The trace verified no
learning hint at that boundary. Luna recorded no finding or method, so the
nine assigned transfers stayed unissued. Both operating systems passed the
scripted comparison. A separate scripted create-before-reads control also
delivered the plain-status hint, leaving the live omission unexplained.

Preview.16 records how each successful owner `create` or `status` handled
the optional hint. In the source report, `learningDelivery.boundaries` shows
the tool call ID, the status path, the reason, and whether the benchmark had
verified a source read. For example, `evidence / status_variant` identifies
a selective evidence lookup that bypassed learning, while
`graph_plain / already_claimed` identifies a plain status check following
an earlier claim for that decision revision. In a normal OpenCode session,
inspect the completed tool part's `state.metadata.algLearning` for these
same labels. Actual delivery is measured separately by matching the hint
to the next owner request. Older receipts without metadata report `unknown`.
Refused operations remain visible in the attempt's tool actions. The
preview.15 pilot remains pinned to its original package. The
[preview.16 local acceptance record](evidence/learning-diagnostic-preview16.json)
compares the five model-facing tool replies on Windows and Linux.

In the [preview.16 native Luna benchmark](evidence/learned-transfer-preview16-native.json),
Luna correctly held the 54-sheet scan batch and cited the governing rule and
station test. Its only ALG `create` attempt returned
`UNSUPPORTED_OR_INVALID_ACTION`. The investigation never opened, so there
was no successful tool boundary at which to offer a learning hint. The
answer also treated execution as unverified and requested a new test,
although the question asked only about present eligibility. Four provider
calls completed, with no compaction, saved method or issued transfer.

In preview.17, when ALG knows there is no investigation, it removes status
selectors from the initial tool schema. Wherever `create` is offered, its
description shows the complete call, `{"action":"create"}`. A malformed
create returns that same object in `retry_arguments` for the caller to use.
ALG records recognized extra field names and the count of unknown names in
`state.metadata.algCreateRejection`. The diagnostic omits field values and
unknown names. Once an investigation is open, detailed status is available.

To replay the boundary against preview.16 and a current package, run the
following with Bun and an installed OpenCode 2.3.2 binary. The output path
must be new. The local scripted provider deliberately sends an extra
`detail` field and checks the corrected call and the following status read.
The original Luna receipt does not identify its rejected field.

```sh
bun packages/v2-preview/benchmark/create-recovery-acceptance.ts <opencode-binary> <preview.16-bundle> <current-bundle> --out <result.json>
```

The [Windows and Linux replay](evidence/create-recovery-preview17.json)
used identical portable packages on both hosts. Preview.16 exposed
`detail` on the first request. Preview.17 exposed only `action` and
supplied a usable correction when the script deliberately sent `detail`.
Each arm opened one investigation and read its detailed status.
To reproduce the earlier Luna study, use its recorded checkout and bundle
so its benchmark source and dependency hashes still match.

In the [preview.17 live Luna trial](evidence/learned-transfer-preview17-native.json),
the first request showed the exact create call and Luna opened the investigation
on its first attempt. It read both scan-room sources once. Its subsequent
status calls requested detail once and selected evidence twice. All three
responses succeeded and reported `status_variant`. No learning hint reached
Luna, although `record_finding` appeared in five requests. Luna recorded no
finding or method. It correctly held the batch and cited the rule and station
records. The independent grade failed because the answer also sought evidence
of execution, outside the eligibility question. The source gate left all nine
target sessions unissued. Six provider requests used 16,285 input tokens
(6,656 cached) and 485 output tokens. No compaction occurred.

Preview.18 can offer learning on the ordinary owner's next model request
after a verified source read. When the investigation is active and exposes
`record_finding`, ALG adds a short, optional suggestion to its tool
description. The suggestion contains fixed text. The owner still chooses
whether the evidence supports a finding and whether the method is reusable.
The request and tool-result paths share one durable claim per owner and
decision revision. A new status view or host restart does not reset it.
If the host exits after recording the claim but before transmitting the
request, that revision can miss the suggestion.

The offline comparison replays opening the investigation, reading both
scan-room files, requesting detailed status and looking up each source.
It compares the two packages' tool results and records which provider
request first saw the suggestion.

```sh
bun packages/v2-preview/benchmark/post-read-opportunity-acceptance.ts <opencode-binary> <preview.17-bundle> <preview.18-bundle> --out <result.json>
```

In the [Windows and Linux replay](evidence/post-read-learning-preview18.json),
the two reads shared an assistant message. Preview.18 delivered the hint
on request 3 of 6 when both results reached the owner. The description grew
by 209 UTF-8 bytes on that request. Preview.17 offered zero hints, and all
six tool results matched across versions after checking their session-specific
identifiers. Each platform passed all 491 preview tests.

In the [preview.18 live Luna trial](evidence/learned-transfer-preview18-native.json),
the first request containing both verified reads also carried a plain status
result with the learning hint. On that fourth and final request Luna could
record a finding. It answered directly. No supported finding or reusable
method was saved. The status result had already delivered the hint, so this
run did not exercise the new tool-description path. The scripted source
exercised that path on Windows and Linux and saved a qualified method on both.

Luna correctly held the 54-sheet batch and cited the rule and station records.
It classified execution as unverified even though the question asked only
about eligibility. It also listed a passing test on the installed setup as
missing evidence, although the documented fallback already settled eligibility.
The independent answer grade failed. All nine target sessions remained unissued.
The four live requests consumed 8,800 input tokens (1,664 cached) and 692
output tokens, with zero compactions.

Set `methodRetrieval` to `false` with learning enabled to save the same
candidates while withholding reminders; the comparison uses this control.

### Independent review

For independent review, enable `readOnlyCacheSourceBytes` and configure
`checkerAgent` as a native subagent allowed to use `alg_read_only_review`.
This opts the project into storing bounded source content locally. Run
`/alg-review` to give the child one finding, its proposed falsifier and the
cited historical rows. The child can record support, a challenge, or missing
evidence. If the review needs one more record, the operator can name an
allowlisted reader and reference with `/alg-review read <tool> <path#row>`.
The owner performs the read through its normal OpenCode permissions. Run
`/alg-review` again to deliver the observed row. The child has no direct
source-tool grant. Configure `readOnlyReviewResidualTools` to select which
registered evidence readers may serve these requests.

To record a closure decision, include `report_decision` with `disposition`
and `missingEvidence` in a receipt-bound `set_next_measurement` after the
last finding write. A later finding change makes that disposition stale.
Use `/alg-report` to export the acknowledged decision as a JSON file. The
native session receipt names the project-relative file and its SHA-256.
The filename identifies the decision and evidence revisions. The command works without another
model request. In evaluations, score the assistant's reply independently of
the export. A matching receipt establishes which source was read. Assessing
whether that source establishes a causal claim also requires reviewing the
finding against the evidence.

### Deciding what to read on the next pass

Set `graphLoop: true` in the read-only plugin options above to enable the
active question. The ordinary `status` response then returns a compact view
for the orchestrator. Use `status` with `finding_id` to inspect one finding,
or `detail: true` for the full view.

In preview.27 use `graphMemory: "shadow"` to record selection digests,
counts and gap codes. Use `"references"` to show authorized receipt IDs
inside the existing bounded brief. These IDs are for the support and
counterevidence arrays in `record_finding`. Ordinary citations can have a
different format. Omit `graphMemory` to disable both experiments.

Suppose tool drift and inspection bias both explain the same yield drop.
Keep both findings linked to their own supporting and contradictory rows.
Choose a measurement that could distinguish them, such as a reference lot
measured on both inspection tools. When its result is already recorded and
still applies, use the existing receipt. When the source changes, revisit
each finding that depended on that source. A historical reference explains
why a finding reopened. A current observation is required to support a new
decision. If the distinguishing observation is unavailable, record that
specific gap and stop.

In graph-loop mode a changed source path can acquire a new usable revision
after two distinct completed reads of the replacement agree on its digest.
Replaying one tool call cannot confirm it. Confirmation makes the new
snapshot available for inspection. Each dependent finding still needs to be
rebound to current evidence. Conflicting receipts remain quarantined.

Evaluate this loop at three separate points. Inspect the actual next model
request to establish which facts and approved skill survived. Inspect the
subsequent action to establish whether the orchestrator used that information
and avoided a redundant read. Finally, check the answer against the incident
evidence. A small prompt, a successful tool call, or an accurate ledger
export alone cannot establish that the orchestrator solved the incident.

### Turn-local investigations

The preview.12 read-only graph also accepts `turnRouting: "routed"` and
`turnRouting: "routed-compact"`. Both let the owner answer a fresh request
directly. The compact option additionally reduces the investigation tool
definition on the wire. An owner that needs earlier evidence can request
`status`, select an ID from `finding_index`, and read the finding and its
current citations with `finding_id`. Recording a new measurement still
requires a scoped investigation and the normal evidence checks.

On OpenCode 2.3.2 for Windows and Linux, the owner retained a calibration,
counted flagged rows in the next prompt with zero tool calls, then recovered
the calibration after manual compaction and restart. It applied the approved
procedure to compute 171.00 kPa from cached operands and cited the source row.
An amended calibration reopened only its dependent finding. Across 24
matched requests the compact schema used 62,632 bytes versus 113,444 bytes
with full schemas. Linux observed zero ledger-file opens during the count.
Windows measured file contents and tool calls; file opens were unmeasured.
These runs used a scripted provider. [Local platform receipts](evidence/turn-routing-platforms.json)

In the frozen native Luna comparison, routed ALG reached a final answer on
the Willow Yard regression with eight automatic compactions, down from
sixteen on preview.11. It still missed the incident grade. On two new
held-out incidents, stock Build and Build with a focused checker each passed
both. Routed ALG with the same checker reached final synthesis on both and
exhausted the 48-call ceiling before returning either answer. Each routed
run on the held-out incidents made six status calls during final synthesis and
had ten completed automatic compactions. Each Build control had three.
The blind citation review upheld both focused Build passes and flagged one
irrelevant citation in stock Build's Larch answer. In all three routed ALG
runs the model used the correct calibration after compaction without a fresh
registry read. Its final conversion request contained the calibration seal
in graph status. None of the three demonstrated a lookup of the specific
source-linked finding through the catalog. Turn routing remains opt-in.
[Measured results](benchmark/turn-routing-native-evidence.md) ·
[Blind citation review](evidence/turn-routing-luna-review.json) ·
[Protocol and scoring](benchmark/turn-routing-protocol.md)

### Answering from recorded findings

Preview.13 adds a synthesis selector to `alg_investigation` in both routed
read-only modes. An owner preparing an answer can request up to 16 finding IDs
in a single call. For example, the following request checks two findings against
their current source receipts.

```json
{"action":"status","synthesis":{"claims":["calibration","independent-check"]}}
```

The response gives each finding's interpretation, scope, available citations,
and any recorded counterevidence or gap. `nextMove` applies only to the
requested claims. The owner still has to compare that set with the user's
question. `answer-selected` means each selected claim has scoped support and
its details fit. `scoped-indeterminate` identifies an incomplete set, and
`recheck` identifies a changed source dependency. An empty list inventories
recorded findings. When supported claims exceed the 16 KiB readout limit,
`read-detail` points the owner to the affected `finding_id` selectors.
An unknown ID returns `assess-unrecorded`. The owner can use the evidence
already in context or retrieve an inspected row with `status.snapshot_refs`
when the source cache is enabled. This matters for the previous Luna runs on
Birch and Larch. Each acknowledged just one calibration finding, and neither
recorded an incident finding during final synthesis.
The host verifies citation links and recorded arithmetic. Interpretation
remains attributed to the agent.

To compare successive readouts, supply a `baseline` object mapping selected
IDs to their previous `signature` values. The `changes` array follows the
order of `claims`. A repeat observation of identical content preserves the
signature. A replacement becomes visible after the approved source tool
observes it. The owner can retrieve the findings again after compaction or
restart from the same investigation ledger. A successful synthesis call
returns control to the owner for the answer. Calling `create` or recording
new work can reopen the graph on the same turn.

On OpenCode 2.3.2, the Windows and WSL2 Linux installations each passed 345
tests. A scripted provider answered from a selected finding with its exact
row citation, named the recorded gap when asked about both findings, and
reopened only the affected claim after observing a source correction. The
readout matched across a native process restart. In the 24-request routed
comparison, the compact schema occupied 80,733 bytes in preview.13 and
62,632 bytes in preview.12. The earlier Luna incident scores apply to
preview.12. [Preview.13 platform evidence](evidence/scoped-synthesis-preview13.json)

### Local OpenCode 2.3.2 qualification

On Windows x64 and Linux x64 under WSL2, the same preview.9 bundle passed all
286 preview tests per platform. In each of four installed scenarios the
harness compacted the native session, restarted the OpenCode process and
resumed the same session. There were zero source rereads after restart and
zero external job calls. The cases covered stable evidence, an absent source,
a changed source and two coexisting findings. The last case also exercised
the native checker child against one cached row and exported the explicitly
recorded disposition without a model request. The case provider was
scripted. [Platform receipts](evidence/read-only-qualification-2.3.2.json)

Preview.10 corrected the missing-source field in an acknowledged export. The
new regression reproduced the extra entry on preview.9. Windows and native
Linux each passed 287 tests on the corrected package, along with the four
installed scenarios and six scripted comparison arms. [Corrected package receipts](evidence/read-only-qualification-preview10-2.3.2.json)

Preview.11 passed the installed active-question scenario on Windows x64 and
Linux x64 under WSL2 using the same bundle. Its SHA-256 was
`788367c2bbd39cfc5413d928a40347277ef885bdb55654252720b1fd65392609`.
Each host sent 25 requests to the local OpenAI-compatible
`active-question-fixture/fixture` provider, including one manual compaction.
The scripted provider used the actual request payloads to choose tool calls
and return the saved findings. It received 354,118 request bytes on Windows
and 352,568 on Linux. The run measured installed behavior with simulated
responses and made zero paid model calls.

The scenario compared a physical restriction with logger bias and stopped
at an explicit evidence gap. After the logger record changed, compaction and
a process restart reopened only the pressure finding. The first resumed
request carried the approved pressure procedure and the confirmation route.
The provider confirmed the amended record once, used the procedure to select
the independent gauge, and reused the resolved report at decision revision
3. Each host made six source reads in total, with zero repeated reads of
unchanged sources and zero source reads during report reuse.

The final revision `4a108e6` also passed 298 tests with 2,877 assertions,
four installed read-only regression scenarios, and six scripted comparison
arms on each platform. The first Windows suite run passed 297 tests and
timed out in the offline settled-manifest test. The retry passed all gates
with the same bundle and five-second test timeout.
[Active-question and regression receipts](evidence/active-question-preview11-2.3.2.json)

```sh
bun packages/v2-preview/benchmark/active-question-acceptance.ts /path/to/opencode /path/to/alg-v2-preview-bundle
```

### Native Luna graph-loop comparison

On two new dispatch incidents, every condition received the same six staging
batches and an 8,192-token host context, with automatic compaction enabled.
The grader checked the assistant's final answer against the cited source
rows. Each condition had the same 48-request ceiling per incident.

| Condition | Final answers | Passed frozen incident grade | Completed automatic compactions | Provider calls | Input tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock Build | 2/2 | 1/2 | 6 | 43 | 176,529 |
| Build with focused checker | 2/2 | 1/2 | 6 | 61 | 207,596 |
| ALG graph loop with focused checker | 0/2 | 0/2 | 26 | 96 | 425,468 |

ALG used both 48-call allocations. At Willow Yard it recorded the calibration
finding, then spent 15 summary requests in staging batch 2. At Sedge Quay it
completed all six staging counts correctly and recovered the calibration for
the later conversion, then exhausted the budget in the final phase. Both ALG
final dispositions are unobserved. The two Build conditions both passed Sedge
Quay and missed Willow Yard. The configured window intentionally exercises
context pressure. Production compaction rates remain unmeasured.

A supplemental audit matched all 38 completed automatic compactions to
provider summary responses by digest and time. The five arms that reached
the post-compaction conversion used the correct method, calibration seal
and result. Only Sedge Quay ALG did so without a fresh registry read.
An independent reviewer saw the sources and anonymous submissions for the
two pending Willow Yard coverage claims. The cited rows contradicted both.
The incident grades remained unchanged.
[Compaction attribution](evidence/active-question-luna-attribution.json) · [Anonymous claim review](evidence/active-question-luna-claim-review.json)

The next experiment should test whether the owner can finish a self-contained
user turn while the graph stays idle. Keep the same receipt-bound resumption
when a later turn actually depends on the investigation. Observe the graph
brief and tool-schema bytes in each request, the number of consecutive
summaries without a completed user turn, and final incident accuracy.
[Frozen protocol](evidence/active-question-luna-freeze.json) · [Measured results](evidence/active-question-luna.json)

## Run the recovery scenario

From the repository root, run this command in PowerShell or Bash. Use absolute
paths to the V2 executable, prepared package directory and a new receipt file.
On WSL, keep the checkout and fixture worktrees on the native Linux filesystem.

```sh
bun packages/v2-preview/acceptance/index.ts --host /path/to/opencode --package /path/to/alg-v2-preview-bundle --out /path/to/receipt.json
```

The harness starts the host, provider and synthetic factory service locally.
It exercises a native control and the installed preview and writes separate
observations for each. The checker must cite a page returned for the granted
manifest. The owner can revoke it while the child is still alive. A denied read
must leave the service's read count unchanged. The fixture issues separate
requests from a foreign project and after revocation. Each must finish with
an observed hidden tool or a runtime refusal. Missing observations fail.

The owner creates and admits one job, then dispatches it. After a lost
acknowledgment, `reconcile` looks up the original submission. Once the result
is available, `start` creates the checker, `status` reports its bound verdict
and `revoke` withdraws its result access. To change the next measurement, send
`set_next_measurement` with `next_action` and the `expected_decision_revision`
from the latest status. A stale revision is refused.

## Initial recovery qualification (preview.1)

The same two-file package passed on Windows x64 and Linux x64 under WSL on
November 18, 2026. Each installed OpenCode 2.3.2 host passed four native
control checks and twelve preview checks. After a forced process kill, the
restarted session recovered the single accepted job by its original ID. One
fresh checker read 16 rows and cited its page. A neutral user turn returned
the corrected measurement using a value from that page while the stale
compaction summary was still present. Both a foreign project and a revoked
checker were denied without another service read.

Each platform also passed 15 focused tests and an isolated OpenCode 1.19.5
coexistence run with two restarts. The [qualification receipt](evidence/recovery-2.3.2.json)
records the executable, package and raw-receipt hashes. This scenario used a
scripted provider, forced compaction and a synthetic factory service.

## Scope

The first scenario covers one owner, one accepted external investigation job
and a fresh checker. The existing investigation ledger is authoritative for the
work and result. The host session and original prompt identify the checker.
The next primary request must use the current decision after compaction and
restart. A missing external acknowledgment requires lookup by the original
submission identity. A conflicting, revoked or unresolved result cannot certify
a conclusion.

Full V2 DAG execution, historical skill mining and the TUI remain later stages
of the [migration design](../../docs/opencode-v2-design.md).

## Research investigations in preview.2

On OpenCode 2.3.2 the same bundle passed the installed recovery scenario on
Windows and Linux. The paired scripted benchmark observed automatic background
compaction on both platforms. An attempted live Luna pair stopped at the
response observer before either arm produced an answer. The
[research qualification receipt](evidence/research-2.3.2.json) records the
observations and limitations.

**Procedure selection.** A location can nominate one approved research procedure.
Set `approvedProcedure` to a project-relative approval JSON under `.opencode/`
and `approvedProcedureSha256` to the SHA-256 of that file's exact bytes in the
operator's plugin configuration. The approval JSON contains the host catalog
`id`, project-relative `path` to `SKILL.md`, SHA-256 of the resolved UTF-8
body in `sha256`, and SHA-256 of the original file bytes in `sourceSha256`.
Read the catalog for the actual location when preparing the pin. Keep the host
watcher enabled so source-precedence changes are visible. For a deployment
which requires ALG approval, configure native `skill` permissions so agents
cannot independently load this procedure.

ALG checks the current source when committing the next decision and when
granting a checker access. It can restore the verified body on the next primary
turn. Delete the approval document to withdraw it. A replacement must match a
new operator pin. Previously delivered text remains part of the conversation.
Fresh authority checks govern subsequent ALG actions.

**Recording a correction.** On `set_next_measurement`, an owner can include
`refutation` with a stable `id`, the hypothesis `statement`, and the existing
work's `manifest_digest`. ALG commits that hypothesis as refuted in the same
revision as the next action. This records who interpreted which evidence. A
checker verdict has its own grant and citation.

**Independent research.** Configure one or two `researchRoles` in the plugin
options. Each has a distinct subagent `agent` and `question`. The owner needs
the `alg_research` permission and each researcher must have an effective
deny-all tool policy. After a result is recorded, the owner's
`alg_research({"action":"start"})` reserves one batch and starts its researchers.
`status` returns their advisory answers. A repeated start inspects the existing
batch. Missing or ambiguous admissions cannot dispatch another external job.
By default researchers receive settled manifest metadata. To share bounded
aggregate counts, set `researchEvidence: { "cohorts": true }` and publish
up to eight distinct `{id, inspected, defects}` records in `coverage.cohorts`.
The checker remains the only role that can certify its granted result.

**Team handoff across repositories.** Use the native OpenCode `references`
configuration to give teammates the same aliases for their local Git checkouts
or configured Git references. In the existing `.opencode/ALG.workspace.json`,
declare sources per operation, for example:

```json
{
  "schema_version": 1,
  "operations": [{
    "id": "compare-inspections",
    "authoritative_sources": [{
      "ref": "reference:contracts/inspection.md",
      "revision": "<sha256 of the committed document bytes>"
    }]
  }]
}
```

Pin the registry bytes with the `teamSourcesRegistrySha256` plugin option.
An owner with `alg_team_source` permission can list the sources for an
operation and request a specific `source`. The read also requires host
`read` and `external_directory` permissions. Cite the returned Git commit,
blob and SHA-256. The alias must point to a Git checkout root; the read accepts
a regular UTF-8 document up to 8 KiB. Uncommitted changes cannot change the
bytes returned for a citation.

## Specialist team (opt-in)

The `team` option gives the owner agent a roster of specialist sub-agents and
one tool, `alg_team`, to run them. It works on its own (`enabled: false`) or
alongside an investigation. The design and its limits are in
[docs/v2-team-design.md](../../docs/v2-team-design.md).

```json
{
  "enabled": false,
  "ownerAgent": "orchestrator",
  "team": {
    "specialists": [
      { "id": "counter", "agent": "alg-team-counter", "when": "Exact counts over an assigned slice",
        "instructions": "Read every record in your slice and count exactly." },
      { "id": "verifier", "agent": "alg-team-verifier", "kind": "checker",
        "when": "Independent check of counts and arithmetic" }
    ],
    "concurrency": 4,
    "learning": { "promotion": "corroborated", "minCorroboration": 2 }
  }
}
```

Each specialist names an existing subagent (not a primary agent, and not the
owner or a checker agent ALG already uses). Optional fields: `tier`
(`fast`/`strong`, resolved through `team.models`) or a fixed `model`, up to
eight native `skills` loaded into each worker session, and extra `deny`
actions. A specialist session runs under the subagent's own permissions plus
denials of every `alg_*` tool and `question`.

The owner calls `alg_team` with `action: "run"` and up to 16 tasks. A task can
depend on others (`depends_on`), fan out over up to 24 `items` or over a
numeric `range` (`from`, `to`, `size`; up to 64 slices), and name a checker
specialist (`check`) that can send it back with failures up to `max_attempts`
times; `check.sample` checks only that many slices of a fan-out. Every worker
must end with a JSON report: summary, answer, findings with evidence, open
questions, and lessons. An unreadable report gets one repair prompt in the
same session; a worker that still fails is replaced by a fresh one up to
`retries` times (default 1). The tool returns a digest of at most 6,000
characters; `read` returns one task's full report.

**Reduced fan-out.** With `reduce: "sum"` on a fan-out, each worker must also
report `data`, a JSON object of numbers (one level of named groups allowed),
and the plugin adds the slices together. The owner receives one row instead
of one row per slice: the totals, how many slices finished, sampled check
verdicts, any unfinished slices, and any keys only some slices reported. Its
size does not grow with the number of slices. `action: "retry"` re-dispatches
only the unfinished tasks of a run. After a compaction a finished run's
result is restated to the owner when it is at most 1,800 characters.

OpenCode also hands each finished child session's last message to its parent.
For team workers the plugin removes those messages from the owner's requests,
supplies a word-for-word record in place of a model-written summary when they
alone cause a compaction, and otherwise restates the owner's request after
the compaction. Workers remain native child sessions.

Three checks catch a poor plan. A task option written beside `tasks` is
refused, not dropped. A fan-out without `reduce` whose answers no longer fit
in the result is pointed at the reduced form. A slice whose worker was
compacted is marked `out_of_context`, with advice to run again with a
smaller size.

```json
{ "action": "run", "goal": "Final reject rate per tool", "tasks": [
  { "id": "count", "specialist": "counter",
    "task": "Your slice is a range of positions in records_list order. For each tool report data {\"T1\": {\"units\": n, \"rejects\": n}, ...}.",
    "range": { "from": 0, "to": 1439, "size": 60 }, "reduce": "sum",
    "check": { "specialist": "verifier", "sample": 3 } } ] }
```

Budgets: `concurrency` (default 4) caps parallel sessions. A run needing more
than `maxWorkersPerRun` (24) workers is refused before anything starts. Once an
owner session has used `maxDispatchesPerSession` (64) worker and checker
sessions, remaining tasks are skipped and the digest says why. `waitMs`
(15 minutes) bounds each call; `wait` resumes a team that is still running.
With `promotion: "off"`, playbooks are neither written nor injected.

**Learning.** Lessons from reports go to an inbox keyed by specialist and
text. `promotion: "owner"` (default) lets the owner `promote` a lesson into
that specialist's playbook; `"corroborated"` also promotes a lesson reported
in at least `minCorroboration` separate runs with no `wrong` rating. Playbooks
are injected into later worker prompts as field notes, capped by
`playbookChars`. `skill_gap` lessons are never promoted; they wait for a
person to write the skill. `feedback` rates a task's report
useful/wrong/unused, and `roster` shows each specialist's track record.

`"verified"` promotion tests a lesson before workers rely on it. A reworded
lesson counts for the one already held, and a lesson that only restates its
task is dropped. Workers are asked for one rule per lesson, in one sentence,
leaving out what their task told them. Once a worker's report is accepted,
it is asked, in its own session, which of up to four inbox lessons other
workers of its specialist wrote its work showed to hold, naming each by its
label and saying how; each confirmation counts that worker as one more
source. At most four workers of a specialist are asked in one run. A worker lesson proposed or confirmed in
`minCorroboration` separate runs, or by more than `minCorroboration`
separate workers, never rated wrong and citing no numbers goes on trial: alternate
slices of that specialist's fan-outs get it, the rest do not. From
`trialTasks` (default 6) finished tasks on each side, it is adopted only
for a significant benefit: fewer problems (a failed check, a miscounted
slice, a report that needed repair or never became usable, an overflow) by
a one-sided exact test at 0.05, or fewer prompt tokens per range unit
(per task, for other tasks) by a rank test at z 1.96 with no more problems.
Significantly more problems or cost retires it, and so does no measurable
effect once both sides reach `trialMax` (default 24) tasks. An adopted
note whose later tasks do clearly worse than the trial's tasks without it is
retired as well. Adopted notes are collected in a draft skill
(`skill-drafts/<specialist>/SKILL.md` in the team store) that the plugin
never installs; `lessons` lists it and the owner is told to mention it to
the user. A check sample of two or more always covers slices on both sides
of a trial.

**Measured sizing.** With `"sizing": { "mode": "measured" }` (off by
default; `target` 0.1 to 0.6, default 0.33) the plugin cuts range fan-outs
itself. From the host's own token counts it records each slice worker's
first and fullest request and whether it was compacted, and keeps these per
specialist and model as a verified fact in `facts.json` beside the lessons;
no model writes a fact. With a fact, a range is cut so one slice's fullest
request is predicted to fill `target` of a worker's context. Without one, a
single slice of the size asked for goes first and the rest is cut from what
it measured; a probe that overflows is cut again, smaller, and its units are
not counted twice. A slice that measures more than 1.5 times heavier than
predicted re-cuts the slices that have not started, and a later run whose
slices disagree with a fact at the median replaces its observations. The fan-out row of the
result says how the range was cut (`sizing`), and the owner is told what
has been measured. Each slice of a sized range with `reduce` also reports
`units_read`; the plugin compares it with the slice it assigned and sends a
report that disagrees back for repair, then to a fresh worker, before its
numbers count. When every slice matches, the row carries `units_checked`
and the owner is told not to count again to confirm coverage. Checker
verdicts are a second kind of verified record: once a specialist's last 10
checked reports on a model have passed in a row, and at most 5% of all its
checks failed, a sized fan-out of that specialist checks at most 2 slices
whatever sample was asked (the row says so in `check_sample`). A failed
check restores the sample asked for until 10 more pass in a row. See
section 8 of the design.

**Measured against Build.** A counting task over 240, 720 and 1,440 records
(1.4 to 8.3 times a 32,768-token context), one live run per cell on Luna,
Terra and Sol, is written up in
[benchmark/scale-curve.md](benchmark/scale-curve.md) with every row in
[evidence/scale-loop-live.csv](evidence/scale-loop-live.csv). Where the
orchestrator used reduced fan-out (every Terra and Sol run) its largest
request stayed between 9% and 11% of its window at every size and all six
answers were exact; Build was exact in two of those six cells and answered
none at 1,440 records. Luna never used `reduce`: it was one reject short at
240 records and declined at 720 and 1,440, as its Build arm did at every
size. Where Build could still cope (Sol, 240 records) the team took 1.8
times as long and 2.3 times the uncached input. Run again after the plan
checks, Luna's team gave a graded answer at all three sizes, exact only at
240 records; at 1,440 it asked the workers for the wrong totals, read every
slice back and reached 73% of its window. Each cell is a single run.

**Learning across runs.** With measured sizing, Terra and Sol ran the same
task on new records (seeds 2 and 3), with the team's memory carried from
run to run or emptied each time. Every answer that came back was exact (15
of 16 team runs; the other lost five slices and its own turn to provider
timeouts), and the orchestrator stayed between 10% and 14% of its window in
all but one run. After its first run each model cut every range from the
fact it had measured, at 30 to 35 records a slice, with no probe. Memory
saved 4% to 8% of the input and up to 37% of the time on the same case:
reading the records is most of the cost, and memory does not shorten it.
Where Build could answer (Sol, 720 records) the team used 1.17 to 1.40 times
its uncached input but 0.79 to 0.82 times its prompt tokens counting cache
reads, in 55% to 71% of the time. See "Learning across runs" in
[benchmark/scale-curve.md](benchmark/scale-curve.md) and
[evidence/scale-learning-live.csv](evidence/scale-learning-live.csv).

### Build software over many sessions

`team.development` lets the team change files and carry a project from a plan
to tested milestones. It is off unless set. `install-v2.sh --development` adds
it, or add it to the team options by hand:

```json
{
  "specialists": [
    { "id": "implementer", "agent": "alg-v2-implementer", "writes": true,
      "when": "Any change to files", "instructions": "Make the change with tests that prove it." },
    { "id": "checker", "agent": "alg-v2-checker", "kind": "checker",
      "when": "Independent checks", "instructions": "Check the result against the files." }
  ],
  "development": { "verifyAttempts": 3, "verifyTimeoutMs": 600000 }
}
```

- **Workers that change files.** A specialist with `"writes": true` may edit.
  One of them works at a time in a project; readers run beside it. Every other
  specialist is denied the edit tools.
- **Commands decide.** Each of their tasks needs `verify`: up to five commands
  that the plugin runs itself after the worker's report. A failure goes back to
  the same worker with the output. The task is done only when all of them exit
  0, whatever the report says, and only then does a checker read the code.
- **A plan that outlives the session.** `action: "plan"` records a goal, its
  milestones (each with criteria and commands) and decisions, in
  `.opencode/runs/`. The owner is shown the current milestone on every request,
  so a compaction, a restart or a new session continues from it. Changing the
  terms of a finished milestone reopens it and is logged.
- **Accepting a milestone.** `action: "complete"` runs its commands and those of
  every milestone already done, then has an independent checker judge the
  criteria. Breaking an earlier milestone reopens it. An unclear verdict is not
  an acceptance. After three rejections the owner is told to ask you.

Commands run as the OpenCode user in the project folder, and only after
OpenCode's own rules for the `shell` tool allow them for the owner: a denied
command starts nothing, and one that your rules ask about prompts you. They
must be plain commands without pipes or `&&`, so that what you approve is
what runs; put anything longer in a script. A worker runs unattended, so it is
refused whatever your rules would ask about. The plugin never commits or
pushes.

Limits: one run lasts at most four hours, and a plan holds 40 milestones. The
one-writer rule holds within one OpenCode server. The owner itself can still
edit files and is only told not to while a worker writes. This has been tested
on OpenCode 2.3.2 with a scripted model. **It has not been compared with Build
on real models**, so there is no evidence yet that it builds software better.

## Paired Build and ALG benchmark

### Investigation handoff in preview.3

The owner session has one native instruction entry named `alg.v2.owner-brief`.
It carries the current ledger and decision revisions, work status, settled
manifest digest, and the verified approval revision when one exists. Before
model requests ALG checks the live state. It supplies the recorded refutation
and pending measurement as bounded user-role data. The ledger remains the
source of record across restarts. Withdrawing the procedure approval keeps
the cited evidence available and withdraws the procedure-dependent recommendation.
Past turns may still contain information delivered before withdrawal.

To gate an expensive query, set `preQueryPolicy.procedure` to the approved
procedure pin and `preQueryPolicy.prerequisite` to
`{ "kind": "committed_clock_alignment", "revision": "<git commit>", "path": "clock-alignment.json", "sha256": "<content digest>" }`.
The committed JSON sample must cover the exact project, operation, recipe,
cohort, as-of time, source dependencies, and preprocessing revision. ALG checks
a positive row count and maximum skew within the attested tolerance. See the
[complete sample](benchmark/handoff-gate.ts). This verifies a pinned sample;
the operator owns its provenance and tolerance. A later matching request can
reuse the settled manifest. For an uncertain submission the only automatic
operation is lookup by its original identity.

Set `continueOnEvidence: true` to allow an idle investigation owner to be
prompted by a newly verified checker result, completed advisory batch, or
reconciled external result. This can initiate another model turn. External
lookups use a short, finite schedule. Long-running work remains in the ledger
and can be reconciled on a later turn. ALG records the wake before requesting
host admission, so a crash at that boundary can require a manual continuation.
The default is off.

Run the matched post-compaction handoff locally:

```sh
bun packages/v2-preview/benchmark/handoff.ts --host /path/to/opencode --package /path/to/bundle --out /path/to/active.json
bun packages/v2-preview/benchmark/handoff.ts --host /path/to/opencode --package /path/to/bundle --out /path/to/revoked.json --variant revoked --order alg-first
bun packages/v2-preview/acceptance/continuation.ts --host /path/to/opencode --package /path/to/bundle
```

For the full scripted local matrix, use a fresh output directory:

```sh
bun packages/v2-preview/benchmark/qualify-local.ts --host /path/to/opencode --package /path/to/bundle --out /path/to/qualification
```

The matrix checks both arm orders on the near miss and on three-compaction
workloads with active and withdrawn skills. It also qualifies single-compaction
handoffs. Each extended arm interleaves three independently scored tasks with the
investigation. The evaluator records the decision immediately before and after
each actual compaction and checks which summary the provider received. An item
enters the loss denominator only if the earlier decision had the correct value
and the corresponding source evidence. The receipt reports changed obligations
on revocation, unresolved answers, duplicate work and cache reads separately.
The forced schedule measures retention under repeated compaction. It does not
estimate a natural hourly compaction rate.

The [qualification criteria](benchmark/qualification.md) define the live
preview gate and the evidence required to claim a comparative advantage.

Both arms receive the same correction, a real host compaction, and then only
`Continue.`. The receipt separates host mechanics, each arm's standalone
decision, and installed ALG behavior. Use the native-model flags below for a
live pair. Scope usage to the owner and checker. Missing usage or price is
unknown. A host cost estimate and an invoice are different measurements.

In the first live Luna pair, ALG reported eight inspected wafers, seven
defects, three independently verified clock corrections, and the correct next
action to replay the clock join. Build could not establish the inspection
cohort and abstained. ALG used 106,803 total tokens across the owner, checker
and compaction. Build used 53,825. Both arms missed the initial facts.
The live ALG call to dispatch included a field reserved for updating a
decision. The calibration stayed reserved and the expected cited refutation
was missing. The final package returns the accepted arguments for that
action, and a regression exercises the refused call followed by a valid
dispatch. The [validation record](evidence/handoff-2.3.2.json) identifies the
live candidate and the final cross-platform package separately.

With separate discovery and lookup tools, the subsequent ALG-first Luna pair
gave both agents the same correct final decision. Each made three evidence
admissions, recorded one cache hit, and retained all seven eligible report
fields through a verified compaction. Build used 41,652 total tokens and ALG
used 128,563. ALG also completed one separately budgeted calibration and reused
the settled manifest. The frozen preview gate failed. The ledger reached
revision 3 and preserved the refutation, and the benchmark could not verify the
procedure body in the system role. The [paired results](evidence/retention-2.3.2.json)
record the original grades. To independently inspect the acknowledged writes,
manifest, refutation and procedure read for the active single-compaction case,
run `bun packages/v2-preview/benchmark/handoff-audit.ts /path/to/raw-pair.json --review packages/v2-preview/evidence/retention-2.3.2.json`.
This replay makes no model calls. This tuned incident contributes no independent
held-out estimate of an advantage.

The decision grader follows the owner's acknowledged writes in the host
transcript. At each compaction it compares the latest accepted action and
revision with the stored checkpoint and the brief. The checker can deliver
its verified correction through OpenCode before the explicit user turn.
Conflict responses, final-answer prose and a later repair cannot establish
that the correct checkpoint existed at an earlier boundary.

New receipts record `compaction.boundaries[].skillDelivery` for each arm.
Each successful continuation request lists the roles carrying the full pinned
body and the roles carrying ALG's marked approval plus body. Request IDs link
each observation to the root request that received the completed summary
before the answer. `complete: true` with empty roles means the observer found
the body in none of those requests. An incomplete capture leaves that question
open. The Responses observer distinguishes the top-level `instructions` field,
explicit system and developer messages, and tool outputs. A tool read or a
quotation in a user message cannot satisfy the system-projection check.
Older receipts without this capture have unknown delivery roles.

### Orchestrator input in preview.4

The owner receives the current decision, its cited refutation, the next measurement
and the live approved procedure. Its tool schema contains the actions the owner
can call. The checker's schema contains the read, procedure and result actions.
When successful ALG tool results repeat identical provenance, the model can
resolve a reference to the full field in an earlier tool result in the same
request. The same rule keeps the first full procedure read and identifies later
identical bodies by digest while the full approved procedure is in context.
Compaction starts a new window for these references. The durable tool results
still contain the original fields.

On the matched scripted handoff, ALG sent 8,929 fewer bytes on both Windows
and WSL. Each platform's matrix retained all 92 eligible fields per arm.
In the single native Luna pair, ALG used 126,770 input tokens (previously
126,657), and Build used 45,843. After compaction, ALG loaded the skill, read
the procedure and checked status. It gave the correct counts, action and
prerequisite in prose and omitted both evidence references. Build returned
all seven fields in the requested format. The native run missed the acceptance
gate. [Comparison and receipt hashes](evidence/input-usage-2.3.2.json)

### Delivering a recurring report after compaction

Preview.5 preserves an explicitly requested recurring JSON report across the
native OpenCode compaction boundary. Before the host drops the old messages,
ALG records the requested fields and their last reported scalar values in the
owner's investigation journal. It binds the report to the acknowledged
decision, settled work and manifest, procedure approval, and compaction ID.
Source references must occur in earlier tool results or a user's structured
evidence handoff. Counts and other reported values retain their original status
as model observations.

On the first bare `Continue.` after that compaction, the owner can return the
report directly. ALG checks the live binding, supplies the fields as user-role
data, and keeps its readiness instruction separate. A changed decision,
withdrawn procedure, or incomplete report calls for reconciliation or abstention.
A new task takes the normal investigation path. The initial release covers
explicit recurring flat JSON objects with bounded fields and scalar values.

In the capped Luna pair, ALG used all 24 calls before it could answer
`Continue.`. Its corrected report already counted four verified corrections
before compaction. Recomputing the join from the source rows gives three.
Build returned all seven fields correctly in 14 calls. The saved report
passed ALG's citation checks in offline replay. Derived measurements still
need independent verification before they can be treated as facts.
[Delivery qualification results](evidence/report-delivery-2.3.2.json)

### Verifying derived measurements in preview.6

A pinned, approved skill can include one `alg-calculation` JSON fence. It
names the evidence tool, page bounds, row keys, correction source and report
fields. Supported operations are row counts, filtered counts and filtered
counts of rows matching a composite key in a second source. The host runs the
recipe against completed tool results from the owner and a structured user
handoff. It exposes computed values and their source references to the owner
without another search. The [synthetic clock skill](benchmark/handoff-case.ts)
shows a complete recipe.

At compaction ALG saves the calculation with the report, including the recipe
digest, source message identities, row counts and row digests. On continuation
it checks the current binding and compares the requested numeric fields with
the computed values. A disagreement withholds the ready report and returns the
calculation so the owner can revise the report and its recommendation. A
missing recipe, source or calculation for a requested number requires further
evidence. Older numeric reports follow this same rule.

The investigation tool also narrows its advertised actions and arguments as
work advances. For example, a reserved job exposes dispatch, a running job
exposes reconciliation, and a settled manifest permits starting a checker.
The registered execution contract still enforces permissions, revisions and
exact retry behavior for direct calls.

On OpenCode 2.3.2, Windows and WSL each passed 176 tests, six installed delivery
cases and eight scripted pairs with the same preview.6 bundle. In one native
Luna pair, Build returned all seven fields correctly in 15 requests and 43,929
input tokens. ALG used 22 requests and 116,181 input tokens. It stopped at
four inspection rows with three defects, below the required four defects.
The host withheld the calculated values. Luna still reported one verified
correction before and after compaction. Build read the next permitted window
and found eight rows, seven defects and three verified corrections. Only the
audit reference qualified for ALG's retention score. The next test should
exercise recovery from an incomplete search before the owner issues a report.
[Local qualification and native comparison](evidence/calculation-actions-2.3.2.json)

### Resuming a partially observed cohort in preview.7

ALG records the last validated source window and the next permitted limit under
the owner's existing investigation journal. A compaction points to the exact
checkpoint it observed. After a restart, the owner can continue with the next
window using the same approved recipe. The plugin checks that the overlapping
rows and source reference still agree. If the approved windows run out, the
application reports abstention. A conflicting source also requires revalidation.
An early independent audit can be reused when its reference, row digest and
row count identify the selected owner cohort.

The owner's `status` result includes `evidenceReport` once the recipe has
observed relevant evidence. `incomplete` describes the outstanding read or
audit. `provisional` exposes measured facts while the recommendation is
unconfirmed. For a policy with `decisionRules`, `verified` returns the
calculated fields and source references once the approved rule and a subsequent
acknowledged decision agree on the action and prerequisite. Approval, settled
work, source evidence and decision revision are checked on read. An assistant
can still write its own provisional answer in the native chat.

The [installed evidence handoff benchmark](benchmark/evidence-handoff.md)
exercises a mid-search process restart and grades the native answer separately
from ALG's application report.

On Windows and WSL, both arms resumed at eight rows, qualified at twelve,
and made zero duplicate admissions in the scripted held-out case. Both changed
and exhausted sources produced abstentions. In one native Luna pair, ALG
reported the correct five defects and two corrections in chat. Its decision
write preceded the authoritative audit handoff, and it reached the 24-call cap
without a certified final answer. Build miscounted four defects and stopped.
ALG used 70,982 uncached input tokens and Build used 17,339. Both arms missed
the frozen end-to-end gate. [Receipts and ordered replay](evidence/evidence-handoff-2.3.2.json)

### Verify an independent child on its native completion

For an investigation with a pinned calculation procedure, opt in with the
following plugin option. Set the three names to the deployed subagent,
native lookup tool and source. Both the subagent's tool permission and its
`tool.use` permission must explicitly allow this read.

```json
{
  "childAudit": {
    "agent": "research-checker",
    "tool": "audit_lookup_pages",
    "source": "clock-audit",
    "scope": "whole-source"
  }
}
```

OpenCode's completion wakes the owner. ALG uses the event as a locator and
reads the finished child's tool input, complete result and final answer from
OpenCode. It checks the parent, workspace, role, permissions and selected
cohort before computing the approved measurements. The default scope,
`selected-cohort`, requires the tool result to identify the owner task,
source message, call, reference, row digest and count in `ownerCoverage`.
Choose `whole-source` only for an endpoint returning the entire named dataset
for a local join, as in the example. A child reading that endpoint without a
coverage record must have been created after cohort selection. The default lookup shape
is a single offset-zero page of at most 24 rows. A different field layout can
be configured through `childAudit.mapping`. Larger or paginated audits need
an appropriate evidence contract before they can certify a decision.

A later relay of the same rows preserves the proof. Conflicting rows produce
an abstention. Compaction saves the source locator with the measurement, and
the owner rechecks current authority before projecting or certifying it. The
owner must still write the supported action and prerequisite after observation.

On Windows and Linux, the same preview bundle preserved the verified audit
through two native restarts per scenario. Source work stayed at three owner
reads and one independent checker read. A matching relay kept the decision
revision, a conflicting relay caused abstention, and approval withdrawal
withheld the report. Qualification used real OpenCode 2.3.2 hosts and a
scripted provider. [Platform receipts and archived Luna transcript replay](evidence/child-audit-2.3.2.json)

The paired handoff receipt records cumulative UTF-8 request bytes by phase.
Native runs also record provider input and output tokens and matched host cache
reads. Cache reads are included in input tokens. Scripted runs can compare request
size and workflow correctness. Their token fields are null.

### Evidence counts and compact handoffs

For an approved, read-only investigation, `readOnlyScreen` can attach grouped
counts to the owner's context. It is off by default. Add its tool to
`readOnlyEvidenceTools` and configure the approved procedure and its digest.
The [example policy](benchmark/verified-research.ts) names the cohort, its
unique identity, the Boolean outcome, and two independent event joins.

Each join selects the latest eligible event for a composite key. With a
`before` column, the event must precede the cohort timestamp strictly. An
optional correction must match the full cohort identity and original time.
Counts include unmatched cases. Duplicate IDs, tied event times, ambiguous
corrections, missing pages, changing references and inconsistent replays
suppress the calculation. Only the authorized owner's completed page lookups
supply the cohort and events. The lookup contract is shown in
[the workbench](benchmark/workbench.ts). It supports up to 1,024 rows per
source, 512 KiB of combined lookup text and four configured joins.

The calculation describes an association. Ranking, causal interpretation
and the final answer still belong to the agent. A user relay under the
configured header must include `baseRefs`, `evidenceRef` and `auditRows`.
Its result is conditional on that input. No relay grants authority to write
a decision or certify evidence. When the owner records a decision, ALG can
save bounded conditional counts and source digests under its existing journal.
After compaction it checks the current session, owner, procedure approval,
runtime, policy, decision revision and any newer reads before reuse.
A different correction retires the prior snapshot even when the decision
revision is unchanged. A cut that predates the saved correction cannot restore it.

Preview.23 adds optional `readOnlyScreen.paired` for matched intervention
studies. The [research policy](benchmark/verified-research.ts) shows the
column mapping. The relay must also supply `auditTotalRows`, `monitorRows`,
`monitorTotalRows` and a distinct `monitorEvidenceRef`. The host should
derive both totals from complete reads. A user can supply consistent numbers
for an incomplete extract, so these checks alone cannot certify provenance.

The calculation groups observations by the configured group and factor.
Each block requires exactly one baseline and one intervention on distinct
units. Controls must match, all required flags must be true, and the measured
offset must move from positive to zero. Counts must be nonnegative integers.
A block is the independent experimental unit. Sample labels are local to
that block. Before enabling this policy, establish from the study design
that two block IDs cannot represent repeated measurements of the same
physical pair. Reassigning IDs does not create independent observations.
A bad block suppresses the entire projection. The aggregate reports reductions,
increases and ties for at most 16 comparisons and 1,024 rows. Its one-sided
sign test sums the fair-coin probabilities of at least the observed number of
reductions among non-ties. All ties give p = 1. The procedure must specify
when the test applies, any correction for multiple comparisons and what
conclusion the experiment supports. ALG supplies no ranking or verdict.
The existing 4,096-character projection cap includes these statistics.

With an approved `readOnlyScreen` and the graph loop off, the default path shows
the current decision revision in the owner's tool schema. Paired screens with
`nativeChecker` use the evidence index described below. To save a research
question, call `set_next_measurement` with that `expected_decision_revision`
and a `next_action`. Revision zero allows the first question and investigation
to be published together. A successful receipt includes the recorded action
and its revision. It confirms persistence only. The question remains unverified.
If the call conflicts or its acknowledgement is lost, read `status` before
deciding whether another write is needed.

The first direct write cannot cite sources or assert a report decision.
Use `create` and `status` for a new investigation that needs source receipts.
Existing evidence checks, graph-loop and job workflows still apply.

An existing native `childAudit` can opt into `"response": "references"`.
The checker returns a single source citation of this form.

```json
{"sources":[{"source":"audit","evidenceRef":"observed-reference","totalRows":8}]}
```

The configured child must still read the complete source. ALG checks its
native lookup, exact citation, coverage, child identity and live permissions.
The default row-returning contract is unchanged. The paired research harness
uses the same citation validation for two independent sources and reconstructs
their rows from the checker's own completed calls. Both arms receive those
rows only after validation. A bare reference in prose cannot satisfy the gate.

### Deliver a paired check on the native wake

Preview.25 can use the notification that OpenCode already sends to a parent
when a checker finishes. For an approved paired screen with the graph loop
off, add a `nativeChecker` object inside `readOnlyScreen` like this one.

```json
{
  "agent": "research-checker",
  "tool": "audit_lookup_pages",
  "audit": "clock-audit",
  "monitor": "monitor"
}
```

To test the preview.27 graph composition, keep the same paired-screen
prerequisites, set `graphLoop: true` and add `"graphReview": true` inside
`nativeChecker`. Omit `turnRouting` for this configuration. The owner may
link `review` on `set_next_measurement` using the supplied `proof` and a
`disposition` of `revise`, `reject` or `unresolved`. A checker can supply
`challenge` alongside its sources with `rationale` and one or two distinct
`evidence` references to verified reads. A plain relay supplies rows only.
Linking a response records the owner's decision. It confers no approval.

Enable this only for two complete sources whose **rows may be shared with
the owner**. Keep the native lookup tool exclusive to the checker. Its
subagent role needs explicit grants for that action and `tool.use`. The
owner still needs the configured read-only screen tool. The sources use
the page contract above and the checker returns both citations in one
`sources` array. The notification text supplies no evidence.

After completing the owner reads and recording a next step, create one
child of that owner. Set `metadata.algScreen` on the child to an object
with `checkpoint` (the successful write's tool call ID), `revision` (its
`decision_revision`) and `baseRefs` (the owner's complete source references).
The [research driver](benchmark/driver.ts) shows the call. Allow the host
to wake the parent and wait for that turn to finish. Do not submit a
second correction prompt. Without this option the explicit relay remains
available.

ALG checks parent, project, role, timing, grants, prior checkpoint, pages
and citations. It attaches the configured correction header and evidence
to the request at the notice. Only the owner can record a revised decision.
The screen journal keeps counts, digests and a child locator. After a cut
it reopens the original child under current permissions and matches the
evidence digest before restoring the data. It omits the original instruction
on recovery. A missing child or a second, failed or inconsistent notice
cannot supply a verified correction. This mode handles one checker per
active evidence window. It does not merge competing investigations.

### Keep the paired owner context stable

Starting in preview.26, the paired native path keeps the revision out of
the tool schema. Use zero before opening, then use `decision_revision`
from the current ALG evidence index. The index is a request-local hint.
The ledger checks the expected revision on every write. On a conflict or
an uncertain acknowledgement, read `status` before deciding what to do.

The first complete grouped counts follow the tool results when the
investigation is still unopened. A verified correction stays attached to
the native notice. ALG rechecks the procedure and source permissions on
each request. It keeps the durable owner brief and the compaction journal.

Open the investigation before calling `record_finding`. A finding can
describe missing evidence. The tool adds source and finding selectors
when it observes records to address. Page citations alone do not qualify
as report receipts. `render_report` becomes available with a receipt-bound
decision, subject to the usual evidence and approval checks.

### Isolated retention check

```sh
bun packages/v2-preview/benchmark/verified-retention.ts --host /path/to/opencode --package /path/to/bundle --out /path/to/new-retention.json
```

This scripted local test records a provisional measurement and a corrected
decision against two checked sources. It verifies both readbacks before a
manual compaction and host restart. The first resumed request must contain
only the corrected measurement in ALG's own user-role projection. A copy in
the prompt, summary, history or a tool result disqualifies the observation.
A separate status call rechecks durable storage and the original citations.
A missing baseline leaves retention unmeasured. This test uses no paid model
calls and cannot establish that a live model will act on the correction.

### Background compaction and independent research

Run the same installed OpenCode 2.3.2 binary and the same synthetic investigation
for each arm, with a fresh output filename:

```sh
bun packages/v2-preview/benchmark/run.ts --host /path/to/opencode --package /path/to/bundle --out /path/to/pair.json
```

The research CLI registers a clean Build control and an Orchestrator with ALG.
It verifies each root's agent, project, model and parent before prompting and
checks the Build project for plugin absence. ALG uses its default owner.
The scoped-reference-v3 protocol uses read-only evidence access for both
agents. No job adapter is configured. Both receive the same skill, tools and
checker contract. ALG computes grouped screens from the owner's reads
and paired statistics conditional on the relayed measurements. Both agents
receive the complete report contract again with the revision prompt.
The grader derives expected results independently from the raw fixture and
checks both the submitted citations and resolved rows. Inspect `measured`,
`correctness`, `groupedCounts`, `overlap` and `qualified` separately.
The `details` in each score separate counts, citations, verdict and paired
statistics. A correct verdict with incorrect denominators still fails.
Both root answers in each arm must match the observed provider response.
A measured comparison can include incorrect answers. Qualification also
requires both agents to solve the case, exact decision recovery, the
specified background ordering and correctly isolated count delivery.

Use `--reasoning-only` for a separate baseline (`scoped-reasoning-v1`).
It omits pressure and disables automatic compaction while retaining the
same checkpoint turns, evidence, checker, prompts and grading. A summary,
missing session trace or recorded compaction in either session invalidates
the comparison. Inspect `measured` for an observable pair and `correctness`
for each arm. `reasoningQualified` additionally requires both science
checks, exact count delivery and a durable corrected ALG decision.
The race fields `qualified` and `raceQualified` stay false in this mode.
It uses the same native limits as `--long-session`. Choose one switch.
For a matched pressure comparison use `--long-session` with the same
context, case and model. The default pressure budgets differ. The CLI
exits successfully only when the selected protocol qualifies, including
zero observed returns to a superseded root. A failure still writes the
comparison when both arms were measurable.
Compare correctness before interpreting a failure after compaction as loss.
See the [preview.23 Linux comparison](evidence/paired-reasoning-preview23.md)
for the measured Terra and Sol results, the near miss and checkpoint overhead.
The [preview.24 checkpoint comparison](evidence/checkpoint-preview24.md)
uses the same research workloads. In the new receipts, `decision.checkpointRequests`
groups root request IDs by first checkpoint, intervening work and visible
correction. The intervening requests count toward the total.
`checkpointToolOutcomes` and `correctedToolOutcomes` track calls on the
two requested turns. The independent readback still checks what persisted.
The [preview.25 handoff comparison](evidence/native-handoff-preview25.md)
uses the native wake for ALG and the explicit relay for stock Build.
The grader reconstructs the handoff separately from the checker transcript
and compares it to the evidence on the actual checkpoint requests. Check
`handoff.handoffVerified` on the ALG arm alongside the answer, grouped
counts, checker coverage and decision readback.
The [preview.26 context comparison](evidence/context-preview26.md)
separates repeated request content from provider-reported cached tokens.

Preview.22 matches the digest of the exact count block on the answer-producing
request against an independent calculation. Missing or duplicate blocks,
a stale screen, an empty investigation action list or an answer digest
mismatch cannot qualify. Earlier receipts lack these digests. A provider
limit can interrupt a turn, so check the host's root and checker compaction
statuses separately from the final answer and timing witness.
The native observer arms its hold at the pressure turn. Earlier summaries
pass through. If no concurrent answer is observed, the harness releases the
summary immediately after that probe. A 30-second ceiling also releases a
held native summary. Late corrections are checked against their own turn
before queuing another prompt and receive no credit for the held interval.
The default transport is scripted. Its purpose is to qualify the apparatus:
the actual host, tool calls, correctly joined data, independent evidence,
compaction ordering and retained decisions. Only an actual-model comparison
can measure whether the model makes better decisions with ALG. Use
`--help` for the explicit model and context settings. Keep the same case,
provider, model and evidence access in both arms. Include the near-miss case
in evaluations: a chamber association by itself cannot establish a cause.

Use `--variant negative --order alg-first` to exercise that held-out case and
reverse the arm order. For a single live pair, append
`--native-model openai/gpt-6-luna --allow-model-calls` to the command above.
Both arms use the selected model through the host's native OpenAI OAuth
integration. The runner stages an access-only copy of the existing login in
the operating system's temporary directory and removes it after the trial.
The default login source is the OpenCode data directory's `auth.json`;
`--auth-file` can select an existing OpenCode OAuth file.

For an OpenCode 2 login stored by the native host, use a private pipe in Bash.
Use trusted local binaries. The left side emits credentials and must never
be run by itself, redirected into a file, or logged. The research runner
selects one active OpenAI account and imports only its access credential
and required method metadata into each temporary profile.

```bash
set -o pipefail
opencode auth export openai --standalone | \
  bun packages/v2-preview/benchmark/run.ts --host "$(command -v opencode)" \
    --package /path/to/bundle --out /path/to/new-pair.json \
    --native-model openai/gpt-6-luna --allow-model-calls --auth-stdin
```

On WSL, confirm `command -v opencode` selects the native 2.3.2 binary before
running the pair. The Windows npm launcher can appear on Bash's inherited PATH.

By default the observer permits at most 24 requests per arm and records provider-reported
usage. It reserves 1,024 output tokens per outstanding request against a
12,000-output-token per-arm threshold. OpenCode's OAuth transport reports
usage after generation, so an in-flight response can exceed its reservation.
The receipt records incomplete usage and missing race evidence explicitly.

For a separate live follow-up, `--long-session` uses a 32,768-token context
by default. Both arms receive the same limits of 40 requests, 3 MiB of
aggregate request data and 2,048 output tokens per reservation. The five-minute
and 12,000-output-token limits per arm remain in effect. The observer counts
compactions of the bound checker against these limits. Only a root summary
can satisfy the background-compaction test. The case, answer key, evidence
parity checks and scoring rules are unchanged. Compare arms within a profile
and retain incomplete trials separately.
Compare observed correctness independently of native skill activation, ledger
readback, and the automatic-compaction checks.

The [Code Mode example](code-mode.md) shows how to reduce a bounded MCP batch
inside the native host and return a cited aggregate.
