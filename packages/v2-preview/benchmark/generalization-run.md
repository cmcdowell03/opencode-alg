# Running the public V2 comparison

The baseline is a read-only comparison of stock Build and the installed
preview Orchestrator with a graph and method learning disabled. It uses
the existing native OpenCode provider adapter. No runtime code chooses a
model. Each host receives a new project, a new session, an isolated profile
and two synthetic sources. No write access to the checkout or evaluator
is granted. The role, tool and source receipts are checked after each turn.

The cases test review decisions. The parser and migration cases do not test
patches or deployment. The closed answer format measures exact decisions,
reasons, quantities and row coverage. A correct quantity with a wrong reason
fails. A complete list of lines does not prove comprehension. Track tool
refusals, unneeded investigations and durable writes separately from answer
quality. No independent child is assigned to either arm.

## Local sequence

From the repository root use a fresh private study directory outside the
plugin and agent projects, an absolute path to an OpenCode 2.3.2 binary and
a staged release directory containing `package.json` and `dist/index.js`.
Choose the model explicitly. The native adapter currently supports the
OpenCode OpenAI login. Scripted qualification uses a local responder.
Run the following in Bash with the paths and model already defined.

```bash
set -eo pipefail
umask 077
B=packages/v2-preview/benchmark
args=(--host "$HOST" --package "$BUNDLE" --study "$STUDY" --model "$MODEL" --cohort first)
bun test "$B/generalization.test.ts"
bun "$B/generalization-run.ts" --mode qualify "${args[@]}"
bun "$B/generalization-run.ts" --mode recount --study "$STUDY"
```

Check `plan.json` and `freeze.json`. The `first`, `remaining` and `pressure`
cohorts contain 4, 28 and 8 assignments respectively. Use a different study
directory per cohort. Each native assignment permits at most 16 requests,
10,000 output tokens and five minutes. Qualification supplies the reference
answer after observed tool use. Its pass count is a transport check only.
The pressure cohort adds three distraction turns to each intake and final
answer. Count a cut only when the summary is observed on a later root call.

Live execution is optional, consumes model quota and requires explicit
flags. Use a private pipe with shell tracing off. Do not persist or print
the exported login. Keep all local study files private.

```bash
set +x
"$HOST" auth export openai --standalone |
  bun "$B/generalization-run.ts" --mode live "${args[@]}" --allow-model-calls --auth-stdin
bun "$B/generalization-run.ts" --mode recount-live --study "$STUDY"
```

A recount can run offline. The study is single-use. An existing slot
directory without a valid terminal receipt is an unknown outcome. Never
reissue it. Review a terminal apparatus failure before doing more work.
For a verified stopped prefix, specify a new study with `--prior "$STUDY"`
during both qualification and live execution, with the original cohort,
model, package and limits. Only previously unissued rows are eligible.
The parent report must still match its receipts and a single exclusive
continuation marker prevents competing dispatches. Unmatched rows stay in
the denominator. Never replace them with results from another run.

Run `bun "$B/generalization-audit.ts" "$FIRST" "$REMAINING"` with any
continuation directories appended in dispatch order. The independent reader
checks every reservation, terminal digest, source witness, request charge
and assignment identity. It scores the answer separately from admissibility,
using a second table of expected outcomes. A scope failure still blocks the
comparison even when the final answer was correct. Only share the sanitized
count report. Raw observations, generated text, host identities and
credentials must stay out of the repository.
