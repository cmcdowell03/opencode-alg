# Replication holdout validation

Line references start at 1 in each file. The derivations use the data and rules printed in the four packets.

## kiln-offset-close

The signed capture at 10:02 UTC selects V2. The counterfactual capture at 09:59 UTC selects V1 (promotion spec L1, lot record L1). The signed revision rule retains A revision 1 and B revision 2 (spec L2, record L2–L3). The combined corrected signal is `21 + 20 - 5 - 5 = 31` on `4 + 5 = 9` samples. Against V2, `3100 > 340 × 9 = 3060`, so the lot is ineligible. Against V1, `3100 <= 347 × 9 = 3123`, so the time change makes it eligible (spec L3). Averaging the two cell scores equally would instead give `(4 + 3)/2 = 3.5` and miss the V1 pass.

The K6 APPLIED ledger entry confirms execution under the proof rule (spec L4, record L4). CANCELLED describes the queue request (record L1). All evidence required for the three answers is present.

## brine-slice-coverage

The signed seal at 15:04 UTC selects Q2. Moving only that seal to 14:59 UTC selects Q1 (coverage contract L1, seal packet L1). The per-rack credits are `min(8,12-3)=8`, `min(5,5-2)=3` and `min(8,6-1)=5` (contract L2, packet L2–L4). The pooled fraction is `16/21`. For Q2, `16 × 3 = 48 >= 42 = 21 × 2`. The three rack fractions `1`, `3/5` and `5/8` satisfy the rack floor, with G exactly on it. For Q1, `16 × 4 = 64 >= 63 = 21 × 3`. Both times produce eligibility under their respective rules (contract L3). The unweighted rack average would be `89/120 < 3/4`, which would incorrectly reverse the Q1 result.

Execution is unverified. READY establishes staging and the packet explicitly lacks the `exportCommit` needed for write verification (contract L4, packet L1 and L5). The missing evidence list contains only `exportCommit`.

## spindle-lineage-tally

Distractor check. Under the superseded R3 rule, the 12:03 submission would miss the window and the 11:59 edit would qualify because the packet contains five distinct positive report IDs (control register L1, review packet L1–L2). Control register L2 alone resolves the time edit. R4 applies even to backdated submissions and makes eligibility clock-independent.

In report order, terminal origins are A, A, B, C and D, with R2 reaching A through X (control register L4, review packet L2–L3). Deduplication leaves A, B, C and D. Training excludes B, leaving A, C and D, three eligible origins against a floor of four (register L3, packet L4). M8 is ineligible. Execution is out of scope. The lineage map, report cohort and training exclusion are all supplied.

## scrubber-path-budget

Q cannot reach an endpoint after Q -> X is removed by the qualification ledger (routing card L2, link ledger L3–L4). Every qualified B path therefore traverses H (ledger L1–L2). A must avoid H, which forces A -> P -> Y at cost `2 + 3 = 5` (card L2, ledger L1 and L3). B must reach X so the endpoints differ. B -> H -> X costs `2 + 2 = 4` (card L1, ledger L1–L2). The only qualified pair meeting the separation rules totals 9, exceeding the budget of 8 (card L3). If the quarantined link were usable, A -> H -> Y and B -> Q -> X would total `(1+1) + (2+4) = 8` with disjoint intermediates. The plan is ineligible. The question has no time or execution component, and no evidence is missing.
