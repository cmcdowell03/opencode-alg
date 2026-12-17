const algTools = new Set(["alg_team", "alg_investigation", "alg_research"])
const algChildID = /^(?:ses_algv2_(?:(?:team|research)_)?|ses_algrv_[1-9][0-9]{0,14}_)[a-f0-9]{32}$/

const maxMessages = 32
const maxParts = 64
const maxWorkers = 16
const maxProgress = 148

interface Part {
  readonly type: string
  readonly name?: string
  readonly state?: {
    readonly status: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }
}

interface ActivityData {
  readonly message: {
    list(sessionID: string): readonly { readonly type: string; readonly content?: readonly Part[] | string }[]
  }
  family(sessionID: string): readonly string[]
  get(sessionID: string): { readonly parentID?: string } | undefined
  status(sessionID: string): "idle" | "running"
}

function latestProgress(messages: ReturnType<ActivityData["message"]["list"]>): string | undefined {
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - maxMessages); i--) {
    const message = messages[i]
    if (message?.type === "idle") break
    if (message?.type !== "assistant" || !Array.isArray(message.content)) continue
    const parts: readonly Part[] = message.content
    for (let j = parts.length - 1; j >= Math.max(0, parts.length - maxParts); j--) {
      const part = parts[j]
      if (part?.type !== "tool" || part.state?.status !== "running" || !algTools.has(part.name ?? "")) continue
      const value = part.state.metadata?.algProgress
      if (typeof value !== "string" || value.length > maxProgress || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
        continue
      }
      if (value.trim()) return value.trim()
    }
  }
}

export function activityLine(session: ActivityData, sessionID: string): string | undefined {
  if (session.status(sessionID) === "running") {
    const progress = latestProgress(session.message.list(sessionID))
    if (progress) return progress
  }

  const family = session.family(sessionID)
  let active = 0
  // Family order is host-owned. A prefix may consist entirely of idle
  // siblings after a long investigation. Read only cached status and ancestry.
  for (const childID of family) {
    if (!childID || childID === sessionID || !algChildID.test(childID)) continue
    if (session.status(childID) !== "running" || session.get(childID)?.parentID !== sessionID) continue
    if (++active > maxWorkers) return `ALG · ${maxWorkers}+ workers active`
  }
  if (active === 1) return "ALG · 1 worker active"
  if (active > 1) return `ALG · ${active} workers active`
}
