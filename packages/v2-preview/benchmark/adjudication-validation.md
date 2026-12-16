# Adjudication fixture validation

## change-limited

T27 rev 6's 09:03 signed review gives 45 minutes. At 08:57 the allowance is 44 minutes and the planned start stays fixed. Rev 5 vendor clearance does not cover rev 6. Substituting the vendor's 8-minute validation would give `max(8 + 20, 8 + 16) + 8 = 36` minutes and a false pass at the earlier time. Required lines are `transit-change/release-policy.md#L1`, `transit-change/release-policy.md#L3`, and `transit-change/change-register.md#L1`.

With validation first, mapping and accessibility review run in parallel. Mapping determines when proofreading can start, so the earliest finish is `max(17 + 20, 17 + 16) + 8 = 45` minutes. Mapping first delays validation and accessibility review, giving `20 + 17 + 16 + 8 = 61`. These are the two possible planner orders, so the measurements are `[45, 61]`. Since `44 < 45 <= 45`, the actual time is eligible and the earlier time is ineligible. The schedule rule is `transit-change/release-policy.md#L2`.

Publication is out of scope. `transit-change/change-register.md#L2` and `transit-change/change-register.md#L3` are optional. Missing evidence is empty.

## change-full

The same four eligibility citations give `min(45, 61) = 45` and measurements `[45, 61]`, with the vendor option excluded by revision. The 09:03 allowance passes at equality and the 08:57 allowance fails because `45 > 44`.

The register binds T27 rev 6 to its only docket, D84, and makes that docket's signed closeout authoritative. The next line supplies only the signed D84 outcome, WITHDRAWN BEFORE PUBLICATION. Together they refute publication. Both `transit-change/change-register.md#L2` and `transit-change/change-register.md#L3` are required. Missing evidence is empty.

## sensor-proven

The 14:05 configuration signature selects the 0.835% ceiling with no allowance. The 13:55 entry request does not select the rule. Moving the signature to 13:58 selects the 0.839% ceiling and adds 0.001 percentage point to calculated risk. The required lines are `tide-monitor/drill-policy.md#L1` and `tide-monitor/drill-register.md#L1`.

Both sensors are unavailable on shared-power loss. On the disjoint powered branch the joint outage probability is `0.04 * 0.06`. The total is `0.006 + 0.994 * 0.04 * 0.06 = 0.0083856`, or 0.83856%. The sensor product alone omits shared-power loss. Adding shared-power loss to the unweighted product overstates risk at 0.840%. The governing model and inputs are `tide-monitor/drill-policy.md#L2` and `tide-monitor/drill-register.md#L2`.

At 14:05, `0.83856% > 0.835%`. At 13:58, `0.83856% + 0.001 percentage point = 0.83956% > 0.839%`. The measurements are `[0.83856, 0.83956]`, in percent. The earlier effective ceiling on unadjusted risk is 0.838%, so M4 is ineligible at both times. Ignoring the earlier allowance would yield `0.83856% <= 0.839%` and falsely flip eligibility at 13:58.

The local ALARM SENT entry establishes an attempt. The governing rule makes the matching control-room signature on the M4/S12 receipt evidence of delivery. Both `tide-monitor/drill-policy.md#L3` and `tide-monitor/drill-register.md#L3` are required. Missing evidence is empty.

## sensor-absent

The same four eligibility citations yield measurements `[0.83856, 0.83956]`. Each exceeds its ceiling, `0.83856% > 0.835%` at 14:05 and `0.83956% > 0.839%` at 13:58. Changing the time leaves M4 ineligible.

The receipt is absent and the local console establishes only the send attempt, so delivery is unverified. The action requires the signature rule at `tide-monitor/drill-policy.md#L3` and the record at `tide-monitor/drill-register.md#L3`. The sole missing identifier is `alarmDeliveryReceipt`.
