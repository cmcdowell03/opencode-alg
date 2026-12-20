/** Exercise the shipped installer and real terminal against a loopback-only scripted model.
 * Run manually on Linux with tmux, Bash, Git, Python 3 and the OpenCode binary being qualified. */
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { isolate, waitFor } from "./runtime.ts"

const binary = await realpath(process.argv[2] ?? Bun.which("opencode") ?? "opencode")
const repo = resolve(import.meta.dir, "../../..")
const previous = process.argv[3] && await realpath(process.argv[3])
const expectedHash = (await Bun.file(join(repo, "scripts/v2-bundle.json")).json()).files["dist/index.js"]
const root = await mkdtemp(join(tmpdir(), "alg-terminal-"))
const env: NodeJS.ProcessEnv = { ...await isolate(root), LANG: "C.UTF-8", TERM: "xterm-256color" }
const project = join(root, "project")
const key = "alg-check-" + crypto.randomUUID()
const command = (...cmd: string[]) => Bun.spawnSync(cmd, { env, cwd: project })
const tmux = (...args: string[]) => command("tmux", "-L", key, "-f", "/dev/null", ...args)
let requests = 0, ownerTurns = 0, workers = 0, checkers = 0
let created = false, delivered = false, runtimeVerified = false
const provider = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    if (request.method === "GET") return Response.json({ object: "list", data: [{ id: "fixture", object: "model" }] })
    const body = await request.json() as { tools?: { function?: { name?: string } }[]; messages: unknown[] }
    const text = JSON.stringify(body.messages)
    const tools = body.tools?.map(t => t.function?.name) ?? []
    const id = "mock-" + (++requests)
    const call = (name: string, args: object) => ({ tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] })
    let delta: { content: string } | ReturnType<typeof call> = { content: "Terminal check" }
    if (tools.includes("alg_team")) {
      ownerTurns++
      if (ownerTurns === 1 && tools.includes("alg_investigation")) delta = call("alg_investigation", { action: "create" })
      if (ownerTurns === 2) {
        created = text.includes("decision_revision")
        runtimeVerified = text.includes(expectedHash)
        delta = call("alg_team", { action: "run", tasks: [{ id: "counts", items: ["lot-A", "lot-B"],
          specialist: "worker", task: "Inspect a synthetic lot.", check: { specialist: "checker" } }] })
      }
      if (ownerTurns === 3) {
        delivered = ["counts-1", "counts-2"].every(task => text.includes(task)) &&
          (text.replaceAll("\\", "").match(/"check":"pass"/g) ?? []).length === 2
        delta = { content: "Synthetic checks complete" }
      }
    } else if (tools.length && /(?:checker|specialist) on an ALG team/.test(text)) {
      const checking = text.includes("checker on an ALG team")
      if (checking) checkers++
      else workers++
      await Bun.sleep(1500) // Hold each stage long enough to observe separate frames.
      delta = { content: JSON.stringify({ summary: checking ? "Checked" : "Read", findings: [], open_questions: [],
        lessons: [], skills_used: [], ...(checking ? { verdict: { result: "pass", failures: [] } } : { answer: "1" }) }) }
    }
    const chunk = (choices: unknown[], usage?: object) => "data: " + JSON.stringify({ id, created: 1, model: "fixture",
      object: "chat.completion.chunk", choices, usage }) + "\n\n"
    return new Response(chunk([{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }]) +
      chunk([{ index: 0, delta: {}, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }]) +
      chunk([], { prompt_tokens: 400, completion_tokens: 35, total_tokens: 435 }) + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } })
  },
})

try {
  await mkdir(project)
  assert.equal(command("git", "init", "--quiet").exitCode, 0)
  const config = join(env.XDG_CONFIG_HOME!, "opencode")
  await mkdir(config)
  const path = join(config, "opencode.json")
  await writeFile(path, JSON.stringify({ model: "alg-ui/fixture", update: "disable", share: "disabled", snapshots: false,
    warming: false, providers: { "alg-ui": { package: "@opencode/ai/providers/openai-compatible", name: "Synthetic",
      settings: { baseURL: provider.url.origin + "/v1" },
      models: { fixture: { type: "chat", limit: { context: 64000, output: 2048 }, capabilities: { tools: true } } } } } }))
  const install = (source = repo, ...flags: string[]) => {
    const result = command("bash", join(source, "scripts/install-v2.sh"), "--opencode", binary, ...flags)
    assert.equal(result.exitCode, 0, result.stderr.toString())
    return result.stdout.toString()
  }
  if (previous) install(previous, "--orchestrator")
  const prior = previous && JSON.parse(await readFile(path, "utf8"))
  const summary = install()
  for (const line of ["loaded by OpenCode", "orchestrator can call: alg_investigation, alg_team", "on: investigation graph"]) {
    assert.ok(summary.includes(line), "Installer did not report " + line + ":\n" + summary)
  }
  assert.ok(!summary.includes("Needs attention"), summary)
  const installed = await readFile(path, "utf8")
  if (prior) {
    const updated = JSON.parse(installed)
    assert.equal(updated.plugins.length, 1)
    assert.notEqual(updated.plugins[0].package, prior.plugins[0].package)
    // The update may add settings. It keeps every one that was there.
    const { team, ...options } = updated.plugins[0].options, { team: priorTeam, ...priorOptions } = prior.plugins[0].options
    assert.deepEqual({ ...options, ...priorOptions }, options)
    assert.deepEqual({ ...team, ...priorTeam }, team)
    assert.deepEqual(updated.agents, prior.agents)
  }
  install()
  assert.equal(await readFile(path, "utf8"), installed)
  assert.equal(tmux("new-session", "-d", "-s", "test", "-x", "142", "-y", "44", binary, "--standalone").exitCode, 0)
  const screen = () => tmux("capture-pane", "-p", "-t", "test").stdout.toString()
  await waitFor(async () => screen().includes("Orchestrator · fixture") || undefined, 25_000, "Orchestrator did not load")
  tmux("send-keys", "-t", "test", "-l", "Investigate two synthetic lots and check both independently.")
  await Bun.sleep(200)
  tmux("send-keys", "-t", "test", "Enter")
  const ticks = new Set<string>()
  let working = false, checking = false, bottom = false
  // A generic tool title in the transcript can match the same text. Check
  // the status line immediately above this session's actual input box.
  function composerLine(frame: string) {
    const rows = frame.split("\n")
    let index = rows.length - 1
    while (index >= 0 && !rows[index]!.includes("┃  Orchestrator · fixture")) index--
    while (index >= 0 && rows[index]!.trimStart().startsWith("┃")) index--
    return index >= 0 ? rows[index]!.trimStart() : undefined
  }
  const final = await waitFor(async () => {
    const frame = screen()
    const tick = frame.split("\n")[0]?.match(/[\u2801-\u28ff]/)?.[0]
    if (tick) ticks.add(tick)
    const line = composerLine(frame) ?? ""
    working ||= /^ALG .*work worker\/counts-/.test(line)
    checking ||= /^ALG .*check checker\/counts-/.test(line)
    bottom ||= /esc interrupt.*2 subagents/.test(frame)
    if (frame.includes("Synthetic checks complete") && !frame.includes("esc interrupt")) return frame
  }, 35_000, "Terminal did not settle")
  const completions = final.match(/finished · ALG team:/g)?.length ?? 0
  assert.deepEqual({ created, workers, checkers, delivered, completions, working, checking, bottom },
    { created: true, workers: 2, checkers: 2, delivered: true, completions: 4, working: true, checking: true, bottom: true })
  assert.ok(runtimeVerified, "Owner did not receive the installed runtime digest")
  const idle = composerLine(final)
  assert.ok(ticks.size > 1 && idle !== undefined && !idle.startsWith("ALG "))
  console.log(JSON.stringify({ host: command(binary, "--version").stdout.toString().trim(), upgraded: !!previous,
    runtimeVerified, created, workers, checkers,
    delivered, completions, working, checking, bottom, tabFrames: ticks.size, idle: true }))
} finally {
  tmux("kill-server")
  provider.stop(true)
  await rm(root, { recursive: true, force: true })
}
