import { expect, test } from "bun:test"
import { activity } from "../src/progress.ts"

test("progress retains the newest pending update if the in-flight update fails", async () => {
  const seen: unknown[] = []
  const first = Promise.withResolvers<void>()
  const stream = activity({
    signal: new AbortController().signal,
    async progress(frame) {
      seen.push(frame.algProgress)
      if (seen.length === 1) await first.promise
      throw new Error("transport unavailable")
    },
  })
  stream.update("queued")
  stream.update("one worker")
  stream.update("two workers")
  first.reject(new Error("disconnected"))
  await Bun.sleep(1)
  expect(seen).toEqual(["queued", "two workers"])
  expect(stream.finish()?.algProgress).toBe("two workers")
  stream.update("late")
  expect(seen).toHaveLength(2)
})
