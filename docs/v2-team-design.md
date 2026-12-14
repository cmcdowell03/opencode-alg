# V2 team: specialists, lessons and the orchestrator digest

Status: plan, December 14, 2026. Implemented as an opt-in `team` option in the
V2 preview. Off by default; every earlier baseline reproduces unchanged.

## Why

The V2 preview keeps one owner agent, one checker and at most two advisory
workers capped at 1,024 characters. The V1 plugin has the graph executor
(roles, loops, budgets) but nothing flows back from workers: no findings
board, no lessons, no performance record. Benchmarks so far use problems
that fit in one context window, where a single strong agent ties or wins.

This plan gives V2 a team that the orchestrator can size, dispatch, check
and learn from, using only the OpenCode 2.3.2 plugin API:

- `session.create` takes `agent`, `model`, `permissions`, `metadata`, `parentID`
- `session.prompt` takes `skills: [{ id }]`, `metadata`, `delivery`
- `session.wait` blocks until a session is idle; `session.context` returns
  the transcript, including assistant `tokens` and an `idle` outcome

## Pieces

### 1. Specialists are data

A specialist is a named loadout, declared in plugin options:

| Field | Meaning |
|---|---|
| `id` | Slug the orchestrator dispatches by |
| `agent` | OpenCode subagent that supplies the permission envelope |
| `kind` | `worker` (reports findings) or `checker` (returns a verdict) |
| `tier` / `model` | `fast`, `strong` or an explicit model; default the owner's model |
| `skills` | Native skill IDs attached to every prompt for this specialist |
| `instructions` | Role text, up to 2,000 characters |
| `when` | When to use it, shown to the orchestrator in the roster |

Only the listed skills reach that worker. ALG owner tools are denied and
hidden in every team session, so a worker cannot start its own team.

### 2. The report contract

Every worker ends with one JSON report. Capture is part of the output, not a
voluntary save:

```json
{
  "summary": "...",
  "answer": "...",
  "findings": [{ "claim": "...", "evidence": ["path:line"], "confidence": "high" }],
  "open_questions": ["..."],
  "lessons": [{ "kind": "method|gotcha|skill_gap|environment", "text": "...", "applies_to": "..." }],
  "skills_used": ["..."],
  "verdict": { "result": "pass|fail|inconclusive", "failures": ["..."] }
}
```

`verdict` is required for checkers. Over-long strings and arrays are clipped,
not rejected. A structurally invalid report gets one repair prompt in the
same session; a second failure marks the task `invalid`.

### 3. Dispatch: tasks, dependencies, fan-out and checks

`alg_team` action `run` takes up to 16 tasks:

```json
{ "id": "lots", "specialist": "scout", "task": "...",
  "depends_on": ["inventory"], "items": ["lot-1", "lot-2"],
  "check": { "specialist": "verifier", "max_attempts": 2 } }
```

- `depends_on` waits for the named tasks and passes their summaries and top
  findings into the prompt.
- `items` fans one task out to one worker per item (up to 24).
- `check` runs an independent checker specialist on the report. A failed
  verdict re-dispatches the worker in a fresh session with the failures,
  up to `max_attempts`. A checker may not check its own specialist.

Budgets: `concurrency` (default 4, max 8), `maxWorkersPerRun` (default 24),
`maxDispatchesPerSession` (default 64) and `waitMs` per run call. A run that
outlives one call keeps going; `status` reconciles from the journal and the
child transcripts.

### 4. The digest the orchestrator reads

`run` and `status` return a bounded digest (at most 6,000 characters):
per-task status, attempts, verdicts, summaries and top findings with
evidence refs; agreement or disagreement where several workers answered the
same question; merged open questions; token totals; and `read` references
for full reports. After a compaction, the latest digest's pointer is
projected back to the owner so the run can be recalled.

### 5. Track record

Every attempt updates a scoreboard keyed by specialist, playbook revision
and model: dispatched, reported, invalid, failed, checker pass and fail,
owner feedback (`useful`, `wrong`, `unused`), tokens and wall time. The
roster shows it, so the orchestrator can pick by evidence.

### 6. The learning loop

Lessons from every report go into a project inbox with provenance (run,
task, specialist, model, skills). Duplicates corroborate instead of
repeating; a lesson's count is the number of distinct runs that reported it.

- `lessons` lists the inbox by specialist and kind.
- `promote` moves lessons into a specialist's playbook, which is added to
  that specialist's later prompts as advisory field notes (at most 1,500
  characters). Policy `owner` lets the orchestrator promote; `corroborated`
  also auto-promotes once a lesson reaches `minCorroboration` distinct runs
  without `wrong` feedback; `off` keeps lessons in the inbox only.
- `retire` removes a playbook entry. Every playbook change is a new revision
  in the scoreboard, so a revision that hurts results is visible.
- `skill_gap` lessons are surfaced separately as candidate skills or
  specialists. Adding a skill or specialist changes permissions, so it stays
  a configuration change made by the user.

### 7. Dispatch policy for the orchestrator

The tool description and the roster carry the policy:

1. Size first with one cheap scout.
2. Answer directly when the evidence fits in your context.
3. Use one specialist plus a checker for moderate work.
4. Fan out when the evidence is larger than one context; use the fast tier
   for breadth and a strong model to reconcile and check.

## Out of scope here

- Writing native skill files from lessons (user approval remains the gate).
- Cross-process locking of the team store (one host process per project).

## Benchmark that follows

A scale curve: the same problem family with the answer spread across 5, 50
and 500 sources, run as Build alone and as ALG with the team, on the Linux
harness. The question is where Build stops being correct and whether the
team holds accuracy beyond that point, at what token cost.
