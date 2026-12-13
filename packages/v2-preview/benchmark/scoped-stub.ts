import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"

export const scopedStubID = "paired-benchmark-scoped-stub"

function hideSkill(request: Pick<SessionContext, "tools">) {
  if (!Object.hasOwn(request.tools, "skill")) return
  const tools = { ...request.tools }
  delete tools.skill
  request.tools = tools
}

async function setup(ctx: Plugin.Context) {
  const context = await ctx.session.hook("context", hideSkill)
  try {
    const compaction = await ctx.session.hook("compaction", hideSkill)
    return async () => {
      try { await compaction.dispose() }
      finally { await context.dispose() }
    }
  } catch (error) {
    await context.dispose()
    throw error
  }
}

export async function stageScopedStub(directory: string) {
  await mkdir(directory, { mode: 0o700 })
  const bundle = await Bun.build({ entrypoints: [fileURLToPath(import.meta.url)], naming: "index.js", target: "bun" })
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error("SCOPED_STUB_BUNDLE_UNAVAILABLE")
  await writeFile(join(directory, "index.js"), await bundle.outputs[0]!.text(), { flag: "wx" })
  await writeFile(join(directory, "package.json"), JSON.stringify({
    name: scopedStubID, type: "module", exports: "./index.js",
  }), { flag: "wx" })
  return { package: pathToFileURL(directory).href }
}

export default { id: scopedStubID, setup } satisfies Plugin.Plugin
