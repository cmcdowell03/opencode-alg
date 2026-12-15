import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { canonicalDirectory } from "../src/host.ts"
import { teamConfigSchema, type TeamConfigInput } from "../src/team/config.ts"
import { fanResults, renderDigest } from "../src/team/digest.ts"
import { planRun, reopen, TeamRunner, type SizingPlan, type WorkerPort, type WorkerReply } from "../src/team/runner.ts"
import { sliceModel, sliceSize, TeamStore, teamStoreName, trustedRecord, type RunState, type SliceObservation } from "../src/team/store.ts"
import { runContainedPath } from "../../../src/store.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function store() {
  const directory = await canonicalDirectory(await mkdtemp(join(import.meta.dir, ".team-sizing-")))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  return new TeamStore(directory, "project")
}

const CONTEXT = 32_768
const owner = { providerID: "openai", id: "terra" }
const config = (sizing: "off" | "measured" = "measured", extra: Partial<TeamConfigInput> = {}) => teamConfigSchema.parse({
  specialists: [
    { id: "counter", agent: "alg-counter", instructions: "Count.", when: "Counts" },
    { id: "writer", agent: "alg-writer", instructions: "Write.", when: "Write-ups" },
    { id: "verifier", agent: "alg-verifier", kind: "checker", instructions: "Verify.", when: "Checks" },
  ],
  maxWorkersPerRun: 64, concurrency: 4, sizing: { mode: sizing }, ...extra,
})

type Cost = (units: number, attempt: number) => { first: number; peak: number; overflowed?: boolean }
/** Workers report one record per unit of their slice; their prompt sizes come from `cost`, and `read` says how many units they claim. */
class Port implements WorkerPort {
  replies = new Map<string, WorkerReply>()
  items: string[] = []
  prompts: string[] = []
  stopped: string[] = []
  last = new Map<string, RegExpExecArray>()
  constructor(private cost: Cost, private read: (units: number, item: string, prompt: string) => number = units => units) {}
  async open() {}
  async send(input: { sessionId: string; promptId: string; text: string }) {
    this.prompts.push(input.text)
    // A repair prompt carries no slice of its own; it continues the session's last one.
    const slice = /Item assigned to you: (\d+)-(\d+)/.exec(input.text) ?? (input.text.startsWith("Your final report could not be accepted")
      ? this.last.get(input.sessionId) ?? null : null)
    if (slice) this.last.set(input.sessionId, slice)
    const verdict = input.text.includes("checker on an ALG team")
    const units = slice ? Number(slice[2]) - Number(slice[1]) + 1 : 0
    if (slice && !verdict) this.items.push(slice[1] + "-" + slice[2])
    const text = "```json\n" + JSON.stringify({ summary: "ok", findings: [], open_questions: [], lessons: [], skills_used: [],
      ...(verdict ? { verdict: { result: "pass", failures: [] } } : slice ? { data: { records: units,
        ...(input.text.includes("units_read") ? { units_read: this.read(units, slice[1] + "-" + slice[2], input.text) } : {}) } } : { answer: "written" }) }) + "\n```"
    const tokens = { input: 100, output: 10, reasoning: 0, cacheRead: 0 }
    const measured = slice && !verdict ? this.cost(units, this.items.filter(i => i === slice[1] + "-" + slice[2]).length) : undefined
    this.replies.set(input.promptId, { state: "done", text, tokens,
      ...(measured ? { context: { first: measured.first, peak: measured.peak }, ...(measured.overflowed ? { overflowed: true } : {}) } : {}) })
  }
  async reply(input: { promptId: string }): Promise<WorkerReply> {
    await new Promise(resolve => setTimeout(resolve, 1))
    return this.replies.get(input.promptId)!
  }
  async stop(sessionId: string) { this.stopped.push(sessionId) }
}

const linear = (base: number, perUnit: number): Cost => units => ({ first: base, peak: base + perUnit * units })

function sizing(teamStore: TeamStore, target = 0.33): SizingPlan {
  return { target, context: () => CONTEXT, fact: (specialist, model) => teamStore.fact("slice_cost", specialist, model),
    record: (specialist, model) => teamStore.checkRecords().find(r => r.specialist === specialist && r.model === model) }
}

async function execute(teamStore: TeamStore, port: Port, tasks: object[], runId: string, mode: "off" | "measured" = "measured",
    extra: Partial<TeamConfigInput> = {}) {
  const team = config(mode, extra)
  const roster = new Map(team.specialists.map(s => [s.id, s]))
  const run = planRun({ tasks: tasks as never }, roster, team, "owner", runId, owner, mode === "measured" ? sizing(teamStore) : undefined)
  const planned = run.tasks.map(t => t.id)
  let n = 0
  const runner = new TeamRunner({ port, store: teamStore, config: team, roster, sessionPrefix: "ses_algv2_team_", ownerModel: owner,
    newId: () => runId.slice(-4) + (++n).toString(16).padStart(28, "0") })
  await runner.execute(run, Date.now() + 10_000, new AbortController().signal)
  return { run, planned }
}

const count = (from: number, to: number, size: number, extra: object = {}) =>
  ({ id: "count", specialist: "counter", task: "Count records in your slice.", range: { from, to, size }, reduce: "sum", ...extra })
const recordsOf = (run: RunState) => (fanResults(run)[0]?.totals as { records?: number } | undefined)?.records
/** Every unit is covered once by the slices that are part of the result. */
function covered(run: RunState, fan = "count") {
  const units = run.tasks.filter(t => t.fan === fan && !t.superseded).flatMap(t => {
    const [a, b] = t.item!.split("-").map(Number)
    return Array.from({ length: b! - a! + 1 }, (_, i) => a! + i)
  }).sort((x, y) => x - y)
  return units
}

test("a fit separates the fixed cost of reading from the cost of each unit", () => {
  const obs = (units: number, peak: number): SliceObservation =>
    ({ run: "r", task: "t", units, first: 3000, peak, input: 0, output: 0, ms: 0, overflowed: false, at: 0 })
  // 2,000 tokens to find the slice, then 150 per unit.
  expect(sliceModel([obs(5, 5750), obs(40, 11000), obs(20, 8000)])).toEqual({ base: 3000, fixed: 2000, per_unit: 150 })
  // One slice size cannot separate them: the whole growth is put on the units.
  expect(sliceModel([obs(10, 4500), obs(10, 4500)])).toEqual({ base: 3000, fixed: 0, per_unit: 150 })
  expect(sliceModel([{ ...obs(10, 4500), overflowed: true }])).toBeUndefined()
  const fact = { base: 3000, fixed: 2000, per_unit: 150, observations: [] }
  expect(sliceSize(fact, CONTEXT, 0.33)).toBe(38)
  // Never above half the smallest slice that overflowed.
  expect(sliceSize({ ...fact, observations: [{ ...obs(40, 30000), overflowed: true }] }, CONTEXT, 0.33)).toBe(20)
  expect(sliceSize({ ...fact, per_unit: 0 }, CONTEXT, 0.33)).toBeUndefined()
})

test("with nothing measured, one probe slice goes first and the rest is cut from what it measured", async () => {
  const teamStore = await store()
  const port = new Port(linear(3000, 180))
  const { run, planned } = await execute(teamStore, port, [count(0, 239, 5)], "team-" + "1".repeat(16))
  expect(planned).toEqual(["count-1"])
  // (0.33 × 32,768 − 3,000) / 180 = 43 units a slice.
  expect(port.items).toEqual(["0-4", "5-47", "48-90", "91-133", "134-176", "177-219", "220-239"])
  expect(run.status).toBe("done")
  expect(run.fans!.count!.sizing).toMatchObject({ basis: "probe", asked: 5, used: 43, context: CONTEXT })
  expect(run.fans!.count!.sizing!.pending).toBeUndefined()
  expect(recordsOf(run)).toBe(240)
  expect(covered(run)).toEqual(Array.from({ length: 240 }, (_, i) => i))
  expect(JSON.parse(renderDigest(run)).fan_out[0]).toMatchObject({ slices: 7, done: 7, totals: { records: 240 },
    sizing: { basis: "probe", asked: 5, used: 43 } })
  const fact = teamStore.fact("slice_cost", "counter", "openai/terra")!
  expect(fact).toMatchObject({ status: "measured", base: 3000, fixed: 0, per_unit: 180, overflows: 0, runs: [run.runId] })
  expect(fact.observations).toHaveLength(7)
})

test("a later run is cut from the fact at once, and agreeing runs confirm it", async () => {
  const teamStore = await store()
  await execute(teamStore, new Port(linear(3000, 180)), [count(0, 239, 5)], "team-" + "1".repeat(16))
  const port = new Port(linear(3100, 175))
  const { run, planned } = await execute(teamStore, port, [count(0, 719, 360)], "team-" + "2".repeat(16))
  expect(planned).toHaveLength(17)
  expect(port.items[0]).toBe("0-42")
  expect(run.fans!.count!.sizing).toMatchObject({ basis: "fact", asked: 360, used: 43 })
  expect(recordsOf(run)).toBe(720)
  const fact = teamStore.fact("slice_cost", "counter", "openai/terra")!
  expect(fact.status).toBe("confirmed")
  expect(fact.runs).toHaveLength(2)
  expect(fact.contradictions).toBe(0)
})

test("a probe that overflows its worker is cut again smaller, and its units are not counted twice", async () => {
  const teamStore = await store()
  // Past 25,000 tokens the host compacts the worker.
  const port = new Port(units => {
    const peak = 3000 + 250 * units
    return peak > 25_000 ? { first: 3000, peak: 25_000, overflowed: true } : { first: 3000, peak }
  })
  const { run } = await execute(teamStore, port, [count(0, 1439, 360)], "team-" + "3".repeat(16))
  // 360 × 0.33 / 2 = 59 for the second probe; then (10,813 − 3,000) / 250 = 31 a slice.
  expect(port.items.slice(0, 3)).toEqual(["0-359", "0-58", "59-89"])
  const probe = run.tasks.find(t => t.id === "count-1")!
  expect(probe).toMatchObject({ superseded: true, status: "skipped" })
  expect(run.fans!.count!.sizing).toMatchObject({ basis: "probe", probes: 2, used: 31 })
  expect(run.status).toBe("done")
  expect(recordsOf(run)).toBe(1440)
  expect(covered(run)).toEqual(Array.from({ length: 1440 }, (_, i) => i))
  const digest = JSON.parse(renderDigest(run))
  expect(digest.progress.skipped).toBeUndefined()
  expect(digest.fan_out[0].out_of_context).toBeUndefined()
  expect(digest.next).toStartWith("The totals cover every slice")
  // Retrying the run does not bring the superseded probe back.
  expect(reopen(run)).toBe(0)
  const fact = teamStore.fact("slice_cost", "counter", "openai/terra")!
  expect(fact.overflows).toBe(1)
  expect(sliceSize(fact, CONTEXT, 0.33)).toBe(31)
})

test("slices that measure heavier than the fact said re-cut the slices that have not started", async () => {
  const teamStore = await store()
  await execute(teamStore, new Port(linear(3000, 100)), [count(0, 99, 10)], "team-" + "4".repeat(16))
  expect(sliceSize(teamStore.fact("slice_cost", "counter", "openai/terra")!, CONTEXT, 0.33)).toBe(78)
  // The new source costs three times as much per unit.
  const port = new Port(linear(3000, 300))
  const { run } = await execute(teamStore, port, [count(0, 719, 10)], "team-" + "5".repeat(16))
  expect(run.fans!.count!.sizing).toMatchObject({ basis: "fact", used: 26, recut: 1 })
  // Four slices of 78 had started; the rest were cut again at 26.
  expect(port.items.slice(0, 5)).toEqual(["0-77", "78-155", "156-233", "234-311", "312-337"])
  expect(recordsOf(run)).toBe(720)
  expect(covered(run)).toEqual(Array.from({ length: 720 }, (_, i) => i))
  const fact = teamStore.fact("slice_cost", "counter", "openai/terra")!
  // The earlier source's observations were replaced by this run's.
  expect(fact).toMatchObject({ contradictions: 1, runs: [run.runId], status: "measured" })
  expect(fact.per_unit).toBe(300)
})

test("one slice that measures heavy re-cuts what waits but does not overturn a fact the rest of its run agrees with", async () => {
  const teamStore = await store()
  await execute(teamStore, new Port(linear(3000, 180)), [count(0, 239, 5)], "team-" + "b".repeat(16))
  await execute(teamStore, new Port(linear(3000, 180)), [count(0, 239, 5)], "team-" + "c".repeat(16))
  // One worker of the third run rereads its records and measures twice as heavy; the others match the fact.
  let n = 0
  const port = new Port(units => (++n === 2 ? { first: 3000, peak: 2 * (3000 + 180 * units) } : { first: 3000, peak: 3000 + 180 * units }))
  const { run } = await execute(teamStore, port, [count(0, 959, 5)], "team-" + "d".repeat(16))
  expect(run.fans!.count!.sizing).toMatchObject({ basis: "fact", recut: 1 })
  expect(recordsOf(run)).toBe(960)
  const fact = teamStore.fact("slice_cost", "counter", "openai/terra")!
  expect(fact).toMatchObject({ contradictions: 0, status: "confirmed" })
  expect(fact.runs).toHaveLength(3)
})

test("tasks that wait on a sized fan-out receive every slice, and a sampled check stays at its size", async () => {
  const teamStore = await store()
  const port = new Port(linear(3000, 180))
  const { run } = await execute(teamStore, port, [count(0, 239, 5, { check: { specialist: "verifier", sample: 2 } }),
    { id: "write", specialist: "writer", task: "Write it up.", depends_on: ["count"] }], "team-" + "6".repeat(16))
  const write = run.tasks.find(t => t.id === "write")!
  expect(write.depends_on).toEqual(["count-1", "count-2", "count-3", "count-4", "count-5", "count-6", "count-7"])
  expect(write.status).toBe("done")
  expect(port.prompts.find(p => p.includes("Write it up."))).toContain("\"records\":240")
  expect(run.tasks.filter(t => t.fan === "count" && t.check)).toHaveLength(2)
})

test("each slice's worker reports units_read, and the plugin checks it before the slice counts", async () => {
  const teamStore = await store()
  // The worker on 48-90 first claims one unit too many, then corrects itself when asked.
  const port = new Port(linear(3000, 180), (units, item, prompt) =>
    item === "48-90" && !prompt.startsWith("Your final report could not be accepted") ? units + 1 : units)
  const { run } = await execute(teamStore, port, [count(0, 239, 5)], "team-" + "9".repeat(16))
  expect(port.prompts[0]).toContain("Your slice holds 5 numbered units, 0 to 4 with both ends included.")
  expect(port.prompts[0]).toContain("\"units_read\"")
  const repair = port.prompts.find(p => p.startsWith("Your final report could not be accepted"))!
  expect(repair).toContain("data.units_read is 44, but your slice 48-90 holds 43 units.")
  const slice = run.tasks.find(t => t.item === "48-90")!
  expect(slice).toMatchObject({ status: "done", mismatched: 1 })
  const digest = JSON.parse(renderDigest(run))
  expect(digest.fan_out[0]).toMatchObject({ totals: { records: 240, units_read: 240 }, units_checked: 240 })
  expect(digest.next).toContain("checked each slice's units_read against its assignment: 240 units, each read once")
})

test("a checker is told that units_read is the plugin's key and already checked", async () => {
  const teamStore = await store()
  const port = new Port(linear(3000, 180))
  await execute(teamStore, port, [count(0, 239, 5, { check: { specialist: "verifier", sample: 2 } })], "team-" + "f".repeat(16))
  const checks = port.prompts.filter(p => p.includes("checker on an ALG team"))
  expect(checks).toHaveLength(2)
  for (const prompt of checks) {
    expect(prompt).toMatch(/The plugin told the worker to report in data the key "units_read" \(how many of the slice's \d+ units, \d+ to \d+, it read\)/)
    expect(prompt).toContain("do not fail the report for it")
  }
})

test("a slice that keeps misreporting its units does not count", async () => {
  const teamStore = await store()
  const port = new Port(linear(3000, 180), (units, item) => item === "5-47" ? units - 1 : units)
  const { run } = await execute(teamStore, port, [count(0, 239, 5)], "team-" + "a".repeat(16))
  const slice = run.tasks.find(t => t.item === "5-47")!
  // One repair in the same session, then one fresh worker with its own repair.
  expect(slice).toMatchObject({ status: "invalid", mismatched: 4, retried: 1 })
  const digest = JSON.parse(renderDigest(run))
  expect(digest.fan_out[0].done).toBe(6)
  expect(digest.fan_out[0].units_checked).toBe(197)
  expect(digest.next).toStartWith("1 slice did not finish")
})

test("a specialist whose checked reports all passed is checked on fewer slices, until one fails", async () => {
  const teamStore = await store()
  const checked = (run: RunState) => run.tasks.filter(t => t.fan === "count" && t.check).length
  const asked = (sample?: number) => [count(0, 239, 5, { check: { specialist: "verifier", ...(sample ? { sample } : {}) } })]
  await teamStore.score({ specialist: "counter", playbook: "none", model: "openai/terra" }, { check_pass: 9 })
  // Nine passes are not yet a record: every slice asked for is checked, and each pass adds to the record.
  const first = await execute(teamStore, new Port(linear(3000, 180)), asked(5), "team-" + "b".repeat(16))
  expect(checked(first.run)).toBe(5)
  expect(first.run.fans!.count!.check!.trusted).toBeUndefined()
  expect(teamStore.checkRecords().find(r => r.specialist === "counter")).toMatchObject({ pass: 14, fail: 0 })
  const second = await execute(teamStore, new Port(linear(3000, 180)), asked(5), "team-" + "c".repeat(16))
  expect(checked(second.run)).toBe(1)
  expect(second.run.fans!.count!.check).toMatchObject({ sample: 1, trusted: { asked: 5, passed: 14 } })
  expect(JSON.parse(renderDigest(second.run)).fan_out[0].check_sample).toEqual({ used: 1, asked: 5, passed_before: 14 })
  // Asking for every slice is lowered the same way.
  const all = await execute(teamStore, new Port(linear(3000, 180)), asked(), "team-" + "d".repeat(16))
  expect(checked(all.run)).toBe(1)
  expect(JSON.parse(renderDigest(all.run)).fan_out[0].check_sample.asked).toBe("all")
  // One failed check ends the trust: the sample asked for is used again.
  await teamStore.score({ specialist: "counter", playbook: "none", model: "openai/terra" }, { check_fail: 1 })
  const after = await execute(teamStore, new Port(linear(3000, 180)), asked(5), "team-" + "e".repeat(16))
  expect(checked(after.run)).toBe(5)
  expect(after.run.fans!.count!.check!.trusted).toBeUndefined()
  expect(teamStore.checkRecords().find(r => r.specialist === "counter")).toMatchObject({ pass: 21, fail: 1, streak: 5 })
  // Ten passes in a row since, with one failure in 29 checks, restore it; a failure on another playbook resets the streak too.
  await execute(teamStore, new Port(linear(3000, 180)), asked(5), "team-" + "f".repeat(16))
  const again = await execute(teamStore, new Port(linear(3000, 180)), asked(5), "team-" + "1".repeat(16))
  expect(checked(again.run)).toBe(1)
  expect(teamStore.checkRecords().find(r => r.specialist === "counter")).toMatchObject({ pass: 27, fail: 1, streak: 11 })
  await teamStore.score({ specialist: "counter", playbook: "rev-2", model: "openai/terra" }, { check_fail: 1 })
  expect(teamStore.checkRecords().find(r => r.specialist === "counter")).toMatchObject({ pass: 27, fail: 2, streak: 0 })
})

test("check records kept before streaks count every pass only for a specialist that never failed", async () => {
  const directory = await canonicalDirectory(await mkdtemp(join(import.meta.dir, ".team-sizing-")))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const teamStore = new TeamStore(directory, "project")
  const board = runContainedPath(directory, teamStoreName("project"), "scoreboard.json")
  const rows = (fail: number) => ({
    ["counter|none|openai/terra"]: { specialist: "counter", playbook: "none", model: "openai/terra", dispatched: 66, reported: 66, invalid: 0,
      failed: 0, check_pass: 65 - fail, check_fail: fail, check_inconclusive: 0, useful: 0, wrong: 0, unused: 0, tokens_in: 0, tokens_out: 0, ms: 0 } })
  await Bun.write(board, JSON.stringify(rows(1)))
  expect(teamStore.checkRecords()[0]).toMatchObject({ pass: 64, fail: 1, streak: 0 })
  await teamStore.score({ specialist: "counter", playbook: "none", model: "openai/terra" }, { check_pass: 3 })
  expect(teamStore.checkRecords()[0]).toMatchObject({ pass: 67, fail: 1, streak: 3 })
  await Bun.write(board, JSON.stringify(rows(0)))
  expect(teamStore.checkRecords()[0]).toMatchObject({ pass: 65, fail: 0, streak: 65 })
  await teamStore.score({ specialist: "counter", playbook: "none", model: "openai/terra" }, { check_pass: 1 })
  expect(teamStore.checkRecords()[0]).toMatchObject({ pass: 66, streak: 66 })
  // Too many failures overall keep every slice checked, however long the streak.
  expect(trustedRecord({ specialist: "c", model: "m", pass: 30, fail: 2, inconclusive: 0, streak: 30 })).toBe(false)
  expect(trustedRecord({ specialist: "c", model: "m", pass: 40, fail: 2, inconclusive: 0, streak: 10 })).toBe(true)
  expect(trustedRecord({ specialist: "c", model: "m", pass: 40, fail: 0, inconclusive: 0, streak: 9 })).toBe(false)
})

test("plan errors still guard slice ids, and sizing off changes nothing", async () => {
  const teamStore = await store()
  const team = config()
  const roster = new Map(team.specialists.map(s => [s.id, s]))
  expect(() => planRun({ tasks: [count(0, 239, 5), { id: "count-9", specialist: "writer", task: "x" }] as never }, roster, team, "owner",
    "team-" + "7".repeat(16), owner, sizing(teamStore))).toThrow("collides with the slices of count")
  // Without sizing an oversized range is refused with the size that would fit.
  expect(() => planRun({ tasks: [count(0, 1439, 5)] as never }, roster, config("off"), "owner", "team-" + "7".repeat(16), owner))
    .toThrow("use a size of at least 23")
  const port = new Port(linear(3000, 180))
  const { run, planned } = await execute(teamStore, port, [count(0, 239, 40)], "team-" + "8".repeat(16), "off")
  expect(planned).toHaveLength(6)
  expect(run.fans!.count).toEqual({ reduce: "sum" })
  expect(teamStore.facts()).toEqual([])
  expect(port.prompts.some(p => p.includes("units_read"))).toBeFalse()
  expect(JSON.parse(renderDigest(run)).fan_out[0].units_checked).toBeUndefined()
})
