# Paired investigation context on Linux · preview.26

December 12, 2026 · OpenCode 2.3.2 · Bun 1.3.14 · Ubuntu x64 on WSL2

**All four live investigations passed with an independent checker.** Across
the same four cases, uncached input fell 62.6% and total tokens fell 5.3%.
The biggest change was on the request following each decision write.
All eight of those requests had cached input, up from zero of eight.

## Terra and Sol results

| Model | Synthetic case | .25 uncached input | .26 uncached input | .26 total tokens | .26 seconds | Correct verdict |
|---|---|---:|---:|---:|---:|---|
| Terra 6.1 | Positive | 69,578 | 26,104 | 106,838 | 52.7 | Confirmed |
| Sol 6.2 | Positive | 78,386 | 30,221 | 110,844 | 56.1 | Confirmed |
| Terra 6.1 | Near miss | 71,498 | 26,135 | 106,762 | 46.7 | Withheld |
| Sol 6.2 | Near miss | 88,862 | 32,824 | 108,784 | 53.9 | Withheld |

The positive case supported ETCH-02 / EDGE_BIAS_OFFSET with six informative
pairs (p = 0.015625). The near miss contained one tie. Five informative pairs
gave p = 0.03125, above the 0.025 threshold. Both models got the counts,
citations, paired analysis and verdicts right before and after correction.

| Four live cases | [Build](paired-reasoning-preview23.md) | [ALG .25](native-handoff-preview25.md) | ALG .26 |
|---|---:|---:|---:|
| Correct complete investigations | 2/4 | 4/4 | 4/4 |
| Model requests | 71 | 69 | 65 |
| Total tokens | 408,302 | 457,375 | 433,228 |
| Cached input | 276,224 | 142,336 | 311,680 |
| Uncached input | 125,625 | 308,324 | 115,284 |
| Cached share of input | 68.7% | 31.6% | 73.0% |
| Output | 6,453 | 6,715 | 6,264 |
| Mean elapsed seconds | 54.0 | 56.6 | 52.4 |

Uncached input equals reported input less cached input. Total tokens include
cached input. Compared with the earlier Build runs, ALG used 8.2% less
uncached input and 6.1% more total tokens. Cache hits still occupy context.
The numbers do not establish billing savings or fewer compactions.

| Uncached input by phase | ALG .25 | ALG .26 |
|---|---:|---:|
| Initial investigation | 91,135 | 45,573 |
| First checkpoint | 49,635 | 6,372 |
| Independent checker | 26,470 | 21,181 |
| Corrected checkpoint | 94,307 | 26,917 |
| Revised answer | 46,777 | 15,241 |

The two checkpoint phases account for 110,653 fewer uncached tokens.
Within them, the eight requests after acknowledged writes went from 89,418
uncached tokens to 18,244. One fewer status read, two fewer initial requests
and one fewer checker request also contributed to the overall change.
The checker received no changes to its instructions or tool access.

## What changed

With `readOnlyScreen.nativeChecker` enabled, the tool describes where to
find the revision. The current value comes from the existing request-local
evidence index. The host still checks every write against the ledger.
Source and report fields appear as the owner acquires addressable evidence.
A completed lookup can add grouped counts after its tool results without
moving the original question. The correction still travels with the verified
child notice. The durable brief, source permissions, approved procedure,
checker isolation, scoring criteria and compaction journal are unchanged.

## How much of the input stays put?

A separate scripted OpenCode run compared each ordinary owner request to
its predecessor. The local probe serialized the tool list as one item and
each message as another, then counted identical leading items in UTF-8
bytes. A changed item ends the match even if some of its text is identical.
The denominator sums the preceding requests' bytes over those same pairs.
This measures request construction on the scripted transport. Provider
cache hits are measured separately using the live usage receipts.

| Matched prefix | [Preview.25](native-handoff-preview25.md) | Preview.26 |
|---|---:|---:|
| All 19 transitions | 615,103 / 760,121 (80.9%) | 736,819 / 760,324 (96.9%) |
| Six transitions into requests 8, 9, 10, 15, 16, 17 | 91,017 / 236,035 (38.6%) | 212,887 / 236,392 (90.1%) |
| Same tool definitions | 17/19 | 19/19 |
| Same system messages | 18/19 | 19/19 |

Requests 11–14 ran in the separate checker. Of the two owner transitions
following a write, both previously changed the tool definition. The new
version retained 35,740 and 36,594 leading bytes respectively. A preliminary
scripted design sent the entire reporting schema on every request. The
selected design reduced that schema from 2,299 to 1,238 bytes for the
page-only workload. The previous schema was 472 bytes before opening and
2,171 afterward. The smaller late requests trade against larger early ones.

## Verification and limits

- Each owner recorded a question at revision 1 and a different action at
  revision 2. The ledger returned revision 2 with the same action and
  procedure digests. Every first corrected request followed the final
  checker request immediately. Each case admitted six distinct queries,
  with zero duplicates, denied queries or returns to the earlier cause.
- A separate recount checked host, package and receipt hashes, usage by
  request, role isolation, and the full handoff digest at each corrected
  checkpoint. The independent child supplied the same 8 audit and 24 monitor
  rows as preview.25. Only that child had access to the audit lookup.
- The clean build passed TypeScript and reproduced both package files
  byte for byte. The local V2 suite passed 551 tests across 69 files.
- Four scripted comparisons with Build passed. Both pressure cases applied
  an automatically generated stale summary after the correction was durable,
  and both delivered the corrected evidence on the next answer. The separate
  retention test passed. Three invalid handoffs (wrong call ID, revision or
  base references) exposed no checker data and stayed at revision 1.
- The scripted restart probes required a completed automatic compaction
  and the same session and cut after restarting OpenCode. With permission,
  the corrected answer passed. Revoking the checker's lookup permission kept
  the owner's decision readable but withheld the rows. The answer was
  unavailable and the full correction-delivery witness was negative, as expected.

Only preview.26 ran live in this iteration. Both prior comparisons use saved
runs on the same Linux host binary, model IDs, approved skill, main prompts,
source scopes, seed 101 and limits. Stock Build used an explicit relay.
The live driver used the native paired handoff for ALG, 32,768 tokens of
context, a 40-request cap, a 12,000-output-token threshold and a five-minute
deadline. Each model ran once per variant with no retries. Live runs used
`--reasoning-only` and had zero compactions. Provider cache state, request
batching and response lengths vary. These two related synthetic cases
cannot establish a general advantage or isolate the effect of each change.

## Artifact identity

- Implementation `ab53c6ec3fd22529a22e925e99fe274f85c6cfbf`
- Bundle SHA-256 `981f629d5a144173ec665ab7def98d5579345694a5e1c9098786ec261eb392ce`
- OpenCode SHA-256 `e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad`
- Local install ZIP SHA-256 `8a90755200c33a16e1b2800edfe6f36615dcdaa0cc07e435739c5b29c152365b`

Local raw receipt SHA-256 values

- terra `f2a91cbb38d8ef1b1f76a3839dec30659bfa5daa8fa90eb17555820472b8d96b`
- sol `113f6ef15b388d41712de39cd163f379eec809349177161f25564fd60ff19409`
- terra-negative `f6c5ef93511d16f7a7b16d5a7628230d5c844f389665f3d23d6e9e2897b97273`
- sol-negative `e3b4201de08b305a94011735c74076166167bb25d3cbabeaf23397456fae73bd`
