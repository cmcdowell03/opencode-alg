import { spawn } from "node:child_process"
import { isAbsolute } from "node:path"
import { canonicalContainedDirectory } from "../../../../src/paths.ts"

/** Commands the plugin runs itself. Their exit codes, not a model's account of them, decide whether work passed. */
export type CommandResult = { command: string; exit: number; ms: number; output: string; timed_out?: true }

export const COMMAND_MAX_CHARS = 500
export const MAX_COMMANDS = 5
const HEAD_CHARS = 1_000
const TAIL_CHARS = 3_000
const KILL_GRACE_MS = 2_000

/**
 * Why a command cannot be a gate, or undefined. OpenCode checks each part of a chained command against the user's
 * permission rules. The plugin does not parse shell, so it accepts only commands that have a single part: what it asks
 * permission for is then exactly what runs.
 */
export function commandProblem(command: string): string | undefined {
  if (!command.trim()) return "is empty"
  if (command.length > COMMAND_MAX_CHARS) return "is longer than " + COMMAND_MAX_CHARS + " characters"
  if (/[;&|<>$`()\\\r\n\0]/.test(command)) {
    return "uses shell syntax (; & | < > $ ` ( ) or a backslash). List the commands separately, or put them in a script and run that"
  }
  if (process.platform === "win32" && /[%^]/.test(command)) return "uses % or ^, which Windows expands. Put it in a script and run that"
  if (/^\s*[A-Za-z_]\w*=/.test(command)) return "sets a variable before the command. Put it in a script and run that"
  if (/^\s*(?:true|:|echo|exit|cd|pwd)(?:\s|$)/.test(command)) return "passes whatever the work looks like. Use one that fails when the work is wrong"
  return undefined
}

/** Resolve a working directory inside the project, following links. Throws when it is missing or outside. */
export function commandDirectory(directory: string, cwd: string | undefined): string {
  if (!cwd) return directory
  if (isAbsolute(cwd)) throw new Error("cwd must be relative to the project folder")
  return canonicalContainedDirectory(directory, cwd)
}

/** The start and the end of a command's output: compilers report first, test runners report last. */
class Output {
  private head = ""
  private tail = ""
  private dropped = 0
  push(text: string) {
    const room = HEAD_CHARS - this.head.length
    if (room > 0) { this.head += text.slice(0, room); text = text.slice(room) }
    this.tail += text
    if (this.tail.length > TAIL_CHARS) {
      this.dropped += this.tail.length - TAIL_CHARS
      this.tail = this.tail.slice(-TAIL_CHARS)
    }
  }
  text() {
    // Colour and cursor codes only cost the reader tokens.
    return (this.head + (this.dropped ? "\n[" + this.dropped + " characters left out]\n" : "") + this.tail)
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim()
  }
}

function environment() {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: process.env.CI ?? "1" }
  // The server's own credentials have no place in a project's test run.
  for (const key of Object.keys(env)) if (/^OPENCODE_.*(?:PASSWORD|TOKEN|SECRET|KEY)/i.test(key) || key === "OPENCODE_PASSWORD") delete env[key]
  return env
}

/** Run one command in its own process group and leave nothing of it behind. */
export function runCommand(command: string, options: { cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<CommandResult> {
  const started = Date.now()
  const output = new Output()
  const windows = process.platform === "win32"
  return new Promise(done => {
    const result = (exit: number, timedOut = false): CommandResult => ({ command, exit, ms: Date.now() - started, output: output.text(),
      ...(timedOut ? { timed_out: true as const } : {}) })
    if (options.signal.aborted) return done(result(130))
    const child = spawn(command, { cwd: options.cwd, shell: true, env: environment(), detached: !windows, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] })
    let timedOut = false
    let settled = false
    const kill = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      try {
        if (windows) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {})
        else process.kill(-child.pid, signal)
      } catch { /* The group is already gone. */ }
    }
    let force: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      kill("SIGTERM")
      force ??= setTimeout(() => kill("SIGKILL"), KILL_GRACE_MS)
    }
    const timer = setTimeout(() => { timedOut = true; stop() }, options.timeoutMs)
    options.signal.addEventListener("abort", stop, { once: true })
    const finish = (exit: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(force)
      options.signal.removeEventListener("abort", stop)
      // A server the command left running would hold its port for the next run.
      kill("SIGKILL")
      child.stdout?.destroy()
      child.stderr?.destroy()
      done(result(timedOut ? 124 : options.signal.aborted ? 130 : exit, timedOut))
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding("utf8")
      stream?.on("data", (text: string) => output.push(text))
    }
    child.once("error", error => { output.push(error.message); finish(127) })
    // "close" waits for every holder of the output pipes, including anything left in the background.
    child.once("exit", code => { setTimeout(() => finish(code ?? 1), 100) })
    child.once("close", code => finish(code ?? 1))
  })
}

export const passed = (results: readonly CommandResult[] | undefined) => !!results?.length && results.every(result => result.exit === 0)

/** One failed command in words a worker can act on. */
export function commandFailure(result: CommandResult, max = 2_500): string {
  const text = result.output
  const shown = text.length > max ? text.slice(0, Math.floor(max / 4)) + "\n…\n" + text.slice(-Math.floor(max * 3 / 4)) : text
  return "`" + result.command + "` " + (result.timed_out ? "did not finish within its time limit" : "failed with exit code " + result.exit) +
    (shown ? ". Its output:\n" + shown : " and printed nothing")
}
