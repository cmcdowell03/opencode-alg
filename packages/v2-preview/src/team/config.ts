import { z } from "zod"

export const TEAM_TOOL_NAME = "alg_team"

export const modelRefSchema = z.object({
  providerID: z.string().regex(/^[\w.-]{1,128}$/),
  id: z.string().regex(/^[\w.:/-]{1,128}$/),
}).strict()
export type ModelRef = z.output<typeof modelRefSchema>

export const specialistIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
const actionName = z.string().regex(/^[\w.*-]{1,128}$/)

export const specialistSchema = z.object({
  id: specialistIdSchema,
  /** OpenCode subagent that supplies the permission envelope. */
  agent: z.string().regex(/^[\w-]{1,80}$/),
  kind: z.enum(["worker", "checker"]).default("worker"),
  tier: z.enum(["fast", "strong"]).optional(),
  model: modelRefSchema.optional(),
  /** Native skill IDs attached to every prompt for this specialist, and only those. */
  skills: z.array(z.string().regex(/^[\w.:-]{1,128}$/)).max(8).default([]),
  /** Extra permission actions denied for this specialist's sessions, e.g. "edit" or "bash". */
  deny: z.array(actionName).max(16).default([]),
  instructions: z.string().trim().min(1).max(2000),
  when: z.string().trim().min(1).max(280),
  /** May change project files. Needs `development`; one such worker runs at a time in a project. */
  writes: z.literal(true).optional(),
}).strict().refine(s => !(s.tier && s.model), { message: "tier and model are exclusive" })
  .refine(s => !(s.writes && s.kind === "checker"), { message: "a checker cannot have writes" })
export type Specialist = z.output<typeof specialistSchema>

export const teamConfigSchema = z.object({
  specialists: z.array(specialistSchema).min(1).max(32)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, { message: "specialist IDs must be unique" }),
  models: z.object({ fast: modelRefSchema.optional(), strong: modelRefSchema.optional() }).strict().default({}),
  concurrency: z.number().int().min(1).max(8).default(4),
  maxWorkersPerRun: z.number().int().min(1).max(64).default(24),
  maxDispatchesPerSession: z.number().int().min(1).max(256).default(64),
  /** Fresh workers a task may get after a failed session or a report that stayed unusable. */
  retries: z.number().int().min(0).max(3).default(1),
  waitMs: z.number().int().min(1_000).max(3_600_000).default(900_000),
  learning: z.object({
    /**
     * verified: a worker lesson proposed or confirmed in minCorroboration separate runs, or by more than minCorroboration
     * separate workers, is tried on about half of its specialist's later tasks and adopted only when those tasks did no worse
     * than the rest.
     */
    promotion: z.enum(["off", "owner", "corroborated", "verified"]).default("owner"),
    minCorroboration: z.number().int().min(2).max(10).default(2),
    playbookChars: z.number().int().min(200).max(4000).default(1500),
    /** Tasks needed with and without a note on trial before it can be adopted or retired. */
    trialTasks: z.number().int().min(2).max(50).default(6),
    /** Tasks on each side after which a note with no measurable benefit or harm is retired. */
    trialMax: z.number().int().min(4).max(200).default(24),
  }).strict().default({ promotion: "owner", minCorroboration: 2, playbookChars: 1500, trialTasks: 6, trialMax: 24 }),
  /**
   * Range fan-outs sized from measured worker context use. Off by default. When measured, the plugin
   * records how full each slice's worker got, keeps that as a fact per specialist and model, and cuts
   * later ranges so one slice fills about `target` of a worker's context; with no fact yet it probes
   * one slice first and cuts the rest from what that slice measured.
   */
  sizing: z.object({
    mode: z.enum(["off", "measured"]).default("off"),
    target: z.number().min(0.1).max(0.6).default(0.33),
  }).strict().default({ mode: "off", target: 0.33 }),
  /**
   * Building software over many runs. Off unless present. Adds workers that change files, commands the plugin runs itself
   * to decide whether work passed, and a project plan of milestones that outlives the session.
   */
  development: z.object({
    /** Checker that accepts milestones; the first checker in the roster when absent. */
    checker: specialistIdSchema.optional(),
    verifyTimeoutMs: z.number().int().min(1_000).max(3_600_000).default(600_000),
    /** Attempts a task gets to make its commands pass. */
    verifyAttempts: z.number().int().min(1).max(6).default(3),
  }).strict().optional(),
}).strict().superRefine((config, issues) => {
  const writer = config.specialists.find(s => s.writes)
  if (writer && !config.development) issues.addIssue({ code: "custom", message: "development is required by " + writer.id + ", which has writes" })
  if (!config.development) return
  const { checker } = config.development
  if (!config.specialists.some(s => s.kind === "checker" && (!checker || s.id === checker))) {
    issues.addIssue({ code: "custom", message: checker ? "development.checker must name a checker specialist"
      : "development needs a checker specialist, which decides whether a milestone is done" })
  }
  for (const specialist of config.specialists) {
    if (specialist.tier && !config.models[specialist.tier]) {
      issues.addIssue({ code: "custom", message: `models.${specialist.tier} is required by ${specialist.id}` })
    }
  }
})
export type TeamConfig = z.output<typeof teamConfigSchema>
export type TeamConfigInput = z.input<typeof teamConfigSchema>

export function specialistModel(config: TeamConfig, specialist: Specialist, owner: ModelRef | undefined): ModelRef | undefined {
  return specialist.model ?? (specialist.tier ? config.models[specialist.tier] : undefined) ?? owner
}

export function modelKey(model: ModelRef | undefined): string {
  return model ? model.providerID + "/" + model.id : "owner"
}

export const DISPATCH_POLICY = [
  // A scout sent after the owner had already listed the sources cost a worker session and a turn for what the listing showed.
  "Size first: list the sources and read one yourself. Dispatch one fast scout to inventory them only when the listing does not say how many there are or one source does not show their format.",
  "Answer directly when the evidence fits comfortably in your own context.",
  "For moderate work use one specialist with a check by an independent checker.",
  "Fan out when the evidence is larger than half your context: one task with range or items, one slice per worker, and reduce \"sum\" when workers report numbers. Answer from the result; do not read the same evidence yourself.",
  "Ask two specialists the same question when the answer is high-stakes; the digest reports disagreement.",
  "Give feedback on reports you used or rejected so the roster's track record stays honest.",
]
