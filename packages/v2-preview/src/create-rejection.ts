/** Summarize extra own input fields using the trusted registration order. */
export function createRejectionDiagnostic(input: unknown, registeredFieldNames: readonly string[]) {
  const extraFields = new Set(
    input !== null && typeof input === "object" && !Array.isArray(input) ? Object.keys(input) : [],
  )
  extraFields.delete("action")
  const knownExtraFields = registeredFieldNames.filter(name => extraFields.delete(name))
  return { knownExtraFields, unknownExtraFieldCount: extraFields.size }
}