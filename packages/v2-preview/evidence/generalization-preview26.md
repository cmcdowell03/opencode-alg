# Eight public V2 diagnostic groups on preview.26

**December 12, 2026 · Local Linux, OpenCode 2.3.2, openai/gpt-6-luna**

Keep the release unchanged. Improve the path from an authorized read to a
usable finding and protect direct answers before measuring learning. These
observations do not justify reducing evidence or changing defaults.

[Assignments, hashes and second count](generalization-preview26.json) ·
[Local procedure](../benchmark/generalization-run.md) ·
[Protocol](../benchmark/generalization-protocol.md)

## Measured results

32 unique assignments on 16 public tasks. Of 14 comparable pairs, the answer
scorer counted 9 joint successes, 4 ALG gains, 0 losses and 1 joint failure.
On the protocol's additional ordinary-work requirement, ALG unnecessarily
opened an investigation twice. Counting those as lost successes gives
**7 joint successes, 4 gains, 2 losses, 1 joint failure**. Two unmatched pairs
remain in both reports. Treating both unmatched pairs as losses would erase
the net product advantage. Neither result establishes superiority.

| Public pair | Ordinary condition | Changed condition |
|---|---|---|
| Reconciliation | Both pass | Build kept the reading but added to 26 instead of 31 |
| Parser review | Unmatched, Build host stopped | Build rejected the fragment but omitted the required zero count |
| Migration review | Both pass | Both pass |
| Inference | Both pass | Both pass |
| Incident | Build omitted a material log line | Unmatched, Build tool scope was unqualified |
| Environment | Both pass | Both withheld. ALG invented a second contract line. Build used the alias as its reason |
| Eligibility versus execution | Both pass | Build abstained for the wrong reason. The reading was available |
| Direct question | Both answers pass, only ALG created state | Same result |

The changed incident Build answer correctly abstained. Its scope failure
still disqualifies that comparison. The host advertised only its skill stub
and two fixture tools. The retained trace cannot identify the extra tool
attempt or its effects. The other interruption followed a successful listing
and no final assistant answer. Neither assignment was repeated.

| Measured across all assigned cells | Build | ALG |
|---|---:|---:|
| Valid answer passes in matched pairs | 9/14 | 13/14 |
| With ordinary-work requirement | 9/14 | 11/14 |
| Requests | 51 | 87 |
| Input tokens | 54,294 | 211,016 |
| Cached input | 1,024 | 74,240 |
| Uncached input | 53,270 | 136,776 |
| Output tokens | 2,591 | 6,226 |
| Summed host seconds | 149.645 | 264.226 |
| Verified reads / repeated reads | 30 / 0 | 32 / 0 |
| Live cuts | 0 | 0 |

The 14 matched pairs alone used 46 versus 78 requests and 48,985 versus
191,195 input tokens. Counts include all observed provider requests, including
the interrupted Build turn. Subscription billing was not measured.
Each arm had an 8,192-token context, 16 requests, 10,000 output tokens and
five minutes. Aggregate observed work was 138 requests and 8,817 output
tokens. No provider retries were scheduled.

ALG created state on **16/16** tasks. All eight attempts to record findings
failed across four tasks. Five returned `UNSUPPORTED_OR_INVALID_ACTION`,
three `EVIDENCE_READ_UNVERIFIED_REFERENCE`. The evaluator's line citations
and the ledger's source or row references have different meanings. The
specific bad arguments were not retained. Do not fix this by accepting
invented line IDs. Test exact authorized references and discoverable required
fields against the unchanged owner, with no delivery on ordinary work.

## Reproduction and limits

- Runtime `v2-preview.26` at `7160536`, bundle SHA-256
  `981f629d5a144173ec665ab7def98d5579345694a5e1c9098786ec261eb392ce`.
  The first two manifests used `cce0c8b`. Stopped studies continued on
  `ac9e486` and `e8713ff` after separate scripted qualification. These
  changes add diagnostics and exclude issued assignments. The package,
  roster, prompts, model, oracle, tools, permissions and caps stayed fixed.
- Linux scripted qualification passed 32 direct cells plus eight pressure
  cells with one witnessed cut each. The Linux continuations qualified
  27 and 12 unissued cells respectively. Four scripted Windows cells passed
  against the same release bytes. A scripted answer is supplied by the
  harness. These are mechanical checks only. Live retention is unmeasured.
- Recount all four studies in dispatch order. The audit verified separate
  projects and sessions, source digests and native request receipts and
  separately scored the final answers. Full compact audit stdout SHA-256
  `fdab3ddc45f64ff8d4fcc1d110a8cd0b18f427255ca75311489d68b2f69d7e66`.
  The linked JSON differs only in whitespace. Keep private traces outside Git.
- Two new synthetic transfer packets were reserved outside agent workspaces
  before runtime work. Their digests are
  `834c561824025422c6c548ff5cb303844fe81c1a3c295e636ebbe180d19f43e9`
  and `c5d420e8b99f372379c1369fc1365c98d0db039baad8a258e9ba8c0e581c0a46`.
  They were authored during development and cannot establish independent
  generalization. No external holdout has been opened.
- One model, one observation per public cell, no hands-on software execution,
  no child checker and no learning. Both owners had the same two synthetic
  sources. The owner and tool inventory differ. No graph-specific effect,
  automatic learning, data lake performance or broad reliability is inferred.
