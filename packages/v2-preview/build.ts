import { createHash } from "node:crypto"
import { mkdir, open, readFile, rmdir, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { HOST_VERSION_RANGE } from "./src/host.ts"

const packageDirectory = dirname(fileURLToPath(import.meta.url))

/** Build outside the source tree. A destination with a package manifest is ready to load. */
export async function buildPreview(destination: string) {
  const metadata = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"))
  if (metadata.engines.opencode !== HOST_VERSION_RANGE) throw new Error("The preview manifest must match the supported OpenCode runtime range")
  for (const dependency of ["@opencode/client", "@opencode/plugin"]) {
    const sdk = JSON.parse(await readFile(join(packageDirectory, "node_modules", dependency, "package.json"), "utf8"))
    if (sdk.version !== metadata.devDependencies[dependency]) throw new Error(`The preview requires the pinned ${dependency} SDK`)
  }
  const build = await Bun.build({
    entrypoints: [join(packageDirectory, "src/index.ts")],
    target: "bun",
    format: "esm",
    splitting: false,
    packages: "bundle",
    minify: true,
  })
  if (!build.success || build.outputs.length !== 1) throw new AggregateError(build.logs, "V2 preview bundle failed")
  const bundle = new Uint8Array(await build.outputs[0]!.arrayBuffer())
  const digest = createHash("sha256").update(bundle).digest("hex")
  const runtime = {
    name: metadata.name, version: metadata.version, private: true, type: "module",
    main: "./dist/index.js", exports: { ".": "./dist/index.js", "./tui": "./dist/tui.tsx" }, engines: metadata.engines,
  }
  const out = resolve(destination)
  const dist = join(out, "dist")
  await mkdir(dirname(out), { recursive: true })
  await mkdir(out) // refuse existing destinations, including previous or concurrent builds
  const files: string[] = []
  try {
    await mkdir(dist)
    for (const [path, bytes] of [
      [join(dist, "index.js"), bundle],
      // OpenCode compiles TSX with its own Solid runtime. Bundling a second
      // copy breaks reactivity and makes offline installs host-dependent.
      [join(dist, "tui.tsx"), await readFile(join(packageDirectory, "src/tui.tsx"))],
      [join(dist, "activity.ts"), await readFile(join(packageDirectory, "src/activity.ts"))],
      [join(out, "package.json"), JSON.stringify(runtime, null, 2) + "\n"],
    ] as const) {
      const file = await open(path, "wx")
      files.push(path)
      try {
        await file.writeFile(bytes)
      } finally {
        await file.close()
      }
    }
  } catch (error) {
    for (const file of files.reverse()) await unlink(file).catch(() => undefined)
    await rmdir(dist).catch(() => undefined)
    await rmdir(out).catch(() => undefined)
    throw error
  }
  return { name: runtime.name, version: runtime.version, host_version_range: HOST_VERSION_RANGE,
    sdk_version: metadata.devDependencies["@opencode/plugin"], bundle_sha256: digest, bundle_bytes: bundle.length }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 1 || !args[0]) throw new Error("Usage: bun packages/v2-preview/build.ts <new-directory>")
  console.log(JSON.stringify(await buildPreview(args[0])))
}
