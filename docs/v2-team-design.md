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
- `range` (`from`, `to`, `size`) fans out over numbered things without the
  orchestrator listing them: one worker per slice, each assigned `"a-b"` with
  both ends included, up to 64 slices.
- `reduce: "sum"` on a fan-out makes every worker report its numbers in
  `data` and makes the plugin add them up (section 4a).
- `check` runs an independent checker specialist on the report. A failed
  verdict re-dispatches the worker in a fresh session with the failures,
  up to `max_attempts`. A checker may not check its own specialist. On a
  fan-out, `check.sample` checks that many evenly spread slices instead of
  all of them.

Budgets: `concurrency` (default 4, max 8), `maxWorkersPerRun` (default 24),
`maxDispatchesPerSession` (default 64) and `waitMs` per run call. A run that
outlives one call keeps going; `status` reconciles from the journal and the
child transcripts.

A worker whose session fails, or whose report is still unusable after the
repair prompt, is replaced by a fresh worker up to `retries` times (default
1) before the task is reported as failed or invalid. Action `retry` reopens
only the unfinished tasks of a finished run and dispatches them again; done
tasks keep their reports.

### 4. The digest the orchestrator reads

`run` and `status` return a bounded digest (at most 6,000 characters):
per-task status, attempts, verdicts, summaries and top findings with
evidence refs; agreement or disagreement where several workers answered the
same question; merged open questions; token totals; and `read` references
for full reports. After a compaction, the latest digest's pointer is
projected back to the owner so the run can be recalled.

### 4a. Reduced fan-out: the loop that keeps the orchestrator's context small

The point of the team is that work done by workers does not have to pass
through the orchestrator. A fan-out with `reduce: "sum"` is the loop that
makes this true for anything countable:

1. The orchestrator sizes the evidence (count the sources, read one) and
   dispatches one task with a `range` and the exact rules and data keys.
2. The plugin slices the range, runs one worker per slice in a fresh context,
   requires numeric `data` in each report, and replaces workers that fail.
3. The plugin adds the slices' data key by key. Workers' prose never reaches
   the orchestrator.
4. The orchestrator receives one row: totals, slices done out of slices
   planned, sampled check verdicts, any unfinished slices, and any data keys
   that only some slices reported. If slices are unfinished it calls `retry`.
5. After a compaction, a finished run's result (when at most 1,800
   characters) is restated to the orchestrator in full.

The row's size does not depend on the number of slices: 4 and 64 slices
produce results within a few characters of each other. A task that depends
on a reduced fan-out receives the same totals instead of the slice reports.

**What the host adds on its own.** OpenCode 2.3.2 hands the last message of
every finished child session to its parent as a `<subagent>` message, so a
run with 60 workers put 60 full reports into the orchestrator's context after
the tool had returned one row. In the first live run at 1,440 records this
filled the context, the host compacted it, and the summary dropped the form
of answer the user had asked for. The plugin now handles this in three
places, keeping workers as native child sessions:

- Before every orchestrator request it removes those messages for team
  workers (matched by the host's `source: "subagent"` metadata and the team
  session prefix). Other sub-agents' messages are untouched. If reports arrive
  after the orchestrator's turn has ended, one short notice stands in for them.
- The host decides to compact from its stored transcript, which still holds
  them. When that happens and the conversation without them is at most 40% of
  the context, the plugin supplies the compaction result itself: the
  conversation word for word in the host's summary layout, with no model call.
- When a model does write the summary, the request for the turn is restated
  word for word afterwards, next to the latest run's result.

The scripted rehearsal gives each worker 6,000 characters of notes and fails
if any orchestrator request exceeds 12,000 characters or if the request that
produces the answer lacks the question or the totals.

**When the plan is poor.** With the smallest model the live runs failed on
its plan, not on context. It left out `reduce`, wrote `check` beside
`tasks` where it was dropped without a word, and cut slices larger than a
worker's context. Three responses, none of them specific to counting:

- A task option written beside `tasks` (`check`, `reduce`, `range`,
  `items`, `depends_on`) is refused with a message that says where it
  belongs. Nothing is dispatched.
- A fan-out without `reduce` whose answers no longer fit whole in the
  digest says so, and names the reduced form as the way to get numbers added
  across slices, instead of telling the orchestrator to read every slice.
- A worker that the host compacts was handed more than its context holds.
  Its task is marked `out_of_context`, and the result says that retrying
  the same slices will not help and to run the task again with a smaller
  size.

Two limits are deliberate. The plugin, not a model, does the addition, so
this measures delegation and context use, not a model's arithmetic. And the
loop lives in the team layer: workers' reads are not recorded in the
read-only investigation ledger, so `graphLoop` and the team remain separate
mechanisms.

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
- Policy `verified` (opt-in) replaces corroboration with a trial. The first
  learning study showed why corroboration alone did not work: Sol's workers
  left 87 lessons and Terra's 31, none of them in two runs, because each
  worker words the same advice differently, and many lessons only repeated
  the owner's task. Under `verified`, a lesson whose content words mostly
  match one already held, with the same negations, counts for that one; a
  lesson whose words are mostly in its own task is dropped; a lesson citing
  numbers is kept but never tried automatically.
- That was not enough either. In the first verified-notes runs (`26993c6`)
  dropping restatements left 2 to 12 lessons a run, mostly compound advice
  ("keep the last result per unit, then cross-check the sum by tool against
  the sum by batch"); no pair from different runs shared more than half its
  words, so after three Sol runs nothing had reached a trial. Workers are now
  asked for one rule per lesson, in one sentence of at most 25 words, leaving
  out what their task told them. A lesson also qualifies for a trial when
  more than `minCorroboration` separate workers report it within fewer
  runs: workers start from fresh contexts, so several reaching the same
  advice is evidence of its own, and the trial decides whether it helps.
- Matching wording still did not make lessons recur. In the first runs at
  `972c750` three Sol counters each wrote "keep per-lot subtotals before
  grouping by tool" in their own words, at 0.2 to 0.47 word overlap against
  the 0.6 needed (and the stop-word list had been parsed as single
  characters, so words like "the" and "per" counted). Lessons are now
  corroborated by ID instead: once a worker's report is accepted, the
  plugin asks it in the same session which of up to four inbox lessons
  other workers of its specialist wrote its own work showed to hold, and
  why. Each confirmation with a reason counts that worker as one more
  source, and one more run when the lesson came from another run. Asking
  after the work keeps unverified lessons out of the work itself and out of
  both sides of a trial; the lesson on trial is never shown. Workers that
  overflowed or misreported their units are not asked. A confirmation only
  qualifies a lesson for a trial, and the trial still decides.
- The turn is a follow-up in the worker's session, so it sends the
  worker's whole context again: at `f4766c5` about 12,000 to 14,000
  prompt tokens per slice for 33 records, about 1,400 of them uncached. The
  same cases cost 0 to 20 percent more uncached input than at `972c750`,
  though the runs also differed in how many slices their owners had
  checked. Asking every worker of a
  720-record run gave Sol's counter 135 confirmations in four runs, but
  one note is tried at a time and a lesson needs only a few sources to
  qualify, so at most four workers of a specialist are asked in one run.
  At `3914511` Sol's workers made 104 confirmations in six runs, its
  first trial began in its second run as before, and its six memory runs
  cost 3 percent less uncached input than the same cases at `972c750`,
  which had no confirm turn, with the same 16 checks.
- A trial gives one note at a time per worker specialist to alternate slices
  of its fan-outs (the side starts from the run's ID, so one-slice runs fall
  either way). Each finished task counts once, for the side it was on. A
  task had a problem if a check failed, its units_read was wrong, its report
  needed repair or never became usable, its worker overflowed, or it ended
  without a result; slices the plugin cut again are left out, and so are
  tasks whose worker sessions failed before any report (at `64b1b55` a
  provider's usage limit failed 16 slices of one run, which counted as
  problems on both sides of a trial). With
  `trialTasks` tasks on each side a note is decided only on a significant
  difference: fewer problems by a one-sided exact (hypergeometric) test at
  0.05 adopts it; more problems retires it; prompt tokens per unit (for
  range slices; per task otherwise) lower by a rank (Mann-Whitney) test at
  z 1.96, with no more problems, adopts it, and higher retires it (a rank
  test needs four slices a side to call anything). Slices under half the median
  size (a probe, a remainder) are left out of the cost test, since they cost
  more per unit for their size. With no significant difference by
  `trialMax` tasks on each side (default 24) the note is retired as having
  no measurable effect, so that neutral notes do not fill prompts. Two
  problems with the note against none without still retire it early. An
  adopted note is watched: once twice `trialTasks` later tasks carried it, a
  problem rate 0.25 above the trial's side without it retires it. A retired
  note is not tried again.
- The first rule (no more problems and at most 1.15 times the tokens, after
  6 tasks a side) adopted two Sol counter notes at `972c750` that cost
  1.09 and 1.14 times as much with no problems on either side. Over the
  learning studies, unchecked slices of one run differ by 17 to 44 percent
  in prompt tokens per unit (63 in one run), so a ratio over 6 slices a side
  has a spread of 10 to 25 percent: that rule adopted notes it could not
  tell from noise, and costlier ones as readily as cheaper. The spread comes
  in steps: a worker resends its context (about 11,000 tokens for 33
  records) with every request, so a slice read in one batch costs about a
  third of one read in four. From `64b1b55` workers and checkers are told
  to make the calls they need together in one turn when a tool returns only
  part of what they need per call; Sol's workers then read their slices in
  one turn, for 12,000 to 12,600 prompt tokens per 33-record slice against
  18,800 to 19,300 per 34 records at `972c750`. In half of those runs most slices are within 1
  to 5 percent of each other and a few cost far more; in the rest they fall
  into two or more groups. `f4766c5` tested cost with Welch's t on the
  means; resampling the measured slices with a known effect, at 24 slices a
  side, a rank (Mann-Whitney) test called a 10 percent saving 33 percent of
  the time on Sol and 53 on Terra, against 14 and 30 for Welch's t, a 20
  percent saving 54 and 94 against 63 and 84, and a 20 percent increase 40
  and 83 against 39 and 70, with at most 3 percent false calls for either
  when there was no effect. The cost test ranks slices instead. Either way a
  trial of 24 slices a side detects only large effects: workers already
  make almost no mistakes, so a note can rarely show fewer problems, and a
  10 percent saving is missed more often than not.
- Adopted notes are written to `skill-drafts/<specialist>/SKILL.md` with
  their evidence. The plugin does not install the draft; the owner is told
  where it is so that the user can review it. Notes tell workers that their
  task takes precedence, and a check sample of two or more covers both sides
  of a trial, so that a note that misleads on a look-alike task can fail a
  check. A trusted specialist's fan-out checks one slice, so a run checks
  one side, and which side varies with the run.

### 7. Dispatch policy for the orchestrator

The tool description and the roster carry the policy:

1. Size first: list the sources and read one yourself; send one cheap scout
   only when that does not show how many there are or their format. Until
   `64b1b55` the policy said to scout first, and owners did so after they
   had already listed the sources, which cost a worker session and a turn.
2. Answer directly when the evidence fits in your context.
3. Use one specialist plus a checker for moderate work.
4. Fan out when the evidence is larger than half your context: one task with
   `range` or `items`, one slice per worker, `reduce: "sum"` when workers
   report numbers. Answer from the result; do not read the same evidence
   yourself.

The orchestrator is also told its context size on every request, that using
the team needs no permission and that size is never a reason to stop, and to
dispatch the whole set in one run rather than splitting it between itself
and workers. If a turn fills half its context or is compacted before the
team has been used, a notice repeats this.
Twice in the notes studies Terra read one record of 240 and answered that it
could not cover them "with the tools available here", without calling
`alg_team`; the briefing now also says that `alg_team` is one of its tools
and that this is never the answer.

### 8. Verified facts and measured sizing (opt-in)

Lessons are what a model says it learned; nothing checks them, and they are
promoted by repeated wording. A fact is what the plugin measured itself. The
first kind is `slice_cost`: for one specialist on one model, how full a
range slice's worker got. Every settled work stage reports, from the host's
own token counts, the worker's first request, its fullest request and
whether it was compacted. Each finished slice is one observation; a fact
keeps the latest 48, fits fullest request = first + fixed + per unit × units
(the fixed part separates once slices of clearly different sizes have been
seen), and records which runs it came from, how many slices overflowed and
how often it was contradicted.

With `sizing.mode: "measured"` the plugin cuts range fan-outs from facts:

- With a fact for the slice's specialist and model, the range is cut so one
  slice's fullest request is predicted to fill `target` (default a third) of
  a worker's context, and never above half the smallest slice that
  overflowed.
- Without one, a single probe slice of the size the owner asked for goes
  first; the rest of the range is cut from what it measured. A probe that
  overflowed is cut again at `target` / 2 of its size, its units return to
  the range, and the superseded slice is left out of the result.
- The first slice of a fact-sized range that measures more than 1.5 times
  heavier than predicted re-cuts the slices that have not started.
- A later run whose measured slices the fact mispredicts by more than 1.5
  times at the median (judged once it has three), or an overflow where the
  fact predicted room, replaces the earlier runs' observations: the newest
  source wins, and the contradiction is counted. One heavy slice is not
  enough. In a live Terra run one worker reread records and peaked at 60% of
  its window while 40 others matched the fact; under the first rule that
  slice alone discarded two runs of agreement. Agreement across two or more
  runs marks the fact confirmed.

A sized range with `reduce` also checks coverage. Each slice's worker is told
how many units its slice holds and reports `units_read`; a report whose count
differs is refused like an unreadable one (one repair in the same session,
then a fresh worker), so a miscounted slice is corrected before it reaches the
totals. This came from a live run: one Sol worker reported 33 records for a
32-record slice, its other counts were right, and the orchestrator, unable to
tell, counted all 720 records again at about 2.5 times the cost.

A checker is told the same: the plugin asked for `units_read`, has checked
it, and the key belongs in data whatever the task says about data keys. The
owner is told to leave `units_read` out of its task. Without this, a live Sol
run wrote "no other numeric keys in data. Report units_read separately" into
its task; its checker recounted two slices, found every count right, and
failed both three times for the key, costing about 170,000 tokens.

Checker verdicts are the second record the plugin keeps itself: the
scoreboard counts, per specialist and model, how often its checked reports
passed, failed or were inconclusive. In the first live learning runs the
counter passed all 31 of its checks (29 on Sol, 2 on Terra), while checks
were about a third of the team's input. Once a specialist's last 10 checks
on a model have passed in a row, and at most 5% of all its checks on that
model failed, a sized fan-out of it checks at most one slice (two until
`64b1b55`: a check reads its slice again, and at 240 records two were a
fifth of a run's uncached input); a failed check removes that limit, and
every slice the owner asks to check is checked again until 10 more pass in
a row. The first version required that no
check had ever failed. At `972c750` Terra's counter passed 65 of 66 checks,
and that one failure kept every slice checked for the rest of the study:
Terra's owner asked for all of them, and at 720 records a run with every
slice checked cost 526,000 uncached input tokens against 256,000 for one
with none. A failed check is not always a wrong report either: at
`9401615` a checker failed eight correct slices over a key the owner had
told it to refuse. Over the learning and notes studies, 628 slices went
unchecked, and every run that finished had exact counts.

The owner is told that the plugin sizes ranges, and the measured facts in one
line each, so it can also judge whether evidence fits its own context. The
result's fan-out row says how the range was cut. Facts never enter a
worker's prompt, and nothing here writes a skill.

### 9. Building software (opt-in)

`team.development` turns the team from one that reads into one that can carry a
project. Three things were missing for that, and each is decided by the plugin
and not by a model's account of itself.

| Missing | Now | Where |
| --- | --- | --- |
| A worker that changes files | `writes` on a specialist, one at a time per project | `runner.ts`, `WriterTurn` |
| Proof that a change works | `verify` commands the plugin runs; stages `verify` and `fix` | `verify.ts`, `runner.ts` |
| Memory of the project | a plan with milestones in `project.json`, per project | `project.ts` |

**Order within a task:** work, then commands, then (if it failed) a fix in the
same session and the commands again, then the checker. Commands come first
because they cost no tokens and a checker has nothing to say about code that
does not run. Failed commands and checker rejections have separate attempts.
The turn to write is held until the checker is done, so it reads the files that
were tested. A worker whose session breaks is replaced by one that is told what
failed and that files may already be changed.

**One writer, not worktrees.** Parallel writers would need a merge step, and a
merge that passes each side's tests can still break both. Readers still run in
parallel. Worktrees can come later if measurements show that writing is the
bottleneck.

**Permissions.** The plugin asks OpenCode's `permission.assert` for the `shell`
action with the owner's session, once per command, before a run is journaled and
again before a journaled run continues in a new process. OpenCode splits a
chained command and checks each part; the plugin does not parse shell, so it
refuses chained commands instead. A user's rejection is passed on to OpenCode,
which ends the turn.

**Milestones.** Accepting one is a run with a single task that does no work: it
runs the commands and dispatches the checker. The result is applied to the plan
by run id, so a crash between the two writes is repaired by the next `status`,
and applying it twice changes nothing. If the plan's terms changed while the
check ran, the result does not count. An accepted milestone renews the session's
dispatch budget: the budget exists to stop a session that gets nowhere.

**What the owner sees.** A fixed briefing, and a bounded summary of the plan in
the system prompt while it is open. It changes when a milestone, a decision or
the terms change, not with every run, so the cached prefix survives. The
investigation question stays out of the context until the session opens an
investigation; before that it would ask a builder to investigate.

**Not here:** starting turns without the user, commits, parallel writers and a
lock across OpenCode servers.

## Out of scope here

- Writing native skill files from lessons (user approval remains the gate).
- Cross-process locking of the team store (one host process per project).

## Benchmark that follows

A scale curve: the same problem family with the answer spread across 5, 50
and 500 sources, run as Build alone and as ALG with the team, on the Linux
harness. The question is where Build stops being correct and whether the
team holds accuracy beyond that point, at what token cost.

It has been run, at 6 to 1,440 records on three models. The method, the
results and what they do not control are in
`packages/v2-preview/benchmark/scale-curve.md`.
