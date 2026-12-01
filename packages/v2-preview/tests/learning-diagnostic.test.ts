import { expect, test } from "bun:test"
import { learningReasons, learningVariants, parseLearningDiagnostic, type LearningReason, type LearningVariant } from "../src/learning-diagnostic.ts"

test("learning diagnostics accept only reasons their response variant can emit", () => {
  const evaluating: readonly LearningVariant[] = ["create", "graph_plain", "routed_plain"]
  const exceptions: Partial<Record<LearningReason, readonly LearningVariant[]>> = {
    no_investigation: ["uninitialized"],
    status_variant: ["routed_snapshot", "routed_finding", "routed_synthesis", "graph_snapshot", "detailed", "evidence", "legacy"],
    routed_cut: ["create", "routed_plain"],
    finding_hidden: ["routed_plain"],
  }

  for (const variant of learningVariants) {
    for (const reason of learningReasons) {
      const diagnostic = { variant, reason }
      const allowed = exceptions[reason] ?? evaluating
      expect(parseLearningDiagnostic(diagnostic)).toEqual(allowed.includes(variant) ? diagnostic : undefined)
    }
  }
})
