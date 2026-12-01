import { expect, test } from "bun:test"
import { createRejectionDiagnostic } from "../src/create-rejection.ts"

test("create rejection summarizes only own top-level fields in registration order", () => {
  const input = Object.assign(Object.create({ detail: true, inherited: true }), {
    action: "create",
    finding: { detail: true, nested: "private-value" },
    "private-key": "private-value",
  })
  Object.defineProperty(input, "source_path", { enumerable: true, get() { throw new Error("read a field value") } })
  Object.defineProperty(input, "__proto__", { enumerable: true, value: "private-value" })

  expect(createRejectionDiagnostic(input, ["action", "source_path", "detail", "finding", "finding"])).toEqual({
    knownExtraFields: ["source_path", "finding"],
    unknownExtraFieldCount: 2,
  })
})

test("create rejection has no fields for missing or non-record input", () => {
  for (const input of [undefined, null, "text", 7, ["item"], { action: "create" }]) {
    expect(createRejectionDiagnostic(input, ["action", "0"])).toEqual({
      knownExtraFields: [],
      unknownExtraFieldCount: 0,
    })
  }
})
