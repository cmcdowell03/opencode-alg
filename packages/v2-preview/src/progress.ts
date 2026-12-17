/** OpenCode owns tool lifetimes. A missing, slow or failing progress sink must
 * neither delay a dispatch nor turn completed work into a model retry. */
export type ProgressCall = {
  signal: AbortSignal
  progress?: (metadata: Record<string, unknown>) => Promise<void>
}

export function activity(call: ProgressCall) {
  let latest: string | undefined
  let publishing = false
  let closed = false
  const metadata = () => latest ? { title: latest, algProgress: latest } : undefined
  async function publish() {
    publishing = true
    try {
      // One in flight and one pending snapshot, even for a wide fan-out.
      while (!closed && !call.signal.aborted && call.progress) {
        const current = metadata()!
        // A disconnected frame may have failed while a newer one arrived.
        // Drain that update once, without retrying a failed snapshot.
        try { await call.progress(current) } catch { /* best effort */ }
        if (latest === current.algProgress) break
      }
    } finally { publishing = false }
  }
  return {
    update(text: string) {
      if (closed || latest === text) return
      latest = text
      if (!publishing) void publish()
    },
    finish() {
      closed = true
      return metadata()
    },
  }
}
