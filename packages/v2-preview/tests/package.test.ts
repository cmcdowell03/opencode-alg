import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

test("the relocated preview loads in a fresh process without a registry or checkout", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "alg-v2-package-"))
  try {
    const prepared = join(scratch, "prepared")
    const cli = fileURLToPath(new URL("../build.ts", import.meta.url))
    const build = () => Bun.spawnSync([process.execPath, "--no-install", cli, prepared], {
      cwd: resolve(import.meta.dir, "../../.."),
    })
    const built = build()
    expect(built.exitCode, built.stderr.toString()).toBe(0)
    const receipt = JSON.parse(built.stdout.toString())
    const repeated = build()
    expect(repeated.exitCode).not.toBe(0)
    expect(repeated.stderr.toString()).toContain("EEXIST")
    const relocated = join(scratch, "relocated with spaces")
    renameSync(prepared, relocated)
    const pkg = JSON.parse(readFileSync(join(relocated, "package.json"), "utf8"))
    expect(pkg.version).toBe("0.1.0-preview.45")
    expect(pkg.engines.opencode).toBe(">=2.3.0 <3.0.0")
    expect(receipt.host_version_range).toBe(pkg.engines.opencode)
    expect(receipt.sdk_version).toBe("2.3.2")
    expect(pkg.dependencies).toBeUndefined()
    expect(readFileSync(join(relocated, pkg.exports["./tui"]), "utf8")).toContain("session.composer.top")
    expect(readFileSync(join(relocated, "dist/activity.ts"), "utf8")).toContain("activityLine")
    const entry = join(relocated, pkg.exports["."])
    expect(createHash("sha256").update(readFileSync(entry)).digest("hex")).toBe(receipt.bundle_sha256)
    const check = `const {default:p}=await import(process.argv[1]); if(!p.id||typeof p.setup!=="function")process.exit(1)`
    const probe = Bun.spawnSync([process.execPath, "--no-install", "-e", check, pathToFileURL(entry).href], {
      cwd: relocated,
      env: { ...process.env, NODE_PATH: "", BUN_INSTALL_CACHE_DIR: join(scratch, "empty-cache") },
    })
    expect(probe.exitCode, probe.stderr.toString()).toBe(0)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}, 60_000)

test("build normalizes TUI copies and checks nested dependencies through a symlinked node_modules", () => {
  const scratch = mkdtempSync(join(tmpdir(), "alg-v2-lock-"))
  try {
    const repository = join(scratch, "checkout")
    const preview = join(repository, "packages", "v2-preview")
    const modules = join(scratch, "other checkout", "node_modules")
    const hostRange = ">=2.3.0 <3.0.0"
    const sdk = { "@opencode/client": "2.3.2", "@opencode/plugin": "2.3.2" }
    const write = (path: string, data: string | object) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data))
    }
    const cli = join(preview, "build.ts")
    write(cli, readFileSync(new URL("../build.ts", import.meta.url), "utf8"))
    write(join(preview, "package.json"), { name: "fixture", version: "1.0.0", engines: { opencode: hostRange }, devDependencies: sdk })
    write(join(preview, "package-lock.json"), { packages: {} })
    for (const [name, version] of Object.entries(sdk)) {
      write(join(preview, "node_modules", name, "package.json"), { version })
    }
    write(join(preview, "src/host.ts"), `export const HOST_VERSION_RANGE = ${JSON.stringify(hostRange)}`)
    write(join(preview, "src/index.ts"), 'export { value } from "direct"')
    const tui = "export {}\r\n\r\n"
    for (const name of ["tui.tsx", "activity.ts"]) write(join(preview, "src", name), tui)

    const nested = "direct/node_modules/@fixture/transitive"
    const nestedManifest = join(modules, nested, "package.json")
    write(join(repository, "package-lock.json"), { packages: {
      "node_modules/direct": { version: "1.0.0" },
      ["node_modules/" + nested]: { version: "2.0.0" },
    } })
    write(join(modules, "direct/package.json"), { version: "1.0.0", main: "index.js" })
    write(join(modules, "direct/index.js"), 'export { value } from "@fixture/transitive"')
    write(join(modules, nested, "index.js"), 'export const value = "bundled"')
    write(nestedManifest, { version: "2.0.0", main: "index.js" })
    symlinkSync(modules, join(repository, "node_modules"), process.platform === "win32" ? "junction" : "dir")
    const build = (destination: string) =>
      Bun.spawnSync([process.execPath, "--no-install", cli, destination], { cwd: scratch })

    const prepared = join(scratch, "prepared")
    const built = build(prepared)
    expect(built.exitCode, built.stderr.toString()).toBe(0)
    for (const name of ["tui.tsx", "activity.ts"]) {
      expect(readFileSync(join(prepared, "dist", name), "utf8")).toBe("export {}\n\n")
    }

    write(nestedManifest, { version: "2.0.1", main: "index.js" })
    const refused = join(scratch, "refused")
    const drift = build(refused)
    expect(drift.exitCode).not.toBe(0)
    expect(drift.stderr.toString()).toContain(`node_modules/${nested}`)
    expect(drift.stderr.toString()).toContain("package-lock.json expects 2.0.0, found 2.0.1")
    expect(existsSync(refused)).toBeFalse()
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}, 60_000)
