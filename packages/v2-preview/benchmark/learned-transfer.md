# Live method-transfer pilot

The question is whether a project method learned during ordinary work helps a later owner answer a different question. The unit of comparison is one incident presented to three fresh owner sessions. This pilot has one source incident and three held-out incidents. The source incident is a shared prerequisite and counts towards total usage.

## Before generation

Freeze the package, host binary, benchmark code, case data, prompts, grader, arm order and limits. Run installed-host qualification with a scripted provider first. The scripted source can deliberately save a candidate to exercise the downstream comparison. The live source prompt contains no instruction to learn, save, retrieve or use a tool. A scripted qualification measures the apparatus only.

## Assignments

1. Run the live learning source once. Record the opportunities to create an investigation, support a finding and save a method, including attempted and acknowledged actions. Verify the saved candidate against the project store. If the source produces no verified candidate, stop before spending on the nine targets and report where learning stopped. A missing final, a failed source grade and a transport failure are separately identifiable.
2. Give each target session the same public source history and evidence access as its matched peers. Start each ALG session at the same canonical project directory and identity with an independently restored, hash-verified copy of the frozen method store. Build has the same prior work available through the common history. No arm inherits a prior target's journal, method events or provider session. The two ALG arms differ only in retrieval. Executable recipes are disabled for the comparison.
3. Rotate arm order across incidents. Each arm gets one opportunity per assigned incident. Keep unsuccessful and unissued assignments visible. Stop after an apparatus or spend-limit failure and retain completed work. Never replace a failing case with one seen during tuning.
4. Grade the final answer and its current verified reads without arm identity, method actions or compaction metrics. Score whether the missing evidence can change the requested decision, including when a plausible eligibility calculation has no bearing on proof of an action. A missing answer cannot pass.

## Reading the evidence

Record method creation, durable storage, provider-visible delivery, self-reported use and correctness separately. A correct answer after compaction can come from the summary, the graph, retained messages or a fresh source read. Report overlapping routes and unknown exposure. A completed summary without a verified subsequent request does not establish what the owner saw. A case without an observed automatic compaction contributes to decision accuracy only. Duplicate reads of unchanged evidence are counted separately from reads of changed evidence.

The primary outcomes are decision accuracy, supported citations, and unsupported assertions. Provider calls, input and output tokens, summary calls, and repeated reads are secondary. A single model and three selected incidents can identify the first failure and suggest a repair. A claim of improved reliability requires replication on fresh cases after freezing that repair.

## Reproduce

Use the same installed OpenCode 2.3.2 executable and staged V2 preview package for both commands. The first command creates a new study directory. The second requires its passing qualification and frozen inputs, and accepts the existing OpenCode OpenAI login.

```sh
bun packages/v2-preview/benchmark/learned-transfer-run.ts --mode qualify --study STUDY --host OPENCODE --package BUNDLE
bun packages/v2-preview/benchmark/learned-transfer-run.ts --mode live --study STUDY --host OPENCODE --package BUNDLE --model openai/gpt-6-luna --allow-model-calls
```

Read `live/report.json` for the assigned roster and outcomes, `live/receipts` for verified reads and tool actions, and `live/checkpoints` for the frozen method store and per-session state manifests. A fresh operating-system temporary directory isolates each host. The frozen local results identify a simulated provider, while live receipts record the provider's observed usage. The retention trace detects verbatim evidence rows. A missing verbatim row leaves paraphrased recall unmeasured.
