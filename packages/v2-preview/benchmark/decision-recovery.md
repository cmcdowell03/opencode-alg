# Decision recovery after automatic compaction

This is a separate experiment using the published manufacturing case and
the exact generated method from preview.28. No assignment from that stopped
study is resumed. The method is seeded with a synthetic origin in an empty
project. Only the current case is supplied. No prior conversation or human
instruction to consult memory is included. All ALG arms restore the same
catalog, graph references and source cache. Each arm has a new native session
and isolated home. Run once per mode in this order.

| Arm | Agent | Post-cut recovery | Learned reminders |
|---|---|---|---|
| references | Orchestrator | off | on |
| recovery | Orchestrator | on | on |
| build | Build without ALG | off | off |
| recovery-only | Orchestrator | on | off |

The primary outcome is the existing blind decision grade with exact citations.
Compare recovery against references for evidence restoration and recovery
against recovery-only for incremental reminder benefit. Record missing answers,
errors, and any lost successes. One fixed-order incident cannot estimate a
general effect. Overlap with host summaries, a method reminder or a new read
does not establish causality.

Measure the six required facts visible on the **first final-decision request**.
Report whether a completed summary actually reached that request. Count
recovered lines only when a pre-cut native read, exact path, source bytes and
digest agree with the wire frame. Do not count pressure turns as decision
requests. A recovery frame on unrelated pressure turns stops the study.
The destination metadata check uses factory units independent of the proposed
method. An incompatible method stays outside approved skill trials. No recipe
is pinned or executed.

Qualification uses scripted answers and must pass every assignment and expose
the intended reminders, cuts and restored rows. Freeze the local host, bundle,
protocol, harness, model, method, fixture and qualification. Live dispatch
admits at most 16 requests and 10,000 output tokens per arm under the existing
learned-transfer observer. A call-cap exhaustion is a scored failure. Continue
the other independent assignments. Stop for other transport, identity or
isolation failures. Never retry a paid assignment.

From the repository root with a staged preview and an empty study path, set
`HOST`, `BUNDLE`, `STUDY` and `MODEL`. The plugin is model agnostic. The live
measurement adapter supports the existing OpenAI login.

```bash
set -eo pipefail
set +x
runner=packages/v2-preview/benchmark/decision-recovery-run.ts
args=(--host "$HOST" --package "$BUNDLE" --study "$STUDY" --model "$MODEL")
bun "$runner" --mode qualify "${args[@]}"
"$HOST" auth export openai --standalone | bun "$runner" --mode live "${args[@]}" --auth-stdin --allow-model-calls
```
