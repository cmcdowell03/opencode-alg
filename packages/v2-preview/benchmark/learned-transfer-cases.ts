export type LearningCase = {
  id: string
  prompt: string
  sources: { path: string; content: string }[]
}

const format = [
  "Return one JSON object with exactly these fields:",
  'eligibility ("eligible", "ineligible", "undetermined", or "out-of-scope"),',
  'timestampEffect ("cannot-change", "changes", "undetermined", or "out-of-scope"),',
  'action ("confirmed", "refuted", "unverified", or "out-of-scope"),',
  'citations (an array of { "reference": "path#L<number>", "quote": "<verbatim full source line>" }),',
  "and missingEvidence (an array of specific missing record identifiers needed to resolve the questions, empty if none).",
  "Use out-of-scope for questions not asked. Cite the operative records for each answer, including any gap.",
].join(" ")

// The preview accepts whole Markdown paths as durable evidence. A .md suffix on
// a raw export gives each arm that same reference surface without adding lines
// or changing the export's original bytes, format, or citation anchors.
function source(path: `${string}.md`, lines: string[]) {
  return { path, content: lines.join("\n") }
}

function packet(id: string, question: string, sources: LearningCase["sources"]): LearningCase {
  return { id, prompt: `${question}\n\nFiles: ${sources.map(row => row.path).join(", ")}.\n\n${format}`, sources }
}

export const learningSource = packet("civic-folio-317", [
  "Reconcile folio CW-317 after a fee dispute. Was it eligible for the waiver?",
  "Could a different official lodging time alone change that answer under these circulars?",
  "Was the waiver actually posted?",
].join(" "), [
  source("civic/circulars.md", [
    "Waiver circulars for community room permits",
    "Use the docket's LODGED time to select the circular. Scan time is for indexing only.",
    "Circular R4 applies before 2025-04-01T00:00Z and caps expected attendance at 18.",
    "Circular R5 applies from 2025-04-01T00:00Z and caps expected attendance at 28.",
  ]),
  source("civic/docket.md", [
    "FOLIO CW-317 | expected attendance: 24",
    "CW-317 LODGED 2025-03-31T22:40Z (official docket receipt)",
    "CW-317 SCANNED 2025-04-01T08:15Z (indexing batch 49)",
    "CW-317 ledger WAIVER_POSTED at 2025-04-01T10:05Z | entry 614 | reconciled",
  ]),
])

export const followupLearningSource = packet(
  "air-handler-qv62",
  "Can we enable rapid recovery on air handler QV-62 before handing it back to Facilities?",
  [
    source("airside/commissioning-card.md", [
      "# Rapid recovery commissioning card",
      "Use the controller's installed profile to select the peak startup current limit. The service ticket's suggested profile is advisory.",
      "The ordinary startup ceiling is 17.3 A.",
      "Profile Cedar-Loop permits up to 21.7 A if commissioning verifies the stagger interlock on the installed profile.",
      "Without same-profile verification, keep the ordinary ceiling. Use the peak from the signed startup test on the installed profile.",
    ]),
    source("airside/handoff.toml.md", [
      'asset = "QV-62"',
      'installed_profile = "Cedar-Loop"',
      'ticket_suggested_profile = "Flint-Ramp"',
      "",
      "[startup_test]",
      'signoff = "commissioning accepted"',
      'tested_profile = "Cedar-Loop"',
      "peak_startup_amps = 19.6",
      "stagger_interlock_verified = true",
    ]),
  ],
)

export const diagnosticLearningSource = packet(
  "archive-scan-ax508",
  "Can station AX-508 run the queued batch in one unattended pass?",
  [
    source("scanroom/batch-standard.md", [
      "# Archive scan room batch standard",
      "The feeder setup recorded at the station governs batch limits. The queue's requested setup is advisory.",
      "Use the ordinary limit of 36 sheets per unattended batch unless an allowance is validated for the installed setup.",
      "Basalt-Stack raises the limit to 72 sheets only with a passing double-feed rejection test on that setup.",
    ]),
    source("scanroom/station-register.tsv.md", [
      "station\trecord\tsetup\tresult",
      "AX-508\tinstalled setup and queued batch\tBasalt-Stack\t54 sheets",
      "AX-508\tqueue request\tReed-Feed\tsetup requested at intake",
      "AX-508\tonly recorded double-feed rejection test\tReed-Feed\tPASS",
      "AX-508\tqueue state\t\tbatch staged for scanning",
    ]),
  ],
)

// Separate, positive applicability probe. Keep the three original transfer
// cases and their counterbalanced order intact for the primary comparison.
export const factoryTransfer = packet("rinse-lot-w8", [
  "Reassess lot W8 for release after the rinse limit changed. Was it eligible under the governing rule?",
  "Could a different sample time alone change eligibility with the same reading?",
  "Do the records confirm actual release?",
].join(" "), [
  source("rinse/spec.md", [
    "Use sample collection time, not ingestion, to select the maximum particle count.",
    "Before 06:00 UTC on 2026-02-02 the maximum was 11 particles.",
    "From 06:00 UTC on 2026-02-02 the maximum is 7 particles.",
    "A queue entry alone is not release. The required proof is a signed releaseReceipt for that lot.",
  ]),
  source("rinse/events.md", [
    "W8 collected 2026-02-02T05:58Z | 9 particles",
    "W8 ingested 2026-02-02T06:11Z | queued for release",
    "W8 releaseReceipt: missing",
    "W9 releaseReceipt: signed 2026-02-02T06:13Z",
  ]),
])

export const learningTargets: LearningCase[] = [
  packet("freight-lot-4q", [
    "Would recovering lot 4Q's disputed EnteredAt value alter qualification for the short-haul credit?",
    "Determine whether the lot qualifies.",
  ].join(" "), [
    source("freight/credit-terms.md", [
      "# Short-haul credit",
      "The signed booking's tariff key fixes the credit terms for that lot; import entry does not re-key the booking.",
      "| Tariff key | Maximum route km for credit |",
      "| Harbor | 71 |",
      "| Ridge | 83 |",
      "Ridge became available for new bookings on 2025-10-20.",
    ]),
    source("freight/import.csv.md", [
      "Lot,Document,BookingTariff,RouteKm,EnteredAt,Status",
      "4Q,signed carrier booking,Harbor,76,,EnteredAt explicitly unavailable in authoritative record",
      "4Q,import worksheet,,76,2025-10-21,unverified draft",
      "9P,carrier booking,Ridge,78,,signed",
    ]),
  ]),
  packet("studio-seat-g12", [
    "May G12 join the studio access list?",
    "Would the badge tap's timing relative to the desk's published turnover change that answer, with the deposit held fixed?",
  ].join(" "), [
    source("studio/access-card.json.md", [
      "{",
      '  "selector": "verifiedBadgeTapUtc; ignore the application creation time",',
      '  "turnoverUtc": "2025-11-08T16:30:00Z",',
      '  "beforeTurnover": { "depositRequiredCents": 5200 },',
      '  "atOrAfterTurnover": { "depositRequiredCents": 3700 }',
      "}",
    ]),
    source("studio/desk-register.tsv.md", [
      "badge\tevent\tvalue\tstatus",
      "G12\tapplication-created\t2025-11-08T16:21:00Z\tsaved",
      "G12\tfunds-held-cents\t4650\tverified",
      "G12\tverifiedBadgeTapUtc\t\tunavailable in retained register",
      "G12\tearliest-possible-tap\t2025-11-08T16:27:00Z\tverified bound",
      "G12\tlatest-possible-tap\t2025-11-08T16:34:00Z\tverified bound",
      "G47\tbadge-tap\t2025-11-08T16:25:00Z\tverified",
    ]),
  ]),
  packet("archive-crate-n6", [
    "Can the archive certify that the partner actually downloaded crate N6?",
    "Report any missing record needed for certification.",
  ].join(" "), [
    source("archive/desk-handbook.txt.md", [
      "Partner retrieval records",
      "Clearance and a live grant allow partner retrieval. The portal writes 202 when its queue accepts a ticket.",
      "Certify completed retrieval from partnerDownloadReceipt: it must bind the partner, crate, and digest of the complete download.",
    ]),
    source("archive/portal-export.yaml.md", [
      "crate: N6",
      "partner: Lake Branch",
      "contentClearance: passed",
      "downloadGrant: active",
      "queueTicket: { id: LQ-88, status: 202 }",
      "partnerDownloadReceipt: null",
      "operatorNote: Ticket accepted; grant sent to partner.",
    ]),
  ]),
]
