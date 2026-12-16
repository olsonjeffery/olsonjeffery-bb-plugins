// contract.ts — the plugin's RPC contract.
//
// The frontend (the dashboard and the embeddable run modal) reads and runs
// through these methods; the CLI wraps the same handlers, so a thread agent
// (`bb outcomes`) and the UI see one behavior.

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const outcomeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string(),
  enabled: z.boolean(),
  dmqlEntry: z.string(),
  questionKind: z.enum(["noul", "choice", "score"]),
  preActionCount: z.number().int(),
  triggerCount: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const slotSchema = z.object({
  id: z.string(),
  label: z.string(),
  sideEffects: z.array(z.record(z.string(), z.unknown())),
});

export const outcomeSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string(),
  enabled: z.boolean(),
  dmqlEntry: z.string(),
  preActions: z.array(z.record(z.string(), z.unknown())),
  triggers: z.array(z.record(z.string(), z.unknown())),
  constraints: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const corpusBlockSchema = z.object({
  label: z.string(),
  source: z.string(),
  chars: z.number(),
  routedTo: z.string(),
  truncated: z.boolean(),
});

export const sideEffectResultSchema = z.object({
  kind: z.string(),
  label: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});

export const runRecordSchema = z.object({
  id: z.string(),
  outcomeId: z.string(),
  outcomeName: z.string(),
  dmqlEntry: z.string(),
  threadId: z.string().nullable(),
  cause: z.string(),
  startedAt: z.number(),
  finishedAt: z.number(),
  status: z.enum(["success", "error"]),
  inputs: z.array(corpusBlockSchema),
  fills: z.record(z.string(), z.string()),
  answerSummary: z.string(),
  routingNote: z.string(),
  slotLabel: z.string().nullable(),
  sideEffectResults: z.array(sideEffectResultSchema),
  error: z.string().nullable(),
});

export const dmqlEntrySummarySchema = z.object({
  uniqueName: z.string(),
  kind: z.enum(["noul", "choice", "score"]),
  instruction: z.string(),
  gapNames: z.array(z.string()),
});

export const sectionSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const personaOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  emoji: z.string().optional(),
});

export const lrqOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
});

export const rpcContract = defineRpcContract({
  /** SystemOne designation + library counts; the dashboard's first call. */
  status: {
    input: z.null(),
    output: z.object({
      systemoneEnabled: z.boolean(),
      systemoneDetail: z.string(),
      outcomeCount: z.number().int(),
      autoTriggersEnabled: z.boolean(),
      spoolsAvailable: z.boolean(),
      // The auto-run circuit breaker's live state: runs in flight (one per
      // thread max) and the (thread, Outcome) pairs currently suspended for
      // exceeding the auto-run cap.
      autoRunsInFlight: z.number().int().default(0),
      suspendedAutoRuns: z
        .array(
          z.object({
            threadId: z.string(),
            outcomeId: z.string(),
            outcomeName: z.string(),
            suspendedAt: z.number(),
          }),
        )
        .default([]),
    }),
  },

  /** The threadIds with an Outcome run in flight; LRQ's start gate reads it
   * so a queue never nudges a thread the decision model is judging. */
  activeRuns: {
    input: z.null(),
    output: z.object({ threadIds: z.array(z.string()) }),
  },
  /** Request one auto run of an attached Outcome against a thread (the LRQ's
   * head-finished-a-turn judgment). Shares the trigger system's full auto-run
   * discipline: enabled + attached + cooldown + circuit breaker + the
   * one-run-per-thread flight guard. Never re-arms a suspended pair. */
  requestRun: {
    input: z
      .object({ threadId: z.string(), outcomeId: z.string(), cause: z.string().optional() })
      .strict(),
    output: z.object({ requested: z.boolean(), reason: z.string().nullable().optional() }),
  },

  /** The Outcome library, as summary rows sorted by name. */
  listOutcomes: {
    input: z.null(),
    output: z.object({ outcomes: z.array(outcomeSummarySchema) }),
  },
  /** One Outcome blob + its DMQL entry's gaps and kind. */
  getOutcome: {
    input: z.object({ id: z.string() }).strict(),
    output: z.object({
      outcome: outcomeSchema.nullable(),
      gaps: z.array(z.string()),
      entryKind: z.enum(["noul", "choice", "score"]).nullable(),
    }),
  },
  /** Validate + store one Outcome (create or overwrite). The stored (trimmed,
   * normalized) blob comes back so an autosaving editor can adopt the
   * server's view as its baseline. */
  saveOutcome: {
    input: z.object({ outcome: z.record(z.string(), z.unknown()) }).strict(),
    output: z.object({ id: z.string(), outcome: outcomeSchema }),
  },
  /** Remove one Outcome; false when the id was unknown. */
  deleteOutcome: {
    input: z.object({ id: z.string() }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },

  /** The DMQL library (proxied from Basic SystemOne) for the question picker. */
  dmqlEntries: {
    input: z.null(),
    output: z.object({ entries: z.array(dmqlEntrySummarySchema) }),
  },
  /** Core sidenav sections for the moveSection side-effect editor. */
  listSections: {
    input: z.null(),
    output: z.object({ sections: z.array(sectionSchema) }),
  },
  /** The Personas library (empty when Personas is absent) for the spawn dropdown. */
  personaOptions: {
    input: z.null(),
    output: z.object({ personas: z.array(personaOptionSchema) }),
  },
  /** The LRQ roster (empty when the LRQ plugin is absent or holds no queues). */
  lrqOptions: {
    input: z.null(),
    output: z.object({ lrqs: z.array(lrqOptionSchema) }),
  },

  /** Dry-run: what the pre-actions would collect for a thread, right now. */
  previewInputs: {
    input: z.object({ id: z.string(), threadId: z.string().optional() }).strict(),
    output: z.object({
      inputs: z.array(
        z.object({
          label: z.string(),
          source: z.string(),
          chars: z.number(),
          error: z.string().nullable(),
        }),
      ),
      gaps: z.array(z.string()),
    }),
  },

  /** Execute one Outcome; the run modal's "Execute Outcome Now". */
  execute: {
    input: z
      .object({
        id: z.string(),
        threadId: z.string().optional(),
        fills: z.record(z.string(), z.string()).optional(),
        runtimeStateExtra: z.string().optional(),
        cause: z.string().optional(),
      })
      .strict(),
    output: z.object({ run: runRecordSchema }),
  },
  /** Recent runs, newest first (optionally one Outcome's). */
  listRuns: {
    input: z.object({ outcomeId: z.string().optional() }).strict(),
    output: z.object({ runs: z.array(runRecordSchema) }),
  },

  /** Enabled outcomes + cooldown, for the thread menu's run dropdown. */
  runnableOutcomes: {
    input: z.object({ threadId: z.string().optional() }).strict(),
    output: z.object({
      outcomes: z.array(z.object({ id: z.string(), name: z.string(), icon: z.string(), description: z.string() })),
    }),
  },

  /** Outcome↔thread attachments: the armed triggers, per thread. */
  listAttachments: {
    input: z.object({ threadId: z.string().optional() }).strict(),
    output: z.object({
      attachments: z.array(
        z.object({ threadId: z.string(), outcomeIds: z.array(z.string()) }),
      ),
    }),
  },
  /** Attach one Outcome to a thread: its triggers watch the thread. */
  attachOutcome: {
    input: z.object({ threadId: z.string(), outcomeId: z.string() }).strict(),
    output: z.object({ attached: z.boolean() }),
  },
  /** Detach one Outcome from a thread. */
  detachOutcome: {
    input: z.object({ threadId: z.string(), outcomeId: z.string() }).strict(),
    output: z.object({ attached: z.boolean() }),
  },
});

export type OutcomeSummary = z.infer<typeof outcomeSummarySchema>;
export type RunRecordDto = z.infer<typeof runRecordSchema>;
export type DmqlEntrySummary = z.infer<typeof dmqlEntrySummarySchema>;
