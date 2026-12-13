import {expect, test} from "bun:test"
import {cp, mkdir, mkdtemp, rm, writeFile} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {fileDigest} from "../acceptance/runtime.ts"
import {compareVerification, verifyUsage} from "../benchmark/audit/verification.ts"

const archive = process.env.ALG_VERIFICATION_ARCHIVE
const pins: {model:string; directory:string; freeze:string}[] =
  await Bun.file(join(import.meta.dir, "../evidence/decision-verification-roster.json")).json()

test("the model roster cannot count the same model twice", async () => {
  expect(new Set(pins.map(p => p.model)).size).toBe(3)
  expect(new Set(pins.map(p => p.freeze)).size).toBe(3)
  await expect(compareVerification(".", [pins[0]!, pins[0]!])).rejects.toThrow("MODEL_ROSTER")
})

test("each live usage record must resolve exactly once, independently of request interleaving", () => {
  const fields = {phase:"final", kind:"ordinary"} as const
  const pair = (id:string) => [
    {...fields, id, requestId:1, stage:"admission", status:null, inputTokens:null, cachedInputTokens:null, outputTokens:null},
    {...fields, id, requestId:1, stage:"terminal", status:200, inputTokens:20, cachedInputTokens:4, outputTokens:8},
  ] as const
  const requests = new Map(["a","b"].map(id => [id, [{...fields, id:1, status:200,
    usage:{input:20,cachedInput:4,output:8,total:28}}]] as const))
  const [a,b] = pair("a"), [c,d] = pair("b")
  const check = (...rows:object[]) => verifyUsage(requests, rows.map(row => JSON.stringify(row)).join("\n"))
  expect(() => check(a,c,d,b)).not.toThrow()
  for (const bad of [[a,c,d], [b,a,c,d], [a,b,b,c,d], [a,b,c,d,...pair("other")],
      [a,b,c,{...d,cachedInputTokens:0}], [a,{...b,phase:"intake"},c,d]])
    expect(() => check(...bad)).toThrow()
})

// Copy qualification only. Never write into the frozen studies, even if
// the caller points to an archive with completed or in-flight live runs.
test.skipIf(!archive)("offline verification rejects drift, reused context, grade substitution and relabelled scripted runs", async () => {
  const parent = await mkdtemp(join(tmpdir(), "alg-verification-audit-"))
  try {
    for (const {directory} of pins) {
      const dir = join(parent, directory)
      await mkdir(dir)
      for (const name of ["freeze.json","qualify"])
        await cp(join(archive!, directory, name), join(dir, name), {recursive:true})
    }
    const compare = () => compareVerification(parent, pins)
    const initial = await compare()
    expect(initial.passed).toBeFalse()
    expect(initial.problems).toBe(3)
    expect(initial.studies.map(s => s.status)).toEqual(["not-issued","not-issued","not-issued"])

    const root = join(parent, pins[0]!.directory)
    const source = join(root, "qualify")
    const live = join(root, "live")
    await mkdir(live)
    const report = await Bun.file(join(source, "report.json")).json()
    const first = report.results[0].id
    const stamp = first + ".issued.json"
    await cp(join(source, stamp), join(live, stamp))
    expect((await compare()).studies[0]).toMatchObject({status:"incomplete", issued:1})
    await cp(source, live, {recursive:true})
    await expect(compare()).rejects.toThrow("REPORT_IDENTITY")
    report.live = true
    const save = (file:string, data:unknown) => writeFile(file, JSON.stringify(data))
    await save(join(live, "report.json"), report)
    await expect(compare()).rejects.toThrow("ASSIGNMENT_IDENTITY")
    await rm(live, {recursive:true})

    const target = pins.map(pin => ({...pin}))
    const dir = join(parent, target[1]!.directory)
    const freeze = join(dir, "freeze.json")
    const info = await Bun.file(freeze).json()
    const variant = join(dir, "qualify")
    const manifest = join(variant, "report.json")
    const rebind = async () => {
      info.qualification = await fileDigest(manifest)
      await save(freeze, info)
      target[1]!.freeze = await fileDigest(freeze)
    }
    info.plan.limits.calls++
    await rebind()
    await expect(compare()).rejects.toThrow("FREEZE_DIGEST")
    const changed = () => compareVerification(parent,target)
    await expect(changed()).rejects.toThrow("MODEL_PLAN_DRIFT")
    info.plan.limits.calls--

    const row = await Bun.file(manifest).json()
    const raw = join(variant, first+".json")
    const original = await Bun.file(raw).json()
    const substitute = async (patch:object) => {
      await save(raw, {...original, ...patch})
      row.results[0].receipt = await fileDigest(raw)
      await save(join(variant, first+".grade.json"), row.results[0])
      await save(manifest, row)
      await rebind()
    }
    const prior = await Bun.file(join(source, first+".json")).json()
    await substitute({sessionId:prior.sessionId})
    await expect(changed()).rejects.toThrow("REUSED_CONTEXT")
    await substitute({assessment:{...original.assessment,projectId:prior.assessment.projectId}})
    await expect(changed()).rejects.toThrow("REUSED_CONTEXT")
    await substitute({effectiveContext:{...original.effectiveContext,context:1}})
    await expect(changed()).rejects.toThrow("TREATMENT_DRIFT")
    await substitute({answer:"{}"})
    await expect(changed()).rejects.toThrow("GRADE_MISMATCH")
  } finally { await rm(parent, {recursive:true,force:true}) }
}, 30_000)
