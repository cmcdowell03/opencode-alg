import { expect, test } from "bun:test"
import { compareCalculation, solveCalculation } from "../src/decision-calculation.ts"

const reference = "inventory.md"
const sourcesFor = (transfer: number) => [{
  reference, content: "Opening stock 12 grams\nTransfer mass " + transfer + " grams",
}]
const sources = sourcesFor(4)
const question = (direction: "incoming" | "outgoing") =>
  "The transfer is " + direction + ". Return closing stock in grams as stock."
const incoming = question("incoming")
const outgoing = question("outgoing")
const packet = (question: string, sources: ReturnType<typeof sourcesFor>) =>
  JSON.stringify({question, sources})
const read = (quote: string, literal: string) => ({op: "read", source: 1, quote, literal})
const plan = (op: "add" | "subtract", transfer = 4) => JSON.stringify({
  status: "calculated",
  steps: [
    read("Opening stock 12 grams", "12"),
    read("Transfer mass " + transfer + " grams", String(transfer)),
    {op, inputs: [0, 1]},
  ],
  results: [{path: ["stock"], unit: "g", step: 2}],
})
const proposal = (stock: number, unit = "g") => JSON.stringify({stock, unit})

test("changing only the transfer direction swaps which numerical proposal matches", () => {
  const received = solveCalculation(packet(incoming, sources), plan("add"))
  const shipped = solveCalculation(packet(outgoing, sources), plan("subtract"))

  expect(received.calculation).toMatchObject({status: "calculated", results: [{value: "16"}]})
  expect(shipped.calculation).toMatchObject({status: "calculated", results: [{value: "8"}]})
  expect(compareCalculation(received, proposal(16), sources)).toBe("match")
  expect(compareCalculation(shipped, proposal(16), sources)).toBe("conflict")
  expect(compareCalculation(received, proposal(8), sources)).toBe("conflict")
  expect(compareCalculation(shipped, proposal(8), sources)).toBe("match")
})

test("changing one source value invalidates the stale quote and swaps the matching result", async () => {
  const changed = sourcesFor(7)
  const stale = plan("subtract")
  const original = solveCalculation(packet(outgoing, sources), stale)
  await expect(Promise.resolve().then(() => solveCalculation(packet(outgoing, changed), stale)))
    .rejects.toMatchObject({issue: "quote", message: "DECISION_CALCULATION_INVALID"})
  const revised = solveCalculation(packet(outgoing, changed), plan("subtract", 7))

  expect(revised.calculation).toMatchObject({status: "calculated", results: [{value: "5"}]})
  expect(compareCalculation(original, proposal(8), sources)).toBe("match")
  expect(compareCalculation(revised, proposal(8), changed)).toBe("conflict")
  expect(compareCalculation(original, proposal(5), sources)).toBe("conflict")
  expect(compareCalculation(revised, proposal(5), changed)).toBe("match")
})

test("changing only the explicit unit creates a conflict", () => {
  const solved = solveCalculation(packet(outgoing, sources), plan("subtract"))
  expect(compareCalculation(solved, proposal(8), sources)).toBe("match")
  expect(compareCalculation(solved, proposal(8, "kg"), sources)).toBe("conflict")
})

test("nonnumeric answers can carry exact numeric citations but cannot hide a quantity in one", () => {
  const none = solveCalculation(packet("What kind of record is this?", sources), '{"status":"none"}')
  const citation = {reference: reference + "#L2", quote: "Transfer mass 4 grams"}
  const description = {kind: "inventory record", citation}
  expect(none.calculation).toEqual({status: "none"})
  expect(compareCalculation(none, JSON.stringify(description), sources)).toBe("none")
  expect(compareCalculation(none, JSON.stringify({
    ...description, citation: {...citation, quote: "Transfer mass 4 grams. Closing stock 8 grams"},
  }), sources)).toBe("unresolved")

  const solved = solveCalculation(packet(outgoing, sources), plan("subtract"))
  expect(compareCalculation(solved, JSON.stringify({stock: 8, unit: "g", citation}), sources)).toBe("match")
  expect(compareCalculation(solved, JSON.stringify({stock: citation, unit: "g"}), sources)).toBe("unresolved")
})

test("a shared wrong direction can match while failing independent inventory arithmetic", () => {
  const expected = 12 - 4
  const assumedIncoming = 12 + 4
  const wrong = solveCalculation(packet(outgoing, sources), plan("add"))
  expect(wrong.calculation).toMatchObject({status: "calculated", results: [{value: String(assumedIncoming)}]})
  expect(assumedIncoming).not.toBe(expected)
  expect(compareCalculation(wrong, proposal(assumedIncoming), sources)).toBe("match")
  expect(compareCalculation(wrong, proposal(expected), sources)).toBe("conflict")
})
