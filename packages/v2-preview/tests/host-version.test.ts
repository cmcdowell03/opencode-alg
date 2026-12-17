import { expect, test } from "bun:test"
import { supportsHostVersion } from "../src/host.ts"

test.each(["2.3.0", "2.3.2", "2.3.12", "2.10.0", "2.9.1+local.001"])("accepts stable OpenCode %s", (version) => {
  expect(supportsHostVersion(version)).toBe(true)
})

test.each([
  "1.99.99", "2.2.99", "3.0.0", "3.1.0", "2.3.0-rc.1", "2.8.0-beta+build",
  "2.3", "02.3.0", "2.03.0", "2.3.00", "2.3.0.1", "2.3.0+", "2.3.0+x..y",
  "v2.3.0", " 2.3.0", "2.3.0\n", "", undefined, null, 2.3,
])("rejects unsupported or malformed OpenCode %p", (version) => {
  expect(supportsHostVersion(version)).toBe(false)
})
