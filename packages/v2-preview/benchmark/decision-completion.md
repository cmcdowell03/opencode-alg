# Verified decisions in new sessions

Use the [decision runner](decision-recovery-run.ts) with `--completion`.
This is a new study with three synthetic tasks. Prior assignments stay
closed. The saved civic method is a fixed, untrusted suggestion from the
earlier source session, seeded with a synthetic origin. A new isolated
host, project state restore and session are required per arm. No new
lesson, recipe execution, approval or promotion is allowed in the study.

## Design

Each arm inspects the sources, acknowledges intake, receives three staging
turns and answers the same decision request. Give each arm identical
format instructions including exact field names for missing evidence.
Keep the 8,192-token context and the existing per-arm ceilings of 16 calls,
10,000 output tokens and 300 seconds including any summary or review.
The grader, required rows and scripted answers remain outside the host.

| Case | Order |
|---|---|
| Two-stage manufacturing release | Checked, recovery, Build, cold |
| Equipment exception on different assets | Recovery, Build, checked |
| Missing clearance time and actual transmission | Build, checked, recovery |

Build has no plugin. Recovery uses graph recovery and learned reminders.
Checked adds decision completion and a fresh tool-free review. Cold has
the same completion path with reminders disabled. Every ALG arm restores
the same candidate catalog. The first task resembles the learned method
structurally. Report actual reminder exposure and withhold attribution if
it never arrives. A single matched pair cannot establish general transfer.

## Measures and stops

The primary comparison is the frozen strict answer grade per case and arm.
Report paired gains and lost successes. Record decision completion (a final
answer with the exact schema), unsupported claims among completed answers,
every missing answer, evidence visibility at first decision, verified
post-cut recovery, repeated reads of unchanged paths and bytes, status
calls, usage and review outcomes. Repeated reads are a proxy for wasted
work. A refresh can be legitimate. Only compare post-cut visibility on
arms with a completed cut. Report a verified delivery only when an isolated
review, an acknowledged support receipt, its proposal digest and the idle
receipt all match the exact final text. A supported wrong answer is a
checker failure. Record all mismatches. No manual rescoring.

First run `--mode qualify`. Require correct scripted answers, linked cuts,
complete capture, exact recovery for ALG, no pressure projection and one
matching verified delivery for each scripted checked or cold answer.
Freeze the plan and qualification before any live assignment. Launch
`--mode live` once using the same [Linux command and protected credential
pipe](decision-recovery.md), adding `--completion` to both invocations.
Count an exhausted call budget as a failure and continue independent
assignments. Stop on any other transport, scope, host or identity failure.
Never retry a live assignment. No single pilot warrants a default change.

## Turn-scope follow-up

The completed preview.30 pilot exposed work during explicit no-tool turns.
Keep its original ten results. Add `--scoped` alongside `--completion` for
a separate seven-session preview.31 comparison. The new cases are wafer
metrology (checked, Build, cold), replication (Build, checked) and rebates
(checked, Build). The same rules, caps and independent scoring apply.
Require a final reminder for the scripted checked metrology case. For
completion arms, restrict the intake to inspection and require an empty
tool list for the unrelated no-tool turns. Build remains unmodified.
Report these results separately. Different cases preclude a causal estimate
of the repair across pilots.
