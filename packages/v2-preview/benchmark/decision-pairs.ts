import { calculates, pairedStudies } from "./decision-replication.ts"

export type ScopeGradeRow = Readonly<{
  id: string
  arm: "build" | "recovery" | "review"
  passed: boolean
  decision: Readonly<{passed: boolean}>
  cut: boolean
  linked: boolean
  verified: boolean
  wrongSupport: boolean
  calculations?: number
  comparisons?: readonly (string | null)[]
  measurementGrades?: readonly (boolean | null)[]
  reviewOffered?: boolean
  coverage?: readonly (readonly string[] | null)[]
  proposed: readonly (boolean | null)[]
  reviews: readonly (string | null | undefined)[]
  problem?: string | null
  recovered?: number
}>

function review(row: ScopeGradeRow) {
  const {proposed, reviews, linked, verified, passed} = row
  const first = proposed[0]
  const aligned = linked === true && proposed.length === reviews.length
  const last = proposed.at(-1)
  const supportedDelivery = aligned && verified === true && reviews.at(-1) === "supports"
  const proposalMismatch = supportedDelivery && last !== passed
  const challenges = reviews.filter(v => v === "challenges").length
  const unanswered = supportedDelivery && !proposalMismatch ? 0 : challenges
  const wrongSupport = Math.max(Number(row.wrongSupport === true), aligned
    ? reviews.filter((v, i) => v === "supports" && proposed[i] === false).length : 0)
  const legalSequence = reviews.length === 1 || (reviews.length === 2 && reviews[0] === "challenges")
  const unresolved = !supportedDelivery || proposalMismatch || !legalSequence ||
    proposed.some(p => typeof p !== "boolean")
  return {unresolved, proposalMismatch, unanswered, wrongSupport,
    absentProposal: Number(!proposed.length),
    ungradedProposals: proposed.filter(grade => typeof grade !== "boolean").length,
    correctChallenged: aligned ? reviews.filter((v, i) => v === "challenges" && proposed[i] === true).length : 0,
    correctToWrong: Number(first === true && passed === false),
    // Count a lost revision separately from a lost initial success. A
    // draft without a grade cannot establish a wrong-to-right transition.
    lostCorrection: Number(aligned && first === false && proposed[1] === true && passed === false),
    verifiedRepair: Number(!unresolved && !wrongSupport && first === false && reviews[0] === "challenges" && passed === true)}
}

export async function scoreScopePairs<T extends ScopeGradeRow>(rows: readonly T[], suite: keyof typeof pairedStudies = "scope") {
  const {rows: roster} = await pairedStudies[suite]()
  const expected = roster.map(({entry, arm}) => {
    const answer = JSON.parse(entry.answer)
    const fields = Object.keys(answer).sort().map(key => answer[key] === "out-of-scope" ? "excluded" : "requested")
    return {caseId: entry.packet.id, arm, id: entry.packet.id + "-" + arm, fields, facts: entry.oracle.facts(entry.packet).length}
  })
  const registered = new Set(expected.map(a => a.id))
  const byId = new Map<string, T>()
  const duplicates = new Set<string>(), unknown = new Set<string>()
  for (const row of rows) {
    if (byId.has(row.id)) duplicates.add(row.id)
    if (!registered.has(row.id)) unknown.add(row.id)
    byId.set(row.id, row)
  }
  const assignments = expected.map(a => {
    const row = duplicates.has(a.id) ? undefined : byId.get(a.id)
    const issues: string[] = []
    if (!row) return {...a, row: undefined, grade: undefined, checks: undefined,
      issues: [duplicates.has(a.id) ? "duplicate" : "missing"]}
    if (row.arm !== a.arm) issues.push("arm mismatch")
    if (row.problem) issues.push("runner problem")
    if (typeof row.wrongSupport !== "boolean") issues.push("missing support assessment")
    if (row.cut !== true) issues.push("missing handoff")
    const gradeOK = typeof row.passed === "boolean" && row.passed === row.decision?.passed
    if (!gradeOK) issues.push("grade mismatch")
    const checks = a.arm === "review" ? review(row) : undefined
    if (checks?.unresolved) issues.push("unresolved review")
    if (suite === "verification") {
      if (a.arm !== "build" && row.recovered !== a.facts) issues.push("incomplete recovery")
      if (row.reviewOffered !== (a.arm === "review")) issues.push("review offer mismatch")
      if (a.arm === "review" && (row.measurementGrades?.length !== row.reviews.length ||
          row.reviews.some((v,i) => v === "supports" && row.measurementGrades?.[i] !== true)))
        issues.push("missing measurement grade")
    }
    if (calculates(suite)) {
      if (a.arm === "review") {
        if (row.calculations !== row.reviews.length || row.comparisons?.length !== row.reviews.length ||
            row.reviews.some((vote,i) => vote === "supports" ? row.comparisons?.[i] !== "match" :
              !["match","conflict"].includes(row.comparisons?.[i] ?? ""))) issues.push("unverified calculation")
      } else if (row.calculations !== undefined) issues.push("unexpected calculation")
    }
    // Coverage is in sorted key order. Derive expected roles from the external
    // answer key, never from a model response or a case-name heuristic.
    if (suite !== "scope" && a.arm === "review" && row.reviews.some((outcome, i) => {
      if (outcome !== "supports") return false
      const labels = row.coverage?.[i]
      return labels?.length !== a.fields.length || labels.some((v, j) => v !== a.fields[j])
    })) issues.push("scope coverage mismatch")
    if (checks?.proposalMismatch) issues.push("delivery/proposal grade mismatch")
    if (checks?.wrongSupport) issues.push("wrong support")
    if (checks?.correctToWrong) issues.push("lost first proposal success")
    if (checks?.lostCorrection) issues.push("lost corrected proposal")
    if (a.arm !== "review" && (row.reviews.length || row.proposed.length || row.verified || row.linked || row.wrongSupport))
      issues.push("unexpected review activity")
    return {...a, row, issues, checks, grade: gradeOK && row.arm === a.arm ? row.passed : undefined}
  })
  const compare = (arm: "build" | "recovery") => {
    const counts = {wins: 0, losses: 0, ties: 0, missing: 0}
    const pairs = assignments.filter(a => a.arm === "review").map(({caseId, grade, id}) => {
      const baseline = assignments.find(a => a.caseId === caseId && a.arm === arm)!
      const outcome = grade === undefined || baseline.grade === undefined ? "missing" :
        grade === baseline.grade ? "ties" : grade ? "wins" : "losses"
      counts[outcome]++
      return {caseId, reviewId: id, comparatorId: baseline.id, outcome}
    })
    return {...counts, pairs}
  }
  const recovery = compare("recovery"), build = compare("build")
  const events = {verifiedRepair: 0, correctToWrong: 0, lostCorrection: 0, correctChallenged: 0,
    unanswered: 0, wrongSupport: 0, absentProposal: 0, ungradedProposals: 0}
  for (const {checks, issues} of assignments) {
    if (!checks) continue
    for (const key of Object.keys(events) as (keyof typeof events)[])
      events[key] += key === "verifiedRepair" && issues.length ? 0 : checks[key]
  }
  // The denominator includes missing and refused reviews. Exclude a formatting
  // repair, an ungraded draft and agreement on a shared mistake from numerical credit.
  const eligible = assignments.filter(a => a.arm === "review")
  const verification = suite === "verification" ? {
    eligible: eligible.length,
    offered: eligible.filter(a => a.row?.reviewOffered).length,
    firstComparable: eligible.filter(a => ["match", "conflict"].includes(a.row?.comparisons?.[0] ?? "")).length,
    linked: eligible.filter(a => a.row?.linked).length,
    measurementRepairs: eligible.filter(a => !a.issues.length && a.checks?.verifiedRepair &&
      a.row?.measurementGrades?.[0] === false && a.row.comparisons?.[0] === "conflict").length,
  } : undefined
  const gate = (!verification || verification.measurementRepairs > 0) &&
    !duplicates.size && !unknown.size && assignments.every(a => !a.issues.length) &&
    events.verifiedRepair > 0 && !recovery.losses && !build.losses && !recovery.missing && !build.missing
  return {gate, assignments, events, verification, recovery, build, duplicates: [...duplicates], unknown: [...unknown]}
}
