# Checkpoint optimization on Linux · preview.24

December 12, 2026 · OpenCode 2.3.2 · Bun 1.3.14 · Ubuntu x64 on WSL2

ALG used **25.0% fewer tokens** on the four completed investigations. All four
passed the unchanged correctness checks. Three finished on the first attempt.
The first Sol positive attempt stopped before any checkpoint. A single replacement
completed that case. The interruption counts against end-to-end reliability.

## Live reasoning results

| Model | Synthetic case | ALG .23 tokens | ALG .24 tokens | .24 requests | .24 seconds | Historical Build tokens | Build outcome |
|---|---|---:|---:|---:|---:|---:|---|
| Terra 6.1 | Positive | 168,304 | 129,638 | 19 | 52.7 | 100,086 | Wrong counts |
| Sol 6.2 | Positive, replacement | 181,108 | 141,872 | 20 | 62.5 | 112,395 | Abstained |
| Terra 6.1 | Near miss | 177,141 | 129,648 | 19 | 59.7 | 93,620 | Pass |
| Sol 6.2 | Near miss | 181,840 | 130,421 | 19 | 70.3 | 102,201 | Pass |

Both models confirmed the positive case and withheld confirmation on the near
miss. Each admitted six distinct evidence queries without duplicate admissions.
Both checkpoint turns in every completed case used one successful
`set_next_measurement` and one acknowledgement. The first decision was revision
1, the correction changed its action digest at revision 2, and independent
readback matched revision 2 and the approved procedure. A question by itself
provides no evidence for a finding.

| Across four completed cases | ALG .23 | ALG .24 | Historical Build |
|---|---:|---:|---:|
| Requests | 90 | 77 | 71 |
| Total tokens | 708,393 | 531,579 | 408,302 |
| Input served from cache | 300,032 | 172,160 | 276,224 |
| Uncached input | 401,065 | 352,647 | 125,625 |
| Output | 7,296 | 6,772 | 6,453 |
| Checkpoint requests | 39 | 25 | 19 |
| Checkpoint tokens | 442,337 | 266,886 | 167,089 |
| Mean seconds | 63.1 | 61.3 | 54.0 |

Of 176,814 tokens saved, 175,451 came from the checkpoint phases. These phases
used 39.7% fewer tokens. Uncached input fell 12.1%. Cache reuse varied, so
these results do not establish a billing reduction. ALG still used 30.2% more
tokens than the prior Build control. This sample is too small to establish
general superiority or a speed improvement.

The new trace separates requests by the evidence visible to the root. Eight
initial requests used 74,844 tokens. Nine requests after the first checkpoint
but before the resolved correction was visible used 91,160. Eight correction
requests used 100,882. All three groups count. The next experiment should
measure whether the native child completion and resolved handoff can wake the
root just once without delaying a real correction or losing a checker failure.
The intermediate traffic is an observation, not a guaranteed saving.

## Scope and limitations

The [previous paired benchmark](paired-reasoning-preview23.md) supplies the
Build and ALG .23 baselines. Only the .24 Orchestrator ran again. The local
driver ran the repository's `runArm` in `--reasoning-only` mode. It checked the
previous prompt hashes, skill source and digest, workload seed 101, model ID,
OpenCode binary and limits for each comparison. The 32,768-token context,
40-request cap, 12,000-output-token threshold and five-minute arm deadline
were unchanged. The model responses were unseeded. Each run used a new project,
an independent checker, scoped evidence tools and the original grader.

The interrupted Sol request had HTTP 200 but no usable completion with usage.
The observer recorded 502. The receipt cannot determine the underlying cause.
The attempt took 38.5 seconds and reported 2,204 tokens for one of its two
requests. Complete-case totals exclude it, host setup and the sign-in probe.
The replacement used the same bundle, workload, limits and checks. No completed
case was repeated.

No live run observed a compaction. All four scripted comparisons passed on the
identical package. Both pressure cases applied a stale summary after the
correction was durable and passed the next answer check. The separate
retention control completed compaction, restarted OpenCode, delivered the
correction and verified durable readback. These controls test host mechanics
and cannot establish how a live model retains information across compaction.
Both TypeScript checks passed, along with 544 V2 tests and 88 shared
investigation tests on Linux.

## Reproducibility

- Linux OpenCode SHA-256 `e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad`
- Bundle SHA-256 `cfffc1076fc29aa4e5e739c64f1ba7a60f86aff4b84c54580c570d9d698c29ae`

Local raw receipt hashes in execution order

- terra `1ddac1cf1f007d7682c631644420b76d2dcd5b1cbbaf026da431a99c3c3a0c79`
- sol `6f678ea4d5f92f328b515363e8fe0931141048917929943e5884b3abd7abc6a7`
- terra-negative `3d639c3bb7ca6302ac530e090131f5b3fb2e2d264a73057e1c7bb272a441afc0`
- sol-negative `8e381503202cb9e111366780fb69a2ff4984ffb845fb863795db89564204b13c`
- sol-replacement `20131d9376c60ff3ba63f27595a589cd57db6b3f167c33ba7362809cef2ceb9e`
