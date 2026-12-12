import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { asObject } from "../acceptance/host.ts"

export const nativeLimits = {
  calls: 24,
  requestBytes: 192 * 1024,
  responseBytes: 384 * 1024,
  armRequestBytes: 1024 * 1024,
  armResponseBytes: 4 * 1024 * 1024,
  outputTokens: 1024,
  outputDeltaBytes: 4096,
  armOutputTokens: 12_000,
  requestMs: 45_000,
  armMs: 300_000,
} as const

export const discoveryNativeLimits = {
  calls: 48,
  requestBytes: 256 * 1024,
  responseBytes: 512 * 1024,
  armRequestBytes: 48 * 256 * 1024,
  armResponseBytes: 48 * 512 * 1024,
  outputTokens: 4096,
  outputDeltaBytes: 16 * 1024,
  armOutputTokens: 48 * 4096,
  requestMs: 90_000,
  armMs: 20 * 60_000,
} as const

export const learnedTransferNativeLimits = {
  ...discoveryNativeLimits,
  calls: 16,
  armRequestBytes: 2 * 1024 * 1024,
  armResponseBytes: 4 * 1024 * 1024,
  outputTokens: 2048,
  armOutputTokens: 10_000,
  requestMs: 60_000,
  armMs: 300_000,
} as const

const longResearchLimits = {
  ...nativeLimits, calls: 40, armRequestBytes: 3 * 1024 * 1024, outputTokens: 2048, outputDeltaBytes: 8192,
} as const

export type NativeProfile = "discovery-v1" | "handoff-v1" | "learned-transfer-v1" | "research-long-v1"
export const limitsFor = (profile?: NativeProfile) => profile === "learned-transfer-v1" ? learnedTransferNativeLimits :
  profile === "research-long-v1" ? longResearchLimits : profile ? discoveryNativeLimits : nativeLimits

export function nativeModel(value: string) {
  const id = /^openai\/([a-z0-9][a-z0-9._-]{0,95})$/i.exec(value)?.[1]
  if (!id || !value.startsWith("openai/")) throw new Error("Native benchmark requires an explicit openai/ model ID")
  return { providerID: "openai" as const, id }
}

export function nativeProviderConfig(context: number, id: string, profile?: NativeProfile) {
  nativeModel("openai/" + id)
  if (!Number.isSafeInteger(context) || context < 8192 || context > 32768)
    throw new Error("Invalid native benchmark compaction context window")
  const limits = limitsFor(profile)
  return {
    openai: {
      settings: { transport: "http", encoding: "none", compaction: { type: "summary" },
        timeout: limits.requestMs, headerTimeout: limits.requestMs, chunkTimeout: limits.requestMs },
      models: { [id]: { settings: { compaction: { type: "summary" }, encoding: "none" },
        limit: { context, output: limits.outputTokens } } },
    },
  }
}

function inside(parent: string, target: string) {
  const path = relative(parent, target)
  return !!path && !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)
}

export function accessOnlyCredential(value: unknown, now = Date.now()) {
  const row = value && typeof value === "object" && "openai" in value ? value.openai : undefined
  if (!row || typeof row !== "object" || !("type" in row) || row.type !== "oauth" ||
      !("access" in row) || typeof row.access !== "string" || !/^[!-~]{1,16384}$/.test(row.access) ||
      !("expires" in row) || typeof row.expires !== "number" || !Number.isSafeInteger(row.expires) ||
      row.expires <= now + 15 * 60_000)
    throw new Error("Native OpenAI OAuth unavailable or too close to expiry")
  const accountId = "accountId" in row ? row.accountId : undefined
  if (accountId !== undefined && (typeof accountId !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(accountId)))
    throw new Error("Native OpenAI account selector invalid")
  return { openai: { type: "oauth", access: row.access, expires: row.expires, refresh: "",
    ...(accountId === undefined ? {} : { accountId }) } }
}

export function parseNativeAuthImport(text: string, now = Date.now()) {
  const invalid = "Expected one active OpenAI OAuth credential with import metadata"
  let input: unknown
  try { input = JSON.parse(text) } catch { throw new Error(invalid) }
  if (!Array.isArray(input)) throw new Error(invalid)
  const active = input.map(asObject).filter(row => row?.integrationID === "openai" && row.active === true)
  if (active.length !== 1) throw new Error(invalid)
  const row = active[0]
  const value = asObject(row?.value)
  const metadata = asObject(value?.metadata)
  const identifier = (entry: unknown): entry is string => typeof entry === "string" && /^[a-z0-9._:-]{1,256}$/i.test(entry)
  const { clientID, scopes } = metadata ?? {}
  const scopeToken = (entry: unknown): entry is string => typeof entry === "string" && /^[!#-\[\]-~]{1,256}$/.test(entry)
  const validScopes = Array.isArray(scopes) ? scopes.length > 0 && scopes.every(scopeToken) :
    typeof scopes === "string" && scopes.split(" ").every(scopeToken)
  if (!identifier(row?.id) || !identifier(value?.methodID) || !identifier(clientID) || !validScopes)
    throw new Error(invalid)
  const { openai } = accessOnlyCredential({ openai: { type: value.type, access: value.access, expires: value.expires } }, now)
  return { id: row.id, integrationID: "openai", active: true, label: "OpenAI",
    value: { type: openai.type, access: openai.access, expires: openai.expires, refresh: "",
      methodID: value.methodID, metadata: { clientID, scopes } } }
}

async function nativeCredentialDirectory(env: NodeJS.ProcessEnv) {
  if (!env.XDG_DATA_HOME || !env.OPENCODE_DB || !isAbsolute(env.OPENCODE_DB))
    throw new Error("Native benchmark requires isolated temp data and DB paths")
  const temp = await realpath(tmpdir())
  const repo = await realpath(fileURLToPath(new URL("../../../", import.meta.url)))
  const data = await realpath(env.XDG_DATA_HOME)
  const dbDir = await realpath(dirname(env.OPENCODE_DB))
  if (!inside(temp, data) || data === repo || inside(repo, data) || dbDir !== data || !inside(data, env.OPENCODE_DB))
    throw new Error("Native credential staging requires per-user OS temp")
  const db = await lstat(env.OPENCODE_DB).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (db && (!db.isFile() || db.nlink !== 1)) throw new Error("Native benchmark DB must be private")
  const directory = join(data, "opencode")
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (await realpath(directory) !== directory)
    throw new Error("Native benchmark credential directory must be private")
  return directory
}

export async function importNativeCredential(binary: string, env: NodeJS.ProcessEnv,
  row: ReturnType<typeof parseNativeAuthImport>) {
  const directory = await nativeCredentialDirectory(env)
  if (!env.HOME || !isAbsolute(env.HOME) || await realpath(env.HOME) !== join(dirname(dirname(directory)), "home"))
    throw new Error("Native credential import requires an isolated home")
  accessOnlyCredential({ openai: row.value })
  try {
    const result = Bun.spawnSync({ cmd: [binary, "auth", "import", "--standalone"], cwd: env.HOME, env,
      stdout: "ignore", stderr: "ignore", stdin: Buffer.from(JSON.stringify([row])), timeout: 15_000 })
    if (result.success) return
  } catch {
    // The subprocess and its input must never appear in diagnostics.
  }
  throw new Error("Native OpenAI credential import failed")
}

export async function stageNativeCredential(env: NodeJS.ProcessEnv,
  authPath = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "auth.json")) {
  const directory = await nativeCredentialDirectory(env)
  let value: unknown
  try {
    value = JSON.parse(await readFile(authPath, "utf8"))
  } catch {
    throw new Error("Native OpenAI host sign-in unavailable")
  }
  await writeFile(join(directory, "auth.json"), JSON.stringify(accessOnlyCredential(value)), { flag: "wx", mode: 0o600 })
}
