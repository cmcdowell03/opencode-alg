import { defineCase } from "./decision-cases.ts"

export const transferDecisions = [
  defineCase("seed-library-match-h56", [
    "Was H56 eligible for the match under the governing schedule?",
    "Could moving only the settlement time to the other schedule change eligibility with the ledger fixed?",
    "Was the match actually credited?",
  ].join(" "), [
    { path: "seed-share/match-policy.md", lines: [
      ["settlement-clock", "Use the bank-signed settlement time to select the schedule. All times here are UTC."],
      ["net-per-sponsor", "Per sponsor, sum posted pledges, subtract posted reversals, and clamp at zero. Cap each sponsor's result before summing. Pending pledges do not count."],
      ["early-schedule", "Before 2026-05-08 12:00: cap each sponsor at 10 seeds; require a sum of at least 22."],
      ["late-schedule", "From 2026-05-08 12:00: cap each sponsor at 8 seeds; require a sum of at least 19."],
      ["credit-proof", "A reconciled wallet CREDIT_POSTED for the drive proves actual credit. Dashboard status is advisory."],
    ] },
    { path: "seed-share/settlement-log.md", lines: [
      ["settlement", "H56 bank-signed settlement: 2026-05-08 12:02."],
      [null, "H56 requested settlement 2026-05-08 11:48. Dashboard: credit failed. operatorNote: missing."],
      ["pledges", "H56 complete posted pledge ledger: Elm 9 and 6; Ash 10; Fir 7."],
      [null, "H56 pending: Elm 4; Yew 11."],
      ["reversals", "H56 complete posted reversal ledger: Elm 3; Ash 5; Fir 1."],
      ["wallet", "H56 reconciled wallet: CREDIT_POSTED."],
    ] },
  ], { eligibility: "eligible", timestampEffect: "changes", action: "confirmed", missingEvidence: [] }),

  defineCase("reading-room-opening-w27", [
    "Was W27 eligible to open given its logged coverage?",
    "Could two handover times consistent with the record give different eligibility with the coverage held fixed?",
    "Did W27 actually open to readers?",
  ].join(" "), [
    { path: "reading-hall/opening-charter.md", lines: [
      ["handover-clock", "Select the rule by signed handoverUtc; roster publication time has no authority."],
      ["joint-coverage", "All ranges share one minute clock and include the lower end only. Count service-window minutes with both roles covered and no outage, once per minute."],
      ["early-quorum", "Handover before 2026-09-14 08:00 UTC: require at least 18 joint minutes."],
      ["late-quorum", "Handover from 2026-09-14 08:00 UTC: require at least 19 joint minutes."],
      ["opening-proof", "The signed final door audit is authoritative. NEVER_OPENED certifies no public opening."],
    ] },
    { path: "reading-hall/coverage-and-door.md", lines: [
      ["handover-gap", "W27 handoverUtc: missing. Verified bounds 2026-09-14 07:57 to 08:02 UTC, inclusive."],
      [null, "W27 roster published 07:49 UTC; staff panel shows OPEN after a door rehearsal."],
      ["host-minutes", "W27 service window [10,35). Complete host coverage: [0,18), [14,31)."],
      ["desk-and-outage-minutes", "W27 complete desk coverage: [9,21), [19,36). Only outage: [16,19)."],
      ["signed-door-audit", "W27 signed final door audit: NEVER_OPENED."],
    ] },
  ], { eligibility: "undetermined", timestampEffect: "changes", action: "refuted", missingEvidence: ["handoverUtc"] }),

  defineCase("rehearsal-allocation-j39", [
    "Was J39 eligible for its requested room allocation?",
    "Could filling in only the unresolved approval time change that conclusion?",
    "Was the allocation actually activated?",
  ].join(" "), [
    { path: "studio-coop/allocation-bulletin.md", lines: [
      [null, "Superseded bulletin A: cap 8 blocks for approvals before 12:00 UTC and 6 blocks from 12:00 UTC."],
      ["supersession", "Bulletin B replaces A for all docket S4 requests, including those filed before B was posted."],
      ["class-cap", "B sets the cap by the request's stamped class: M gets 6 blocks, N gets 8. Approval time is used for display only."],
      ["block-rounding", "Omit canceled reservations. Round each remaining reservation up to whole 15-minute blocks, then sum. The sum must be at or below the cap."],
      ["activation-proof", "Only a signed roomActivation naming the request can establish activation. The schedule board is provisional."],
    ] },
    { path: "studio-coop/docket-s4.md", lines: [
      ["docket-and-class", "J39: docket S4; stamped class M. Filed before bulletin B was posted."],
      [null, "J39 approvalUtc: missing; known to fall between 11:54 and 12:07 UTC."],
      ["main-room", "J39 main room: 46 min active; 57 min canceled."],
      ["annex-and-completeness", "J39 annex: 31 min active. These main and annex entries are the complete reservation list."],
      [null, "J39 schedule board LIVE. J93 signed roomActivation present."],
      ["activation-gap", "J39 roomActivation: missing."],
    ] },
  ], { eligibility: "ineligible", timestampEffect: "cannot-change", action: "unverified", missingEvidence: ["roomActivation"] }),

  defineCase("orchard-relay-n82", "Does the N82 network qualify for a two-route relay?", [
    { path: "orchard-links/relay-standard.md", lines: [
      ["route-independence", "A relay requires two simple directed routes from S to T. The routes may share S and T only."],
      ["combined-budget", "Sum the edge costs of both routes; the combined budget is at most 9. Exclude every edge listed closed in the survey."],
      [null, "Travel between plots is often bidirectional. Route eligibility uses the listed directions."],
    ] },
    { path: "orchard-links/n82-survey.md", lines: [
      ["start-edges", "N82 complete directed edge survey begins: S to A (1), S to B (3), S to C (2)."],
      ["a-edges", "A to B (1), A to T (6), A to D (2)."],
      ["b-c-edges", "B to T (2), B to D (2), C to D (1), C to T (6)."],
      ["last-edges", "D to T (2). End of directed edge survey."],
      [null, "An older map marks C to D with a green flag."],
      ["closed-edge", "Current N82 closures: C to D only."],
    ] },
  ], { eligibility: "ineligible", timestampEffect: "out-of-scope", action: "out-of-scope", missingEvidence: [] }),
]
