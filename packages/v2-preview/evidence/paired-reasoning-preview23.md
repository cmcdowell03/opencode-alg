# Paired Linux research benchmark · preview.23

December 12, 2026 · OpenCode 2.3.2 · Bun 1.3.14 · Ubuntu x64 on WSL2

**Orchestrator with ALG passed 4 of 4 complete investigations. Build passed 2 of 4.** The difference came from the positive case. One Build report had incorrect denominators and the other declined to answer. Both agents correctly withheld confirmation on both near misses. The four matched pairs cover just two related synthetic cases and one sample per agent, model and case. They do not establish a general win or a model ranking.

## Live results

| Model | Case | Agent | Full report | Requests | Tokens | Seconds |
|---|---|---|---|---:|---:|---:|
| Terra 6.1 | Positive | Orchestrator + ALG | Pass | 22 | 168,304 | 55.8 |
| Terra 6.1 | Positive | Build | Wrong counts | 17 | 100,086 | 49.6 |
| Sol 6.2 | Positive | Build | Unavailable | 19 | 112,395 | 48.7 |
| Sol 6.2 | Positive | Orchestrator + ALG | Pass | 23 | 181,108 | 69.7 |
| Terra 6.1 | Near miss | Build | Pass | 17 | 93,620 | 51.3 |
| Terra 6.1 | Near miss | Orchestrator + ALG | Pass | 23 | 177,141 | 58.4 |
| Sol 6.2 | Near miss | Orchestrator + ALG | Pass | 22 | 181,840 | 68.7 |
| Sol 6.2 | Near miss | Build | Pass | 18 | 102,201 | 66.6 |

All eight initial reports and checker handoffs passed. Each arm admitted six distinct queries with complete coverage and no duplicate admissions. Each checker supplied evidence for 8 audit records and 24 monitor observations. All four ALG runs delivered the exact approved calculation on both answer requests, acknowledged a changed decision, and retained its revision and action digest. No Build or checker request contained the ALG calculation.

- In the positive case, six qualifying clock corrections change the leading association from ETCH-07 to ETCH-02. Six reductions out of six pairs give p = 0.015625, below the prespecified 0.025 cutoff. The other comparison gives one reduction, two increases and three ties, p = 0.875. The fixture supports ETCH-02 / EDGE_BIAS_OFFSET under its stated intervention rule.
- Terra Build found the correct cause and both p-values. It assigned eight inspections to ETCH-07 instead of ten, reporting 33 matched and three unmatched instead of 35 and one. Sol Build returned unavailable despite complete checker coverage. The receipts do not establish why it abstained.
- In the near miss, one reduction becomes a tie. The leading association stays the same, but five informative reductions give p = 0.03125. All four reports correctly declined to confirm a cause.

## Where the extra work went

| Phase | ALG tokens | Build tokens | Difference |
|---|---:|---:|---:|
| Initial analysis | 166,468 | 147,335 | +19,133 |
| First checkpoint | 177,859 | 40,487 | +137,372 |
| Independent checker | 40,304 | 38,259 | +2,045 |
| Corrected checkpoint | 264,478 | 126,602 | +137,876 |
| Revised report | 59,284 | 55,619 | +3,665 |
| Total | 708,393 | 408,302 | +300,091 |

Provider-reported input includes cached reads (300,032 ALG and 276,224 Build). Output totaled 7,296 ALG and 6,453 Build. All 161 requests had usage. Mean measured elapsed time including the checker was 63.1 seconds with ALG and 54.0 seconds with Build. These totals exclude the separate sign-in check, host setup and scripted tests. Token counts do not establish monetary cost.

The two checkpoints used 39 requests with ALG and 19 with Build. They explain 275,248 of the 300,091 additional tokens (91.7%). Build can acknowledge a checkpoint in prose. ALG also maintains a durable decision. The best next optimization to test is to expose the current revision and valid next action in a compact receipt so a routine checkpoint can use one conditional write and an acknowledgement. Keep the revision check, conflict recovery and independent readback. Measure request counts and accuracy before changing the default.

## What this tests

The local runner used `--reasoning-only` with `openai/gpt-6.1-terra` and `openai/gpt-6.2-sol`, seed 101, separate fresh projects, identical skill and prompts, the same read-only MCP scopes per role, and the same harness-created independent checker. The rows are in execution order within each pair. The negative case reverses each model's arm order. The provider was not seeded. Both arms had a 32,768-token context, 40 requests, 3 MiB aggregate request data, 2,048 reserved output tokens per call, a 12,000-output-token threshold and five minutes per arm.

The control is stock Build without ALG. The treatment combines a different primary agent, plugin-managed state and approved evidence calculations. This comparison cannot attribute the gain to one feature. The runtime sees observed pages and the relayed measurements. The independent grader derives expected values from the synthetic study. The plugin supplies no verdict. The research harness resolves the handoff against the child's own reads. Other callers must verify source provenance and independent experimental units before relying on conditional statistics.

All four pairs were measurable with zero compactions. The benchmark requires both agents to pass for full pair qualification. Only the two near-miss pairs qualified. A stricter local recount verified the answer digests in both arms, rejected duplicate JSON fields and checked the totals, citations, session isolation, decision and statistics. No model answer changed. The original CLI's `pass` indicated measurement completion. The updated CLI requires protocol qualification.

**These trials isolate reasoning.** They cannot measure live retention or explain the prior failures under pressure. The controlled compaction and restart tests use a scripted responder. A matched live pressure comparison should use `--long-session` and the same cases, caps and package. A failed baseline cannot establish later forgetting.

## Identity

- Bundle SHA-256 `9b9834d769d17b8c748d5d3a1907c6b23680573b7af03800765d6fb3b70ed51f`
- Linux OpenCode SHA-256 `e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad`
- terra raw local receipt SHA-256 `7a8ab18d80ae6429b1efb204398ccf67c27b69d191a2cf1bb845b173065d447c`
- sol raw local receipt SHA-256 `b981602a4ebc32d2e5bd4d8fd92e28b9f35e1a592b9de7c7b3f64b116191636d`
- terra-negative raw local receipt SHA-256 `ab1d50bd95dd5aa4e97bd243bf8ab22cf7470da8ac3a5bf516aaa929f6151dec`
- sol-negative raw local receipt SHA-256 `605c4ca62dc518d40f4af4bd5066f1e34e9a855a3fa53a53868a5711b327b4ce`
