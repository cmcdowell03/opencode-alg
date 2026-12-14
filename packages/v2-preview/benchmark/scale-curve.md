# Scale curve: Build and the ALG team

Earlier comparisons used problems that fit in one context window, where a
single agent reading everything is hard to beat. This benchmark asks how each
arm holds up as the evidence grows past what one context can hold.

## Problem

`scale-cases.ts` generates N lot records (CSV, one lot per record, 18 to 27
inspected units each). A unit's final result is its last row: a REJECT
followed by a passing rework row is a pass. The question asks which tool has
the highest final reject rate across every record, with the counts and the
rate to three decimals.

The generator plants rework on one tool so that counting REJECT rows names a
different tool than counting final results. It re-seeds until the winner leads
by at least 1.5 points and the naive tool differs. Every record contributes to
the totals, so sampling cannot reliably find the answer.

| Size | Bytes | Answer | REJECT-row reading |
| ---: | ---: | --- | --- |
| 6 | 3,705 | T4: 3/26 = 0.115 | T2 |
| 48 | 26,586 | T4: 33/303 = 0.109 | T2 |
| 240 | 136,151 | T4: 93/999 = 0.093 | T2 |

At 240 records the data alone is roughly 45,000 tokens, past the 32,768-token
context both arms run with.

## Arms

Both arms run in a fresh isolated OpenCode 2.3.2 host with the same model,
context limit (32,768), prompt and read-only tools. A local MCP server exposes
`records_list` (100 paths per page), `records_read` and `records_read_many`
(up to 20 records). There is no shell, file or web access.

- **Build**: the stock `build` agent, no plugin.
- **ALG team**: the `orchestrator` agent with the preview plugin configured as
  `{ enabled: false, ownerAgent: "orchestrator", team }`, holding the same
  record tools plus `alg_team`. The roster is generic: `scout` (size an
  unfamiliar record set), `counter` (exact counts over a slice) and `verifier`
  (checker). Concurrency 6, up to 40 workers. The prompt does not mention the
  team.

## Grading

`gradeScale` passes an answer that names the right tool and gives either the
exact counts or the rate within 0.0015. It also records whether the answer
named the REJECT-row tool. Reported per assignment: correctness, root model
calls, worker and checker sessions, distinct records read, input and output
tokens across the root and every worker, compactions, and wall time.

## Running

Qualification uses a scripted provider and needs no credentials. It checks
the transport: tool permissions, MCP connection, team dispatch through real
child sessions, report parsing and grading.

```sh
bun packages/v2-preview/benchmark/scale-run.ts --mode qualify \
  --host "$HOST" --package "$BUNDLE" --study "$STUDY" --sizes 6,48,240
```

A live run reads the native OpenAI login from a private pipe. Never write the
export to disk or print it; keep shell tracing off.

```sh
"$HOST" auth export openai --standalone | bun packages/v2-preview/benchmark/scale-run.ts \
  --mode live --host "$HOST" --package "$BUNDLE" --study "$STUDY" \
  --model openai/gpt-6-luna --sizes 6,48,240 --auth-stdin --allow-model-calls
```

Each assignment gets a 40-minute deadline. Outputs are written once per
assignment; a study directory cannot be reused.

## Qualification

The scripted provider passed every assignment at 6, 48 and 240 records on
Windows 11 and on Linux (WSL Ubuntu, Bun 1.3.14) with OpenCode 2.3.2. At 240
records the team dispatched 26 sessions: 24 slice counters, one summing task
and its checker.
