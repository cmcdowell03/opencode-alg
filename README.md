# opencode-alg

ALG gives an OpenCode 2 agent a team. The owner, Orchestrator, splits work
into tasks and hands them to specialist sub-agents, each in its own session.
An independent checker verifies their results. The owner reads a short digest
instead of every worker's transcript, so its own context lasts longer.

ALG runs on stable OpenCode 2.x from 2.3.0. The V1 plugin for OpenCode 1.x is
[legacy](#v1-for-opencode-1x-legacy).

## Install or update

On Linux, one command installs ALG or updates an existing installation from
this folder. Agents follow [AGENTS.md](AGENTS.md), so "look at the repo and
update the plugin" is enough of an instruction.

```bash
bash "/path/to/opencode-alg/scripts/install-v2.sh"
```

It works without a network. Stable OpenCode 2.x from 2.3.0 and Python 3.8
are sufficient. The command keeps existing settings, adds missing parts,
checks the result with OpenCode before writing and prints what is on, off
or blocked. Then restart OpenCode and start a new session. See [offline
deployment and live worker progress](packages/v2-preview/README.md#linux-install-and-update).

The plugin also runs on Windows, but the command does not yet. There, register
the verified package in `packages/v2-preview/offline` by hand, as described
under [Build a portable plugin](packages/v2-preview/README.md#build-a-portable-plugin).

## What it does

- **Team** (`alg_team`): up to 16 tasks a run, with dependencies, fan-out over
  items or record ranges cut to a size measured in earlier runs, totals added
  by the plugin, independent checks that send failed work back, retries, and
  resumption after a restart. Progress shows in OpenCode's own sub-agent view.
  See the [team design](docs/v2-team-design.md).
- **Learning:** specialists propose field notes for later runs. By default
  the owner decides which to adopt; stricter settings adopt a note only when
  independent work corroborates it or checked trials show it helps.
- **Investigations** (`alg_investigation`): a read-only ledger of sources and
  findings that the owner recovers after compaction. See [investigating
  existing records](packages/v2-preview/README.md#investigate-existing-records).
- **Building software** (opt-in, new): workers that edit files, test commands
  that ALG runs itself to decide whether work passed, and a project plan of
  milestones that outlives the session. See [build software over many
  sessions](packages/v2-preview/README.md#build-software-over-many-sessions).
  It has not yet been compared with Build on real models.

**Measured against Build:** on a counting task of 240 to 1,440 records, the
team kept its largest request at 9% to 11% of the context window with Terra
and Sol, and all six answers were exact. Build was exact in two of those six
cells. In the smallest Sol cell, where Build was still exact, the team took
1.8 times as long and 2.3 times the uncached input. Each cell is a single
run. See the [scale curve](packages/v2-preview/benchmark/scale-curve.md).

## V1 for OpenCode 1.x (legacy)

V1 is the earlier plugin at the root of this repository, built around a graph
executor (`alg_plan`, `alg_run`). It cannot load in OpenCode 2. It receives
fixes only, no new features. Machines that still run OpenCode 1.x use it;
[AGENTS.md](AGENTS.md) sends an agent to the [V1 runbook](docs/agent-install-upgrade-runbook.md)
there. What follows describes V1.

### V1 documents

V1 implementation roadmap: [workspace readiness, durable investigations and portable deployment](docs/alg-v1-design-index.md). Linux/Bash and Windows/PowerShell acceptance run locally; no GitHub runners.

New opt-in [environment-aware session memory](docs/session-memory.md) restores exact
procedures after compaction, with bounded context and scoped repeat-work guards.

What ALG adds to each model call is sized as a share of that model's context
window; see [context budget](docs/context-budget.md).

The separate, default-off [environment memory engine](docs/environment-memory.md)
stores reviewed, scoped environment facts in local SQLite and supports immutable
snapshot/journal replication. It performs no automatic discovery and adds no tool
IDs; the existing read-only memory tools expose its bounded results when enabled.

Draft architecture: [durable operational context and execution](docs/skill-knowledge-graph-design.md)
connects work, environment knowledge, skills, authority, effects and verification
across compaction and restart. Four component contracts cover
[execution and recovery](docs/execution-recovery-contract.md),
[knowledge and environment](docs/knowledge-environment-contract.md),
[context and decisions](docs/context-decision-contract.md), and
[coordination and improvement](docs/coordination-improvement-contract.md).
Reconciled [OpenCode V2](docs/opencode-v2-design.md) and
[incident watcher](docs/incident-watcher-design.md) drafts use these shared
contracts. Delivery increments and local acceptance gates are proposals, not
implemented capabilities.

The root package targets OpenCode V1. The isolated [V2 investigation preview](packages/v2-preview/README.md)
has its own runtime and local tests. Its proposed [learning design](docs/v2-learning-design.md)
and [implementation plan](docs/v2-learning-implementation-plan.md) start with
[broader benchmarks](packages/v2-preview/benchmark/generalization-protocol.md).
V2 does not gate V1 delivery.

The proposed [first V1 phase](docs/skill-knowledge-graph-design.md#first-v1-implementation-phase)
focuses on restoring already-approved, exact-revision skills and prerequisites
through compaction/restart, with bounded context and visible gaps. Proactive routing
follows separately; broader environment knowledge, recovery hardening, coordination
and optional learning remain in the umbrella roadmap. This is a plan, not a claim
that the new phase is implemented.

Optional capabilities: [policy-bounded DuckDB developer query plane](docs/duckdb-query-plane.md). It is project-local, separately prepared, disabled by default, and is not an ALG core tool.

New explicit workflows: [experience records, troubleshooting, paired skill evaluation, and pinned local data science](docs/experience-and-data-science.md); [synthetic connector preparation](docs/connectors.md). These are default-off and do not imply live deployment validation.

Installing or upgrading on a machine that already has ALG state: follow the [agent install and upgrade runbook](docs/agent-install-upgrade-runbook.md).

For ZIP-based or disconnected deployments, use the [air-gapped deployment guide](docs/air-gapped-deployment.md). The [worker output failure assessment](docs/run-failure-remediation.md) explains parsing recovery, strict path boundaries, and the limits of the reported failure rates.

See [implementation status and remaining completion gates](docs/implementation-status.md). Private skill-evolution model calls currently fail closed because the pinned V1 SDK cannot express the required all-tool session permission policy; ordinary ALG execution is unaffected.

**Agents + Loops + Graphs** for OpenCode stable runtimes satisfying the declared `engines.opencode` range (`>=1.18.0 <2.0.0`): a typed DAG executor with durable project state, bounded attempts and payloads, fresh-child checking, model snapshots, and audited run ownership.

**Architecture:** [read the design and implementation guide](DESIGN.md).

The SDK/plugin dependency used to compile this package is pinned at `1.18.3`; that dependency pin is not the runtime compatibility floor. Live verification accepts stable OpenCode versions satisfying the declared engine range. The recorded 0.5.11 package acceptance used OpenCode `1.19.5` on Windows and `1.18.35` in native WSL Linux; later candidates require their own qualification.

### 0.5.13 investigation recovery and verification

For long investigations, the orchestrator can preserve the next measurement
with its relevant counterevidence, give a checker scoped access to the original
result, and present an exact confirmation work order for engineer review. See
[investigation usage](docs/v1-investigations.md).

For an exact command requirement, ALG can compare the producer's first recorded
`bash` call and its linked exit status with the original request. A semantic
criterion still goes to a fresh checker. The host also checks declared
deliverables and reconstructs mechanical findings when the run is reloaded.
See the [supported action recipe](docs/v1-action-evidence.md#host-evaluated-command-criterion).

### 0.5.12 checker consistency

The candidate checks structured assessments of host-verifiable action facts
against the original cited records. A contradiction is invalid checker output
and uses the existing bounded checker-only retry; it does not automatically pass
the work or rerun its producer. Semantic judgments and the translation of user
criteria remain the model's responsibility. The [evaluation protocol](docs/v1-evidence-recovery-evaluation.md)
requires a passing real-checker diagnostic before the paired comparison.

The `7a32708` V4 diagnostic failed that admission gate. Contradictory positive
verdicts were correctly rejected, but the checker did not recover within its
allowance. A correct negative verdict separately exceeded the diagnostic's
retrieval recipe. The comparison remains unissued; see the [measured results
and preserved limitations](docs/evidence/checker-consistency-20261113/README.md).

A verified substantive rejection ends review of that submission, including on
resume. An explicit graph feedback route can repair the producer before fresh
review. Output-contract failures and evidence uncertainty can retry the checker
within the existing shared attempt budget; they do not reset that budget.

Legacy runs remain readable. New submission-pin fields and mechanical assessments
require a 0.5.12 reader; do not downgrade after writing them. Recorded diagnostic failures and historical
comparison scores remain unchanged. Package acceptance and semantic task success
are separate gates.

### 0.5.6 archive recovery

Archive recovery repairs checker lookup of original attempts and preserves cancellation causes during evidence collection. Large receipt-bearing histories use compact archive rows backed by verified immutable details; compact archives require a 0.5.6 or newer reader, while older histories remain readable. Do not downgrade an installation after it writes these archives. See the [V1 reliability and comparison plan](docs/v1-reliability-and-build-comparison-plan.md). Historical hosted cohorts retain their own tested identities and scores.

### 0.5.5 recovery and evidence

The 0.5.5 candidate implements repairs identified by the [V1 benchmark failure analysis](docs/v1-benchmark-failure-analysis.md). Local Windows/Linux regressions and headless compaction/restart checks pass; the separate hosted Terra follow-up still exposes usage limits and incorrect task/template choices. Historical results retain their tested versions. See [current V1 status](docs/v1-implementation-status.md) for qualification boundaries.

New plans require a typed `task_contract` and nonempty original `criteria`. Declare the work kind, discovery need, phase, deliverable destinations and producers, fresh checker, required command evidence, and protected paths. With no explicit template, known project changes select `coding-compact` (implement → fresh checker, four total attempts), changes needing discovery select `coding-diamond`, and read-only work selects `research-diamond`. An incompatible explicit graph fails before child work. A successful live plan is followed by bounded `alg_run` when the user requested work or an artifact. Plan-only/dry-run requests and completed runs retain their stop behavior.

Admission records the planner's declaration; it does not certify that the declaration captures everything the user meant. Project-file producers need known effective host edit permission, and required native command execution needs known bash permission. Ask, denied, scoped or unavailable capability information blocks admission pending resolution; ALG never grants permission. Existing runs without a contract remain readable and resumable as `legacy-unqualified`.

For example, a known-scope file task can use the following contract alongside its goal and original criteria:

```json
{"version":1,"kind":"project_change","discovery":"not_required","phase":"complete","deliverables":[{"destination":"project_file","path":"src/result.ts","producer_node":"implement"}],"verification":{"checker_node":"check","execution":"none"},"preserve_paths":[]}
```

Use `execution="host_command"` or `"shell_gate"` with `execution_node` when the user requires execution evidence. The host verifies file presence/digests and observed successful commands before checking; the checker still assesses command relevance and correctness. Preparation work uses `phase="preparation"` and its own bounded deliverables. Criteria, contract hashes and checker evidence references survive persistence and context reconstruction.

If the user requires specific existing files to stay unchanged, pass `preserve_paths` to `alg_plan`, alongside the original criterion. For example, `preserve_paths=["test/wafer-count.test.cjs"]` requests snapshots of that existing project-relative file on the first implementer. The optional list accepts 1–8 distinct normalized paths, at most 512 characters each; live snapshot capture requires contained regular files of at most 1 MiB each. The original before hashes remain the basis across retries. Planning validates paths but captures no evidence, and snapshots neither scan the whole workspace nor prove that tests ran. Researcher suggestions and verification methods remain separate from original user requirements.

For reachable live shell gates, ALG prepares the Windows helper before spending model attempts and retains bounded compiler diagnostics. A later setup failure remains an aggregate `gate_failure` with diagnostic `setup_failed`; the requested command did not launch. Repair the environment, then explicitly resume the existing run. Gate-only recovery requires matching saved output, gate/cwd and bounded declared-file digests and spends an ordinary attempt slot. Changed or unavailable bases fail closed; limits are not reset.

Checker inputs can now include bounded host receipts for native child `bash` execution, ALG shell gates and explicit file preservation. Missing exit metadata and unavailable/truncated evidence remain visible. A completed tool call, passing command or unchanged file does not prove semantic truth or that the tests adequately cover the user criteria. These are V1 changes; real air-gapped service qualification and new offline-package acceptance remain separate, unresolved work.

### Tools

| Tool | Purpose |
|---|---|
| `alg_templates` | List built-in graph templates |
| `alg_models` | View, set, or clear strict project model + effort snapshot sources |
| `alg_criteria` | Update/lock criteria on an already planned run; normally pass criteria to `alg_plan` |
| `alg_plan` | Validate and persist a DAG without executing it; compact by default |
| `alg_run` | Synchronously execute ready-set waves under an exclusive run lease |
| `alg_status` | Compactly inspect an owned run or list runs owned by this session |
| `alg_resume` | Synchronously resume an incomplete owned run without resetting attempts |
| `alg_artifact` | Return bounded artifact metadata/preview, or explicit full content |
| `alg_transfer` | Auditably transfer a run to another OpenCode session |
| `alg_skill_evolution_status` | Inspect opt-in skill-evolution configuration, recovery, ledger, and candidates |
| `alg_skill_evolution_audit` | Idempotently enqueue a manual audit of an eligible completed assistant message |
| `alg_skill_evolution_historical` | Preview and explicitly run bounded immutable V1 retrospective snapshots |
| `alg_skill_evolution_review` | Explicitly reject or restore a candidate without bypassing checker provenance |
| `alg_skill_evolution_promote` | Explicitly publish one validated skill candidate after confirmation |
| `alg_skill_evolution_rollback` | Explicitly restore a promoted replacement from its verified backup |

These are the 15 base public server tool IDs, in registration order. The six
`alg_skill_evolution_*` tools are always registered so configuration and status
remain inspectable, but skill evolution is disabled by default and its audit or
mutation operations fail closed until explicitly enabled.

Five session-memory tools are also registered, bringing the full public tool
registry to 20 IDs: `alg_context_status`, `alg_memory_search`, `alg_memory_read`,
`alg_memory_propose`, and `alg_skill`. See the [session-memory workflow](docs/session-memory.md)
for delegated approval and loading. Environment memory expands the existing
read-only search, read, and status results rather than adding tools.

Historical review has a second, independent opt-in:
`{"skillEvolution":{"enabled":true,"allowBuiltinToolMap":true,"historical":{"enabled":true}}}`. Merely
enabling live skill evolution does not enable discovery, preview, run, or resume.
Historical preview also requires explicit `researcher` and `checker` provider/model
resolutions; unresolved SDK defaults fail before session reads or model calls.

State is project-local:

```text
.opencode/runs/<run_id>/
  criteria.md
  graph.json
  progress.json            # authoritative bounded/projected run state (<5 MiB)
  progress.json.bak        # most recent write backup
  artifacts/<node>.json    # latest-node compatibility mirror
  artifacts/<node>-attempt-<n>.json                 # compatibility mirror
  artifacts/<node>-output-<sha256>.json             # immutable referenced output
  artifacts/<node>-attempt-<n>-output-<sha256>.json # immutable referenced output
  checks/<checker>-attempt-<n>.json
  history/<node>-attempt-<n>-detail-<sha256>.json
  history/<node>-attempts-<sha256>.json
  history/<node>-failures-<sha256>.json
  history/filesystem-root-authorizations-<sha256>.json
  sessions/<node>-a<n>.json
.opencode/runs/_owners/<sha256-session-id>.json  # bounded derived TUI projection
```

`progress.json` remains the authoritative run state and is validated against a 5 MiB store ceiling with 256 KiB write headroom. Complete typed outputs and full attempt/failure details use run-contained, full-SHA-256 content-addressed sidecars. A save derives the projection, exclusively publishes and integrity-checks every new immutable object, prepares fixed convenience mirrors, then replaces `progress.json`; garbage-collection evaluation runs only afterward. A process-observed failure before that replacement leaves current progress and every sidecar reachable from it byte-identical. Progress publication stages the prior current separately, replaces authoritative current first, and only then rotates that staged prior current into `progress.json.bak`: failure of the current rename preserves both prior files exactly, while post-commit backup maintenance failure preserves the new current and prior backup and is not misreported as a failed commit. Post-commit GC is also non-authoritative: containment, directory-read, realpath, permission, or candidate-evaluation errors retain files and cannot turn an already committed save into a reported failure. The rolling backup remains a supported recovery manifest, so bounded GC recursively proves reachability from both current and backup progress and leaves unknown files alone. The current implementation conservatively defers physical deletion because there is no durable ownership ledger that can distinguish an orphaned ALG-shaped name from a user-created file; reachability failure also defers GC. Fixed graph/criteria/current-artifact/check/history files are non-authoritative mirrors; partial mirror writes are repaired from progress on a later load, and paths still reachable from a legacy current/backup manifest are never reused as mirrors.

Mutable caller `RunState` is a plugin-produced plain-data contract. Persistence first traverses ordinary objects/arrays through own data-property descriptors, never getters, and rejects accessors, custom prototypes, cycles, enumerable symbol data, and cross-path reuse of independently synchronized run/node/attempt identities. Sharing below those mutable synchronization roots, such as one output value referenced by its node and latest attempt, is deliberately treated as read-only input. After the descriptor snapshot, Node-compatible `node:util` `types.isProxy` explicitly rejects every captured Proxy; descriptor post-validation detects stateful trap mutation. `structuredClone` runs only on the materialized plain snapshot to prove cloneability and provide detached data isolation—it is not the Proxy detector. All of this occurs before candidate preparation, locks, or writes. Copyback precomputes and invariant-checks every delete/set/define operation immediately before authoritative replacement, including caller attempt identities that become archived. Writable non-configurable canonical data may receive its exact assignment; non-writable canonical data must already be exact. Configurable extras are removed, non-configurable extras/accessors/incompatible fixed values fail precommit, and ordinary supported state performs no inspection or caller callback after the commit boundary.

Persisted immutable failure, attempt-detail, attempt-history, output, and root-authorization strings are parsed without trimming: canonical values load unchanged, while padded failure text, paths, IDs, sessions, operations, and timestamps fail rather than being normalized after their hash check. Full attempt-detail documents reject every projection-only reference, commitment, and omission field. Archived attempt references carry exact passed/schema-invalid/SDK-error/gate-failure/substantive-rejection/incomplete/legacy-unknown and feedback-route counts. Compact routing summaries combine those counts with the visible tail exactly once; legacy archive references without counts remain readable but explicitly report unknown archived outcomes/routes.

Progress stores integrity-bound paths, SHA-256 hashes, logical/immutable byte sizes, exact history counts, and truthful omission/truncation metadata. Every newly projected attempt and node failure list also carries a separate canonical complete-list SHA-256/count commitment, so repointing a valid same-node detail/failure reference to same-prefix/count but different omitted content fails precisely. Legacy projections without commitments remain readable, are reported as weaker compatibility verification in run/status responses, and gain commitments on their next save. Existing immutable objects are reused only after size/hash verification; a mismatch fails closed rather than overwriting the path. Older inline schema-v2 outputs and legacy fixed-path references still load. Before every successful later save—including transfer-only saves—ALG verifies and recursively materializes every retained legacy reference tree, publishes immutable output/detail children before immutable attempt/authorization archives, and only then advances progress. Fixed objects needed by current or backup recovery remain untouched, and both old and new manifests continue to hydrate. Missing, altered, projection-inconsistent, wrong-kind, cross-owner/run/node, or escaping referenced sidecars fail safely and visibly without quarantining otherwise structurally valid progress. These publication steps use fsynced temporary files plus same-directory link/rename operations, but they do not claim filesystem or power-loss guarantees beyond the host filesystem's implementation. The owner projection is a separate non-authoritative, atomically replaced index capped at 64 entries and 32 KiB per parent session; run create/save/transfer refreshes it under an owner-specific mutex. If an older project has no owner projection, `/alg-runs` emits a warning and performs a bounded fallback through server-limited public file searches that favor today/yesterday's timestamped run IDs, validate exact progress paths, and read at most 64 progress files.

**Integrity threat model:** SHA-256 references and independent counts provide content-integrity, collision/staleness/partial-write detection, and fail-closed hydration under accidental corruption or uncoordinated mutation. They do not provide authenticity against a principal able to coherently rewrite authoritative `progress.json` manifests, every referenced object, and all hashes/counts. Authenticity against that adversary would require an external trusted signing key or append-only ledger; that is out of scope. ALG therefore makes no tamper-proof or cryptographic-authenticity claim.

Each live node attempt gets a fresh OpenCode child session. ALG does not explicitly forward worker transcripts to a checker: its prompt payload contains bounded criteria plus bounded claimed output. This is history separation, not a sandbox—OpenCode SDK behavior, configured project/system instructions, tools, and filesystem context still apply. Full child transcripts remain in OpenCode's database.

### Install

#### Versioned manager (protocol v0.2.0)

The opt-in manager resolves exact stable Git tags into immutable side-by-side
generations, keeps its strict receipt outside every release, and transactionally
switches both server and TUI registrations. Package v0.4.1 deliberately retains
manager/receipt protocol version `0.2.0`. Install the current package from a
clean checkout of tag `v0.4.1`:

```powershell
# Fresh install, or use the update line instead from an older managed generation.
.\scripts\alg.ps1 install --source C:\reviewed\opencode-alg --tag v0.4.1
.\scripts\alg.ps1 update --tag v0.4.1
.\scripts\alg.ps1 doctor
.\scripts\alg.ps1 rollback
```

```sh
# Fresh install, or use the update line instead from an older managed generation.
./scripts/alg.sh install --source /reviewed/opencode-alg --tag v0.4.1
./scripts/alg.sh update --tag v0.4.1
./scripts/alg.sh doctor
./scripts/alg.sh rollback
```

On a second machine, clone a clean tag first, then install from that checkout:

```sh
git clone https://github.com/cmcdowell03/opencode-alg.git
cd opencode-alg
git checkout v0.4.1
./scripts/alg.sh install --source "$PWD" --tag v0.4.1
```

Quit and restart OpenCode. A plain string plugin registration keeps skill evolution, Excel, and DuckDB off. Enable them explicitly after install; see below.

The default roots are `<config>/.opencode-alg/` for receipt/lock/journals and
`<config>/plugins/opencode-alg/releases/<version>-<commit12>/package` for packages.
The generation directory and its `package` child are reserved by exclusive
`mkdir`. A bounded snapshot of same-filesystem staging is materialized below
`package` with exclusive directories, create-if-absent hard links for regular
files, and only contained safe symlinks. Modes and every created identity are
recorded. Validation runs with optional Git index locking disabled; staging is
removed only after a complete identity-bound tree preflight. Failure removes
only unchanged manager-created entries bottom-up. Foreign additions or
replacements preserve the reservation and fail closed. An occupied reservation
is validated for exact reuse or preserved and rejected, never rename-replaced.
Configs point directly at a retained package root; there is no mutable current
pointer and no automatic release deletion. Update never pulls, resets, or
installs dependencies in the active package. Receipts bind a bounded same-install
production `node_modules` byte/path/mode/link identity in addition to the lock
digest; reuse, doctor, rollback, and activation reject drift or link escape. This
is not a cross-machine digest or npm-registry authenticity claim. See [the upgrade and recovery
guide](docs/upgrades.md) for all flags, agent policy, rollback compatibility,
doctor, dry-run, and transaction boundaries.

Transactions bind receipt publication to the exact raw receipt bytes (or
absence) used during planning. Every changed config/agent is first prepared in
its own directory; expected old bytes are exclusively hard-linked to an exact
transaction claim, identity-checked, and only then unlinked before prepared bytes
are hard-linked create-if-absent. Deletes retain the old claim through receipt
finalization. Occupied public/claim paths and third states are never overwritten
or manager-deleted, and recovery uses the same identity-bound protocol. Before
live writes the manager probes the required same-directory hard-link primitive
inside an exclusive private directory. Receipt publication journals a verified claim of the
old receipt by exclusively hard-linking it to a transaction-exact claim path,
records its file identity in a `receipt-linked` phase, rechecks bytes/identity,
and only then removes the public old name. It links a prepared receipt only into
an absent path; occupied, ambiguous, or third-party state is preserved for repair
rather than overwritten or deleted. Backup/claim/prepared paths derive exactly
from the journal transaction ID. Restart acknowledgement uses the same
receipt-only journal. Receipt and journal agent keys/paths are limited to the five bundled direct
filenames. An exact-looking `mcp.alg_excel` entry is not adopted unless the
active receipt already owns that exact managed configuration.

Manager journals are immutable create-only data/anchor hard-link pairs. Every
phase or learned claim identity appends a numbered revision bound to the prior
revision hash; updates never rename-overwrite the base. Reads and cleanup require
exact paired bytes plus recorded device/inode identity. Primitive probes run only
inside exclusive identity-recorded private directories. Receipt-after state also
requires the prepared receipt identity, not merely equal bytes.

No portable filesystem API atomically compares device/inode/hash and unlinks a
name. The manager performs the strongest repeated checks available immediately
before unlink, but cannot eliminate a final instruction-window race from an
arbitrary non-cooperating writer. Create-if-absent publication itself never
overwrites an occupied name; detected ambiguity preserves bytes and the journal.

#### Opt-in Excel capability pack

Excel is **off by default**. The direct installer is Excel-neutral, and managed
install/update creates no Excel process or `mcp.alg_excel` entry unless the user
explicitly enables the pack (or an update preserves an already enabled receipt):

```powershell
.\scripts\alg.ps1 install --source C:\reviewed\opencode-alg --tag v0.4.1 `
  --enable-capability excel --excel-root C:\work\alg-excel-staged
.\scripts\alg.ps1 update
.\scripts\alg.ps1 update --disable-capability excel
```

```sh
./scripts/alg.sh install --source /reviewed/opencode-alg --tag v0.4.1 \
  --enable-capability excel --excel-root /work/alg-excel-staged
./scripts/alg.sh update
./scripts/alg.sh update --disable-capability excel
```

The pack pins `excel-mcp-server==0.1.8` (upstream release commit
`f51340ecd5778952405044b203d3a2d4c8a46833`) in a complete `uv.lock`. Enable
uses argument-vector `uv sync --frozen --no-dev` in a lock-digest-keyed
environment below the managed install root, runs the wrapper's bounded
`--check`, then transactionally owns only `mcp.alg_excel`. It never uses
unpinned `uvx`; remote MCP transports are disabled and not exposed.

The wrapper accepts only relative, in-root, case-insensitive `.xlsx` workbook
arguments and rejects absolute/traversal/NUL/alternate-stream/non-workbook and
symlink/junction/reparse escapes. This is **MCP workbook path-argument
confinement, not an OS sandbox**: the subprocess retains the ambient permissions
of the OpenCode process. Work on staged copies, never originals:

```sh
python capabilities/excel/workbook.py stage \
  --root /work/alg-excel-staged --source /incoming/source.xlsx \
  --destination jobs/source-copy.xlsx
python capabilities/excel/workbook.py validate \
  --root /work/alg-excel-staged --workbook jobs/source-copy.xlsx
```

`stage` never modifies/deletes its source and requires `--overwrite` before
replacing an existing destination. `validate` is read-only and bounded; it
checks ZIP/OpenXML structure, sheets/dimensions, formulas, obvious dangerous or
external functions, and detectable external relationships. openpyxl stores but
does not calculate formulas, so validation reports calculation freshness as
unverified and never says formulas were recalculated. LibreOffice recalculation
is out of scope for Excel capability pack v0.2.

Use the deterministic validator as the optional shell gate for the built-in
spreadsheet workflow:

```text
alg_plan template="spreadsheet-diamond" goal="Update the staged workbook" \
  shell_gate="python capabilities/excel/workbook.py validate --root /work/alg-excel-staged --workbook jobs/source-copy.xlsx"
```

The template uses only researcher/implementer/checker roles, directs agents to
relative staged `.xlsx` copies through `alg_excel`, and finishes with a fresh
checker. Quit and restart OpenCode after enable, preserved update, disable,
rollback, or uninstall.

#### Compatible direct installer

Put the whole package at any stable location (commonly `~/.config/opencode/plugins/alg`), then run one launcher from the package root:

```powershell
.\scripts\install.ps1
# alternate config root and explicit bundled-agent update:
.\scripts\install.ps1 -ConfigDir D:\sandbox\opencode -UpdateAgents
# Explicit npm selection if the installed Bun cannot complete a frozen install:
.\scripts\install.ps1 -ConfigDir D:\sandbox\opencode -PackageManager npm
```

```sh
./scripts/install.sh
# alternate config root and explicit bundled-agent update:
./scripts/install.sh /tmp/opencode --update-agents
```

The launchers install dependencies only from a present lock: Bun uses `install --frozen-lockfile --ignore-scripts`, while npm uses `ci --ignore-scripts --no-audit --no-fund`; lock mismatch fails and lifecycle scripts never run. They then invoke the same TypeScript installer core. The core registers the **package-root URL** in both `opencode.jsonc` and `tui.json`; OpenCode resolves `./server` and `./tui` from `package.json` separately. Config and agent changes share a full-preflight, prepared-file, hard-link-claim transaction. Planning captures stable bytes plus device/inode (or absence); same-byte replacement before commit is third state and causes zero writes. Existing public names are identity-checked immediately before unlink, publication is create-if-absent, and rollback first validates every public/claim/prepared state. A non-cooperating racer is preserved and causes failure rather than rename-overwrite or unchecked deletion. The direct path remains non-journaled and therefore crash-limited. The TUI module defaults to `{ id, tui }` and the server module defaults to `{ id, server }`—they are never combined.

Manual registration uses the same package-root spec in each file:

```jsonc
// ~/.config/opencode/opencode.jsonc
{ "plugin": ["file:///absolute/path/to/plugins/alg"] }
```

```jsonc
// ~/.config/opencode/tui.json
{ "plugin": ["file:///absolute/path/to/plugins/alg"] }
```

On Windows use `file:///C:/...`, with forward slashes. The installer does **not** add permission grants to `opencode.jsonc`, set `default_agent`, providers, or arbitrary inline agent settings. It does copy missing bundled agent files; those files intentionally contain role-specific permissions, including `bash`/`edit` for orchestrator and implementer. Customized files are skipped unless `-UpdateAgents` / `--update-agents` (or the force alias) is explicit.

**Quit and restart OpenCode after every install, update, uninstall, agent/config edit, or global model save.** Config and plugin modules are loaded at startup.

### Opt-in skill evolution (v0.3.0)

Skill evolution is a project-local candidate workflow, not automatic
self-modification. A plain string plugin registration keeps it disabled. Enable
it only in the **server** `opencode.jsonc` registration by changing that entry to
a plugin tuple; the TUI registration can remain the package-root string:

```jsonc
{
  "plugin": [
    [
      "file:///absolute/path/to/plugins/alg",
      {
        "skillEvolution": {
          "enabled": true,
          "allowBuiltinToolMap": true,
          "mode": "triggered",
          "skillRoots": [".opencode/skills"],
          "minimumTriggerScore": 3,
          "maxEvidenceBytes": 16384,
          "maxBacklog": 32,
          "maxAttempts": 2
        }
      }
    ]
  ]
}
```

The options object is strict; unknown fields fail plugin startup rather than
being ignored. Defaults and accepted bounds are:

| Option | Default | Accepted value |
|---|---:|---|
| `enabled` | `false` | boolean; the only activation switch |
| `allowBuiltinToolMap` | `false` | boolean; V1 testing overlay that disables listed built-ins only. Not deny-all. Required for auditor/checker model calls on the current SDK |
| `mode` | `"triggered"` | `"triggered"` or `"every-turn"` |
| `skipUninformativeAudits` | `true` | boolean; skip auditor model calls for uninformative turns even in `every-turn` |
| `skillRoots` | `[".opencode/skills"]` | 1–8 unique normalized project-relative roots, never the evolution store |
| `auditorAgent` | `"researcher"` | fixed to `"researcher"` in v0.3.0 |
| `checkerAgent` | `"checker"` | fixed to `"checker"` in v0.3.0 |
| `maxEvidenceBytes` | `16384` | 2,048–32,768 bytes |
| `maxCandidateContentBytes` | `65536` | 1,024–65,536 bytes |
| `maxCandidates` | `100` | 1–500 |
| `maxLedgerRecords` | `1024` | 16–4,096; capacity exhaustion fails rather than discarding dedupe records |
| `maxBacklog` | `32` | 1–128; overflow is persisted as a failed record |
| `queueConcurrency` | `1` | fixed to `1` in v0.3.0 |
| `minimumTriggerScore` | `3` | 1–10, used only by automatic `triggered` intake |
| `maxAttempts` | `2` | 1–3 total audit attempts, including interrupted startup recovery and forced retry |

Quit and restart OpenCode after changing the tuple. The manager/direct installer
preserves an existing ALG tuple while replacing its package-root spec; neither
installer enables this option on the user's behalf.

#### Candidate workflow

When enabled, ALG listens only for a successful, non-summary, completed
assistant `message.updated` event. Summary recaps stay ineligible for live
intake; after compact they are historical-only. `alg:` executor children are
excluded from automatic intake. Deleted sessions are persisted and cancel
queued rows. If V1 model calls are blocked (`allowBuiltinToolMap` unset),
intake does not enqueue identities that can only fail; `alg_skill_evolution_audit`
returns the same `tool_permissions` limitation immediately. It durably
deduplicates the exact session/message pair, snapshots bounded redacted
evidence from that assistant and its direct parent user message when still
available, and serializes a per-project queue. Normal message transforms also
capture stable host-supplied envelopes. This is not a host compaction barrier;
missing evidence remains explicit in a durable coverage checkpoint. Process prefers
that snapshot over a later live re-fetch. Live `session.messages` uses a
`100 + 1` overflow check; overflow or a missing target ID is classified
(`overflow` / `compacted_or_unavailable`) rather than treated as truncated
evidence. Evidence includes the bounded SKILL.md catalog so auditors revise
existing managed skills instead of minting duplicates. In `triggered` mode,
evidence below `minimumTriggerScore` becomes `no-change` without a model call.
`every-turn` records every eligible completion; by default it still skips the
auditor model call unless the turn is informative (threshold, unused catalog
skill, loaded-skill inadequacy, or user correction). `applicable_skill_unused`
does not spawn an auditor in `triggered` mode. Private auditor/checker
children are durably registered and recursion-excluded. When skill evolution is
enabled, the server injects only complete matching SKILL.md bodies into system
context. Oversized bodies require a full skill-tool load; an unmatched task
activates no skills. Session-active skill paths/hashes survive restart, and changed
or missing versions produce reload warnings. Compaction receives these references,
not partial instructions. Run state and recovery warnings are reloaded into later
system context independently of the summary. Only ALG's chunks are budgeted;
other plugins' context is preserved. See [session continuity and the knowledge
graph](docs/session-continuity.md) for exact guarantees and next-stage design.

An eligible audit creates a fresh no-tools `researcher` child. `no_change` ends
the record; a memory proposal is retained as a non-promotable candidate; a skill
create/revision proposal receives a second fresh no-tools `checker` child. Only
a strict passing checker verdict produces `validated`. Model output is still
nondeterministic, and prompt/tool restrictions are guardrails rather than an OS
sandbox.

Typical explicit workflow:

```text
# queue the latest eligible completion in this session (or provide both IDs)
alg_skill_evolution_audit
alg_skill_evolution_audit session_id="..." assistant_message_id="..."

# inspect a bounded list, then one candidate with all immutable revisions
alg_skill_evolution_status state="validated" limit=20
alg_skill_evolution_status candidate_id="se-..." detail="full"

# optional human disposition; restore preserves the original checker result
alg_skill_evolution_review candidate_id="se-..." action="reject" reason="..."
alg_skill_evolution_review candidate_id="se-..." action="restore" reason="..."

# explicit publication; true is accepted, but the token is easier to audit
alg_skill_evolution_promote candidate_id="se-..." confirm="PROMOTE:se-..."

# replacement candidates only, and only while the public file still has the promoted hash
alg_skill_evolution_rollback candidate_id="se-..." confirm="ROLLBACK:se-..."
```

#### V1 retrospective initialization

See [historical audit recovery](docs/historical-audit-recovery.md) for bounded retries of known invalid child responses, preservation of committed progress, and the distinction from unresolved calls that cannot safely be replayed.

`alg_skill_evolution_historical` uses only the root V1 client supplied to the
plugin. Discovery makes one `session.list({query:{directory}})` request; V1 has
no list request limit, so transport is not bounded even though call time/count
and the accepted aggregate/projection are. Preview accepts explicit unique
session IDs, validates exact project identity and canonical directory
containment, rejects private children, and performs repeated metadata plus full
message reads. Every message request uses `maxMessagesPerSession + 1`; overflow
is rejected without truncation or a seal. Two consecutive identical ordered
commitments are required within finite rounds. Status/idle is advisory and is
not evidence of permanent termination or process-global inactivity.

Configure and use it as follows:

```text
# 1. Pin the two model-bearing roles. Use provider/model IDs available in your OpenCode runtime.
alg_models agent="researcher" provider_id="openai" model_id="gpt-5"
alg_models agent="checker" provider_id="openai" model_id="gpt-5"

# 2. Register the server plugin as an options tuple, then quit and restart OpenCode.
["file:///absolute/path/to/opencode-alg",{"skillEvolution":{"enabled":true,"allowBuiltinToolMap":true,"historical":{"enabled":true}}}]

# 3. Discover V1 sessions returned for the current project.
alg_skill_evolution_historical request={"action":"discover"}

# 4. Seal selected IDs and review the disclosed budgets. Preview makes no model calls.
alg_skill_evolution_historical request={"action":"preview","session_ids":["ses_..."]}

# 5. Copy plan_id and confirmation exactly from preview, then explicitly run.
alg_skill_evolution_historical request={"action":"run","plan_id":"hist-...","confirmation":"..."}

# 6. Inspect, resume an interrupted confirmed plan, or cancel before its next call.
alg_skill_evolution_historical request={"action":"status","plan_id":"hist-..."}
alg_skill_evolution_historical request={"action":"resume","plan_id":"hist-...","confirmation":"..."}
alg_skill_evolution_historical request={"action":"cancel","plan_id":"hist-..."}
```

The plugin tuple belongs in the server-side OpenCode `plugin` array. Preserve the
TUI registration if it is configured separately. Plugin options and promoted
skills are loaded only at startup, so quit and restart OpenCode after changing
the tuple. Status returns at most 128 checkpoint rows together with exact
`checkpoints_total`, `checkpoints_omitted`, and `checkpoints_truncated` fields.

A successful preview seals the redacted transcript as immutable fragments under
`.opencode/skill-evolution/` and names its guarantee exactly
`v1_bounded_snapshot`. The preview discloses estimated and hard model-call,
input-byte, and time budgets and returns a confirmation bound to exact canonical
plan bytes. Run/resume reject any other confirmation before model calls. Every
fragment is reviewed by a fresh no-tools auditor, immutable outputs are reduced
in ordered bounded form, and any skill proposal receives a fresh checker before
entering the existing candidate validator. Calls and stage outputs use durable
immutable checkpoints. Status, completion, and idempotent resume re-verify the
confirmed plan, every ordered chunk/reduction/checker output, and a final
checkpoint rather than trusting mutable counters or disposition. Before the
first child call, one create-only execution epoch binds the plan to its original
absolute deadline; interruption cannot reset or extend it. Child prompts use
the exact auditor/checker model captured by the immutable plan even if live
configuration changes during child creation. Historical candidate IDs and
durable candidate revisions bind the sealed snapshot/transcript, ordered
fragment outputs, reduction, auditor, and checker, so changed transcript bytes
cannot reuse a predecessor candidate. Cancellation is checked before each next
create/prompt.
Historical work never promotes or deletes a
skill, modifies global configuration, or writes user/global/configured skill
roots. Existing explicit promotion remains required.

V1 repeated reads can detect, but cannot prevent, concurrent mutation. Thus
`unstable`, `overflow`, `oversized`, `unavailable`, `unsupported`,
`cross_project`, `private_child`, and `cancelled` are explicit dispositions and
must not be read as complete snapshots when no seal exists. Redaction is a
privacy guardrail, not DLP; reviewing old sessions can incur substantial model
cost and expose their redacted contents to configured providers. V2 behavior
and effectiveness benchmarking are explicitly deferred.

Promotion is never automatic. It accepts only a validated skill, rechecks strict
`SKILL.md` frontmatter/content, project-root containment, configured roots,
create absence or replace basis, and immutable checker provenance. Created
skills are never deleted by rollback; v0.3.0 rollback restores only an exact
pre-promotion replacement backup. Memory candidates cannot be promoted.
Promotion, rollback, or startup recovery that mutates a skill file sets
`restart_required`; quit and restart OpenCode before expecting new sessions to
load the resulting skill. Status inspects pending journals without repairing
them.

#### Cost, privacy, and durability limits

- Disabled mode performs no event intake and no auditor/checker model calls.
  Status, review, promote, and rollback themselves make no model calls.
- A qualifying/forced/every-turn audit costs one auditor call; a skill proposal
  costs one additional checker call. Manual audit bypasses the trigger threshold,
  and `force=true` can retry only an existing failed/no-change identity within
  `maxAttempts`. Duplicate events do not normally call a model again, but a crash
  during a running audit may cause one bounded recovery attempt, so model calls
  are not an exactly-once external effect.
- Evidence is bounded, path/credential/obvious-secret redacted, and treats quoted
  content as untrusted data, but this is not a complete DLP or confidentiality
  guarantee. Do not feed secrets into conversations expecting redaction to make
  them safe.
- Project state lives under `.opencode/skill-evolution/`: bounded ledger and
  candidate indexes plus immutable evidence, revision, backup, and transaction
  objects. Local hashes/identities detect drift and partial or stale state; they
  do not authenticate against a principal able to rewrite the project coherently.
- Each runtime's project queue is single-concurrency and bounded; the durable
  begin transition prevents duplicate processing of the same key across runtime
  instances, but distinct records can run in separate OpenCode server processes.
  Audit failures are retained rather than silently retried in a loop. Unresolved transaction or
  third-state/custom drift is preserved and reported by
  `alg_skill_evolution_status`; do not delete its journal or auxiliary files
  until the conflict is understood.

### `/alg-models` TUI workflow

Open the command palette under **ALG → Choose agent models**, or enter `/alg-models`:

1. Choose exactly `explorer`, `researcher`, `implementer`, or `checker`.
2. Review the current global model and effort.
3. Search models exposed by the connected/configured `api.state.provider` catalog. Deprecated models are omitted.
4. Pick a model or **Inherit OpenCode default**. Inherit removes both global role fields.
5. If that runtime model has variants, search a second picker containing **Default model effort** plus only that model's sorted, non-disabled `variants` keys. Models without variants save default effort immediately.

Effort is OpenCode's public `variant` field, not a provider-independent low/medium/high enum. Variant IDs are model-specific exact catalog keys. Selecting an explicit effort uses the official global config PATCH API represented by the package's pinned `1.18.3` SDK/plugin dependency to write `agent.<role>.model` and `agent.<role>.variant` together; model-default effort also uses a model-only PATCH when no role variant currently exists. Because that API deep-merges and cannot delete an optional property, **Default model effort** with an existing variant instead sets the selected model and deletes `variant` in one local JSONC transaction; **Inherit** locally deletes both fields in one transaction. Local edits require the API read's actual response URL to be loopback and exactly one local config source whose role fields exactly match that read. Zero, ambiguous, split, mismatched, URL-less, or non-loopback sources fail closed with server-side editing instructions. Successful edits preserve comments, encoding/BOM, unrelated config, and exact adjacent backups.

### `/alg-runs` child-session workflow

Schema-v1 fixed attempt archives may retain store-compatible fixed nested references at `artifacts/<node>-attempt-<n>.json` and `history/<node>-attempt-<n>.json`. `/alg-runs` accepts those references only under their exact project-relative run/node/attempt/kind paths. It reads the archive only after node selection and reads nested detail/output only after attempt selection through the public SDK file API. Fixed JSON receives finite store-equivalent formatted-read bounds, canonical logical-size checks, strict detail identity/projection checks, and strict agent-output validation. Fixed names do not bind a digest, so the TUI makes no SHA-integrity claim and emits one bounded, invocation-deduplicated weaker-legacy warning. Full-SHA nested references continue to require exact kind/path identity, canonical bytes, raw byte size, and raw/canonical SHA validation.

Graph definitions are parsed before navigation, and graph IDs/agents must match node-state keys/IDs/agents exactly. Every visible and archived attempt row passes the same strict persisted-attempt parser; compatible legacy rows use explicit optional-field compatibility, never a no-output fallback.

Open **ALG → Browse child run sessions** or enter `/alg-runs` from a parent session. The TUI uses OpenCode's public project-relative file APIs, so attached and server-backed TUIs do not assume direct access to the server's disk. Normal discovery directly reads the current parent's bounded owner projection, validates ownership again from each selected `progress.json`, sorts by the authoritative `updated_at` instant, and lists at most the 20 most recent runs. Compact discovery does not read attempt archives until a node is selected. Node rows report total, archived, and inline-visible attempts separately. Selecting an archived node performs one bounded project-relative sidecar read and validates each record through the shared authoritative persisted-attempt parser before deterministically merging archive plus tail without duplicates. Immutable schema-v2 archives receive exact full-SHA path, raw-byte size/hash, owner/run/node/kind/schema/count, and nested-reference checks. Legacy fixed archives—including genuine schema-v1 documents without `kind` or `owner_session_id`—receive exact contained run/node path, bounded read, strict schema and contained run/node identity, canonical logical-size/count, nested-reference checks, and an explicit weaker-integrity warning; their path has no SHA binding. Attempts are exposed in pages of at most 32 plus bounded previous/next controls, so every valid archived child session remains reachable without one oversized dialog. Before route navigation, a selected reference-only attempt output is read on demand through the same public API, bounded and cached for that command invocation, and checked for immutable path/hash/size, strict agent schema, score, outcome, and run/node/attempt identity. Progress/archive/output reads, node/attempt arrays, dialog option counts, and every rendered title/description/ID preview are independently bounded; one bounded warning reports discovery truncation counts. A child session display ID is only a preview. Navigation uses a separately retained exact, untruncated ID and is disabled unless that ID satisfies the SDK/session bound. Missing, corrupt, schema-invalid, or mismatched archives/outputs and unavailable session IDs produce bounded visible toasts without navigation.

ALG continues to create isolated SDK child sessions. `/alg-runs` is a navigator over them and never copies their reasoning into the parent transcript.

#### Live graph progress

While `alg_run` or `alg_resume` executes, each worker attempt appears in the
parent transcript as a native OpenCode subagent card: a spinner and the child's
current tool while it runs, its tool count and duration when it finishes, a
failed state when it fails, and click-through into the child session. Parallel
nodes show as parallel cards and a retry gets its own card. The cards need only
the server plugin.

The cards display saved run state. ALG still creates, runs, validates, and
persists every attempt itself, so a card can never change an outcome. If the
host refuses a card, cards switch off for that tool call and the run continues.
Each card adds one short `task` call to the parent model's history (node,
attempt, agent, and a one-line result), never the worker prompt or the child
transcript; the `alg_run` result remains the source of the validated output.
Set `"subagentCards": "off"` in the plugin options to disable them. Builds
before this option reject it as an unknown key, so remove it before rolling back.

Cancelling the tool call aborts every running child session before the tool
returns. Worker sessions do not receive ALG's own tools, so a worker cannot
start a nested run; the memory tools stay available to workers when session
memory is enabled.

`/alg-live` lists bounded node states, current attempts/retry counts, time
information, and navigation into child sessions for the same runs.
`/alg-runs` remains the full attempt-history browser. Both need the TUI
registration as well as the server plugin. In `/alg-live`, use **↑/↓** to
select a node and **Enter** to open its validated child session.

Progress metadata is published after successful durable saves. Displaying it
does not make model calls or copy child transcripts into the parent context.
Saved state can be loaded after a restart, but a saved `running` label is not
proof of a currently executing worker. The view distinguishes saved/stale state
from unavailable reads and checks ownership before child navigation. Its
**last-saved progress** label is deliberate: this is a refreshing durable-state
view, not verified worker liveness. Attempt time stops at completion or the last
saved observation.

Historical skill-mining chunks are not graph nodes and get neither cards nor
live rows. See
[live-run visibility design and validation](docs/live-run-visibility.md).

Project-scoped selections can be managed directly (use the returned `revision` for optional compare-and-swap):

```text
# complete selection; omit variant for model-default effort
alg_models agent="implementer" provider_id="openai" model_id="gpt-5" variant="high"
# update only effort on that existing project role model
alg_models agent="implementer" variant="medium" revision=1
# preserve the project model but return it to model-default effort
alg_models agent="implementer" clear_variant=true revision=2
# remove the complete project role selection and inherit merged global/default config
alg_models agent="implementer" clear=true revision=3
```

`variant` and `clear_variant` require an existing project role model when used without `provider_id`/`model_id`. A complete model set replaces the complete project role selection, so omitting `variant` intentionally removes any prior project variant. At startup the server captures merged OpenCode config. Model/effort precedence frozen into each new run is:

1. complete project ALG role selection from `alg_models`;
2. merged OpenCode `agent.<role>.model` plus that role's `agent.<role>.variant`;
3. merged OpenCode top-level `model` as model-only fallback.

Every new run also persists `model_resolution` for `planner`, `explorer`, `researcher`, `implementer`, `checker`, `repair`, and `default`. Each entry reports effective provider/model/variant when known and one source: `alg-project-override`, `opencode-role-config`, `opencode-top-level-default`, `inherited-sdk-default`, or `legacy-unknown`. Repair is the implementer retry path and therefore reports the same immutable resolution. Unknown inherited SDK defaults remain unknown—ALG does not invent provider/model IDs. Old schema-v2 runs without provenance still load and are reported as `legacy-unknown`.

The role variant is captured only when that same role has an explicit valid role model; it never attaches to a top-level fallback. Project selection overrides the role selection as a unit. Provider/model values split at the first slash, so model IDs may themselves contain slashes. Each new run copies model and optional variant into its immutable `model_snapshot`; later project/global changes cannot rewrite an existing run, and every role attempt/retry uses its snapshot. Prompts send only `{ providerID, modelID }` under `body.model`, with effort separately as top-level `body.variant`; absent values are omitted. Clear the project choice before planning when inheritance is desired. **Quit and restart OpenCode after every global model/effort change**, whether API- or local-edit-backed, before relying on it.

### Typical use

```text
alg_plan goal="Add rate limiting" template="coding-diamond"
  criteria=[...] task_contract={...} shell_gate="bun test"
alg_run run_id="..." max_waves=2
alg_status run_id="..."
```

For a no-model smoke path, supply the same contract and criteria with `alg_plan mode=dry`, then `alg_run dry=true`. Dry success is not execution evidence.

`alg_plan`, `alg_run`, `alg_resume`, `alg_status`, and `alg_artifact` use `detail="compact"` by default. Full plan detail includes full goals/criteria/graph definitions plus the complete newly persisted run. Full run/resume/status detail recursively integrity-checks and hydrates every archived attempt, detail/output/failure reference, typed output, session, timing, verdict, outcome, score, shell/schema result, error, and feedback field in deterministic attempt order. It can therefore be much larger than `progress.json`; callers explicitly opt into that cost. `alg_status list=true detail="full"` fully hydrates every exactly-owned run and fails the request with the precise run ID if any one cannot be fully verified. `alg_artifact detail="full"` continues to return the complete current typed node output from integrity-checked storage. Compact run/resume/status reload one committed projected representation for every summary and `state_projection`; bounded reference verification may read complete sidecars internally, but archive/root entries are discarded rather than returned. Compact list mode returns at most 20 summaries plus total/shown/omitted metadata. Compact plans and run/status responses have a 64 KiB aggregate JSON budget: at most 24 node summaries, 32 total attempt summaries, 32 total session summaries, 24 call events, bounded UTF-8 text, and explicit omitted/truncated counts. Compact artifacts include metadata, available fields, byte size, artifact path, bounded failures, and a 2 KiB preview.

An `alg_run`/`alg_resume` invocation remains synchronous. While it runs, ALG
publishes bounded progress metadata for its TUI; it does not stream child tokens
into the parent call. Use `/alg-live` for live visibility and `/alg-runs` for
attempt history. Use `max_waves` to bound a call, then `alg_status` and
`alg_resume` for inspection and continuation.

#### Filesystem-root safety

Planning, running, and resuming at `/`, a Windows drive root such as `C:\`, or a UNC share root is rejected by default with a scoped-directory error. Intentional machine-wide audits must pass `allow_filesystem_root=true` on **each** mutating call. Every accepted root call is appended to `filesystem_root_authorizations` with operation, `authorized:true`, canonical path, actor session, and timestamp and is surfaced in plan/status/run output. Above 64 entries, progress retains a 64-entry tail plus an immutable owner-bound complete-history reference with exact total and plan/run/resume counts. Compact load verifies the bounded archive's containment, size/hash, kind/owner/run, ordered tail, total, and computed operation distribution, then discards archive entries; full detail restores every entry in order. Transfer-only saves rebind the archive to the new audited owner. Older runs with only `filesystem_root_authorizations_omitted` remain compatible and explicitly report the unknown legacy operation distribution rather than inventing counts. A plan approval never authorizes a later run, and a run approval never authorizes resume. Ordinary project directories require no opt-in.

Pass original user criteria directly to `alg_plan`; new task contracts lock them permanently for that run. `alg_criteria` cannot weaken or unlock an admitted task. Its planning-only editing behavior remains available for legacy runs without a contract.

#### Templates and attempt semantics

Candidate 0.5.11 separates the plugin's internal state from project change
scope. New baselines retain the `.git`, `node_modules` and `.opencode/runs`
exclusions and pin applicable root-level `.opencode/session-memory`,
`.opencode/skill-evolution` and `.opencode/experience` exclusions. Explicitly
observed or protected paths remain observable; skills, configuration and unknown
`.opencode` content are not broadly excluded. Legacy baselines keep their
original exclusions and hashes. Upgrading does not erase an existing scope
violation or silently rebase an already blocked run.

The new v2 scope records require the 0.5.11 reader; downgrade is unsupported.
An older reader can quarantine an incompatible progress file while failing
closed. Optional environment-memory databases use an operator-configured path:
keep that database outside the measured project scope or explicitly account for
its database/sidecar writes. Arbitrary configured locations are not implicitly
excluded, and the configuration file itself remains observable.

- `coding-diamond`: explore (up to 2) → research (up to 2) → implement (up to 5) → fresh-child checker (up to 5), with schema-valid substantive checker failures routed to its direct implementer dependency when both still have capacity; global cap 14.
- `research-diamond`: two explorers in parallel (up to 2 each) → research (up to 2) → fresh-child checker (up to 2), with schema-valid substantive feedback to its direct research dependency; global cap 8.
- `spreadsheet-diamond`: staged-copy research (up to 2) → `alg_excel` implementer plus caller-supplied deterministic validator shell gate (up to 4) → fresh-child checker (up to 4); formulas are explicitly not recalculated; global cap 10.

`loop.max_attempts` includes the first attempt; it is not “retries after first.” Every reserved node attempt increments `global_attempts`, including schema failures, shell denials/failures, checker rejections, and interrupted attempts. The local and graph-global caps are both hard. Each node receives at most one attempt per graph-ordered wave, so parallel completion speed cannot choose who receives a scarce retry. `alg_resume` preserves counters and history; an attempt left `running` by interruption becomes failed and is retryable only when unused capacity remains. Dry attempts also consume attempt counters but make no model calls.

Schema-invalid explorer/worker/researcher output consumes that node's own attempt and retries that same node while capacity remains. A checker contradiction or other schema-invalid checker result likewise consumes/retries the checker; it never reopens the worker. Only a schema-valid checker rejection with concrete failures enters the bounded repair-feedback route. Agent outputs have serialized aggregate byte caps (in addition to field/count bounds), graphs have an aggregate persistence budget, and every save externalizes complete outputs/details before validating the projected aggregate with headroom below the 5 MiB store ceiling. Resume safely hydrates referenced dependency/checker output and archived metadata; fresh in-memory execution retains complete values for routing. An implementer may report `done:false` only with explicit `blockers` and optional `artifact_path`; this is retained as structured failed-attempt evidence and never completes the node. `files_touched` entries must be normalized project-relative paths and every existing component is realpath-checked under the project root. `artifact_path` is restricted and realpath-bound to `.opencode/runs/<current-run-id>/artifacts/**`.

### Ownership and transfer

New live plans in candidate 0.5.10 also share a durable **task dispatch allowance**
in their root checkpoint, even with skill memory disabled. The default allows
128 reserved ALG child launches, with eight protected for nominated checkers.
Planning another phase, retrying or compacting cannot refill it. The original
run-level attempt limits still apply. Shell-only work, dry execution and reuse of
an implementation for a gate-only retry consume no child dispatch. Reservations
with an uncertain outcome remain charged.

The SDK options or existing operator sidecar may supply:

```json
{"taskAllowance":{"max_dispatches":128,"verification_reserve":8}}
```

The maximum is 256; optional `max_elapsed_ms` limits elapsed wall time including
downtime. Policy is pinned on first admission and is not changed by later config
edits. Inspect `task_allowance_status` in `alg_plan`, `alg_status` or
`alg_context_status`. Provider requests/tokens, root planning, compaction and the
root's final report are outside this enforcement boundary. This is not a billing
cap or a sandbox against an agent with filesystem access.

Transfer of an allowance-bound run binds the recipient to the same root ledger;
an already different task binding is rejected. A failed transfer can retain that
prepared binding without granting run ownership. Continue existing work through
the transfer route; an unlinked new session is not automatically recognized as
the same task. Legacy saved runs remain explicitly unbound.

A run belongs to the session that created it. Run/status/resume/artifact operations resolve only exactly owned runs, and list hides other sessions' runs. Discovery reads a bounded minimal owner discriminator before parsing remaining state: malformed exact-owner candidates become bounded compact errors or a precise full-list failure, while parseable other-owner bodies are neither parsed nor disclosed. A corrupt `progress.json` is quarantined through owner-facing tools only after that envelope confirms the requesting session is the owner; another session cannot trigger quarantine or derived-file changes. Use:

```text
alg_transfer run_id="..." new_owner_session_id="..."
```

Only the current owner can transfer. Before committing, the tool asks the SDK for the target session using the current directory and verifies observable project/directory scope. The transfer then reloads under the run lease and appends an audit record (`from`, `to`, actor, timestamp); after transfer, the prior owner no longer controls the run. A run also has an exclusive execution lease, so two sessions cannot execute it concurrently.

### Shell trust and permissions

Shell gates execute the literal command supplied to `alg_plan`, `alg_run`, `alg_resume`, or a custom graph. Treat graphs and commands as code: review them before execution. ALG requests OpenCode's public `bash` permission for each command; deny/ask/allow behavior remains controlled by your OpenCode permission policy. The installer never grants shell permission in `opencode.jsonc`; copied orchestrator/implementer agent files intentionally declare their own role permissions.

Gates use `cmd.exe` on Windows, even when OpenCode was launched from PowerShell; elsewhere they use the runner's configured shell. A gate is a concrete validation command, not an allowed-tool inventory or natural-language criterion. For nested repositories prefer explicit directory metadata instead of embedding `cd` and shell-specific quoting:

```text
alg_plan goal="Fix the service" shell_gate="python -m pytest tests/unit" shell_cwd="services/api"
```

`shell_cwd` requires `shell_gate` on plan/run/resume. It resolves from the run's pinned execution directory, must already exist inside the project, and does not change child-agent execution scope. Custom graphs use each node's `shell_gate.cwd`. Omission preserves the existing cwd on overrides; otherwise the pinned execution directory remains the default. A legacy Windows command using `cd /d "D:\project\nested repo" && python -m pytest tests/unit` still works, but receives an inline-cwd review warning.

`alg_plan` returns bounded `shell_gate_preflight` diagnostics (resolved shell/cwd, fixed issue codes and command positions). Read-only preflight rejects obvious prose/fences and incomplete pipelines, checks contained directories, and checks simple literal command names against the runner's allowlisted PATH/PATHEXT. An unavailable POSIX utility on Windows is rejected; other missing commands warn at plan time and block live execution **before any new model attempt**. No test commands are executed during planning. Valid pipes/chains and installed POSIX utilities are allowed. Complex scripts, expansions, redirections, fallback chains and inline directory changes get review warnings rather than a guessed shell interpretation; prefer a reviewed validation script for those cases. Explicit executable paths may name future build products and are not availability-checked. Future test-file paths are likewise not rejected before implementation. Preflight is deliberately not a full shell parser, command-success proof, sandbox, or detector of every bad gate.

Run/resume preflight reachable unfinished gates, including old persisted plans, before reserving work, and recheck each batch (including checker-reopened work). Exhausted branches and their unreachable descendants cannot veto independent resumable work. An initial preflight error leaves committed attempts, counters and completed siblings unchanged; a later error durably blocks the run without reserving that batch or discarding earlier results. Legacy runs allow first-implementer command/cwd overrides. Admitted task contracts prohibit command replacement or conversion from live to dry execution; a persisted setup failure can permit same-command cwd/timeout recovery while retaining evidence and budgets. Missing task deliverables or command receipts can reopen only their necessary producers on explicit resume, and containment/preservation failures must be restored first. Existing exhausted attempt budgets are not reset. Ordinary nonzero test results retain the bounded retry policy; no exit code alone is treated as proof of a planner defect. Failure diagnostics now include shell, cwd, timeout/cancellation/termination category, and a redacted stdout fallback when stderr is empty (or an explicit no-output message). Dry runs do structural/cwd checks but do not require installed test commands. Commands later in a sequential setup chain receive review warnings because earlier commands may install them; the leading command and simple pipeline executables are still checked.

The runtime confines `cwd` to the project root, supplies only a small environment allowlist, and caps command length/output tails/timeouts. On timeout or cancellation ALG attempts process-tree termination and verifies that the POSIX process group or the snapshotted/refreshed Windows descendant set is gone. If verification cannot confirm containment, the shell result explicitly reports `termination_failed`; descendants may remain, so containment is not guaranteed. These are guardrails, not a sandbox. Do not approve untrusted commands, and use narrow OpenCode permission patterns rather than blanket `bash: allow` when possible.

### Recovery

- **Interrupted run:** call `alg_status`, then `alg_resume`. Attempt history is retained.
- **Active lock:** wait for the holder. ALG never deletes a lock it cannot prove expired. An expired valid lock is renamed to `execution.lock.stale-...` before takeover; malformed/unverifiable locks fail closed for manual inspection.
- **Corrupt run state:** invalid/oversized/incompatible `progress.json` is not executed. Exact-owner access reports it as quarantined only after the rename succeeds; if rename fails, ALG explicitly reports that the corrupt file remains in place and manual action is required. A structurally valid progress file whose referenced sidecar is missing, altered, inaccessible, wrong-kind, cross-run, or escaping is not quarantined: it fails closed as a derived-file reconciliation error. Inspect `progress.json.bak` and its complete reachable immutable set, restore only a validated exact project/run match, or start a new run. Do not delete content-addressed files merely because current progress does not reference them; the backup may still do so.
- **Corrupt project model settings:** `.opencode/alg-models.json` is reported as quarantined only after a confirmed rename. Rename failure leaves it in place and is reported as requiring manual recovery.
- **Path containment failure:** every existing component below trusted project/config roots is realpath-checked; symlink/junction escapes are rejected while contained nonexistent suffixes remain creatable. Windows `$Extend/$Deleted` race results are accepted only after `lstat` proves the original component missing with `ENOENT`/`ENOTDIR`; access denial and unknown errors fail closed.
- **Blocked/failed attempts:** limits do not reset. Increase limits only by creating a new validated graph/run; do not hand-edit durable state.
- **SDK failures:** ALG emits deterministic bounded diagnostics containing safe message/code/status/request or correlation IDs and nested response detail when available. Authorization, tokens, API keys, cookies, secrets, passwords, prompts, content/messages/payload/body/input assignments (including escaped serialized forms), and headers are redacted; circular and oversized values are safely bounded.

### Safe update, backups, and uninstall

The versioned manager workflow is documented separately in
[`docs/upgrades.md`](docs/upgrades.md). The commands below are the retained
direct-installer interface and do not create or consume a managed receipt.

The installer detects UTF-8 (with or without BOM) and BOM-marked UTF-16LE/UTF-16BE, parses both configs and preflights agent operations before any live write, and preserves the original encoding/BOM, comments, trailing commas, unrelated fields, and plugin tuples. Unsupported or invalid encodings fail closed rather than being guessed. It edits only exact ALG registrations, then validates again. Existing changed configs receive byte-exact timestamped adjacent backups (`*.alg-backup-<timestamp>`), followed by same-directory atomic replacement. Config and agent commits are transactional: a later write/copy/remove failure restores every earlier live file to exact original bytes and removes newly created files; audit backups may remain. Malformed input fails without config, backup, or agent writes. Repeated install is idempotent and creates no new backup.

Customized agent files are never overwritten by default. Explicit update/force backs up every changed agent before replacement. Review backups before deleting them.

```powershell
# registration only; leaves agent files
.\scripts\install.ps1 -Uninstall -SkipAgents
# remove only bundled agents that still exactly match this package; custom files stay
.\scripts\install.ps1 -Uninstall -RemoveAgents
```

```sh
./scripts/install.sh --uninstall --skip-agents
./scripts/install.sh --uninstall --remove-agents
```

Uninstall backs up changed configs. `--remove-agents` backs up exact bundled files before removal and skips customized files. Restart OpenCode afterward.

### Development checks

```sh
bun install
bun run test:tui
bun run test:installer
bun run check
# mandatory external destination; no release evidence is written in the repo
bun run release:gate -- --evidence-dir D:\Docker\model-temp\opencode-alg-release-evidence
```

The aggregate release gate uses argument-vector subprocesses for typecheck, all
Bun tests, smoke, isolated live verification, Excel manifest/Python/frozen-uv
checks, wrapper EOF stdout proof, and npm pack dry-run against a complete
reviewed path allowlist. Its mandatory absolute
external evidence directory receives one strict bounded redacted JSON document
that references the separately retained live evidence by immutable unique
path/hash/size/device-inode identity. Strict live artifacts remain schema v2 and
kind `opencode-alg-live-verification`; package v0.4.1 release evidence is strict
schema v6, requires that live identity, requires the exact 19 tool IDs with skill
evolution disabled in the isolated live proof, and separately runs/binds the
complete manager suite under manager protocol v0.2.0. It retains
complete redacted stdout/stderr within strict per-command/aggregate limits and
recomputes byte counts/SHA-256 over those exact strings. A separate semantic
pass binds ordered command IDs and executable families, parsed test/manifest/
wrapper/npm results, complete current package metadata, strict current-root
live semantics, and a separate bounded full release-input identity. That second
identity covers every reviewed packed file, all test sources, and lock/config
controls with path/type/mode/size/content framing before and after all commands;
the runtime-source digest remains the narrower live plugin proof. Release
filenames use the release-input prefix. Local hashes provide integrity, not authenticity against
coherent rewriting of all local files.

`bun run check` performs strict TypeScript checking, all hardened tests, the no-model dry smoke run, and bounded live OpenCode version/server/raw tool-ID/TUI-registration verification. Smoke and live verification create separate `alg-smoke-*` and `alg-live-verify-*` temporary project trees and remove their exact created trees on both success and failure; these project trees are not release evidence and are never intentionally retained. Live verification disables parent project/default plugin discovery, uses isolated HOME/XDG state plus explicit temporary server and TUI configs that each register this checkout's canonical package-root `file://` spec, and requires server/TUI markers for a complete bounded runtime manifest (`package.json`, all `src/**/*.ts`, shipped templates/agents, and the strict Excel manifest/policy/project/lock/validator/wrapper assets). Normal startup computes and logs a separate operational digest of the local package tree at module evaluation; it does not emit the opt-in `OPENCODE_ALG_SOURCE_ID` live-verification marker unless `OPENCODE_ALG_LIVE_SOURCE_DIGEST` is set. Neither disk observation proves the exact bytes loaded by the host. Server/TUI process cleanup and temporary-environment removal are mandatory pass criteria. Separately, `check:live` retains one bounded evidence JSON only under the dedicated external `opencode-alg-verification-evidence` root below the OS temporary directory (or an approved absolute `OPENCODE_ALG_LIVE_EVIDENCE` there). Every run uses an immutable `live-verification-<source-prefix>-<random-uuid>.json` name and no-clobber publication. The exclusive temporary identity is recorded after write; final and temporary must remain the same hard-linked file through exact byte/hash checks, and temporary cleanup requires that identity again. `check:live` prints final device/inode identity with exact path/size/hash, source manifest identity, registrations, and cleanup results. Strict later verification rejects even a same-byte identity replacement. Later checks cannot replace earlier release-referenced artifacts. See [`docs/operations.md`](docs/operations.md) and [`docs/release-verification.md`](docs/release-verification.md).

#### V1 investigation candidate

The opt-in [workspace and investigation workflow](docs/v1-investigations.md) adds prerequisite checks, a fixed data-investigation graph, durable query reuse and an engineer checkpoint. [Prepared offline bundles](docs/deployment.md) support one-command installation through Bash or PowerShell. These features target OpenCode 1; see the [design index](docs/alg-v1-design-index.md) for the phased scope and local acceptance evidence.
