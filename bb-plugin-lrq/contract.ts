// contract.ts — the plugin's RPC contract.
//
// The settings UI, the composer/badge surfaces, and the Outcome plugin all
// read and write through these methods; the `bb lrq` CLI wraps the same
// handlers, so a thread agent and the UI see one behavior.

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const lrqSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  topPoolSize: z.number().int(),
  resource: z.object({ providerId: z.string(), model: z.string() }),
  personaId: z.string().nullable(),
  /** The Outcome attached to every parked thread; its own triggers judge them. */
  outcomeId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const queuedThreadSchema = z.object({
  threadId: z.string(),
  title: z.string(),
  lrqId: z.string(),
  position: z.number().int(),
  queuedAt: z.number(),
  resolution: z.enum(["done", "failed"]).nullable(),
  /** Blocked / inactive: set aside pending user activity. */
  blocked: z.boolean().default(false),
  blockedAt: z.number().nullable().default(null),
  blockedReason: z.string().nullable().default(null),
});

export const queueStatusSchema = z.object({
  threadId: z.string(),
  position: z.enum(["none", "top-pool", "queued", "blocked", "done", "failed"]),
  lrqId: z.string().nullable(),
  lrqName: z.string().nullable(),
  lrqColor: z.string().nullable(),
  index: z.number().int().nullable(),
  topPoolSize: z.number().int().nullable(),
  resolution: z.string().nullable(),
  blocked: z.boolean().default(false),
});

export const lrqSummarySchema = z.object({
  lrq: lrqSchema,
  /** Parked threads, in FIFO order. */
  queued: z.array(queuedThreadSchema),
});

export const resourceOptionSchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  model: z.string(),
  displayName: z.string(),
});

export const outcomeOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
});

export const rpcContract = defineRpcContract({
  /** The full LRQ list with its queues and outcome state, for the settings UI. */
  listLrqs: {
    input: z.null(),
    output: z.object({ lrqs: z.array(lrqSummarySchema) }),
  },
  /** Validate + store one LRQ (create or overwrite); the settings editor's save. */
  saveLrq: {
    input: z.object({ lrq: z.record(z.string(), z.unknown()) }).strict(),
    output: z.object({ lrq: lrqSchema }),
  },
  /** Remove one LRQ and unpark its threads; false when the id was unknown. */
  deleteLrq: {
    input: z.object({ id: z.string() }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },

  /** Park one thread: halt its activity, narrow it, queue it FIFO. */
  pushOnto: {
    input: z
      .object({
        lrqId: z.string(),
        threadId: z.string(),
        /** Park at the head of the queue instead of the tail. */
        top: z.boolean().optional(),
        /** Skip the entry halt: for a thread parked the moment it was
         * created (the pending park, the spawn-continuity park), where the
         * in-flight turn IS the thread's queued work and halting it would
         * kill the spawn and fire every attached Outcome on the idle. */
        halt: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ entry: queuedThreadSchema }),
  },
  /** Unpark a thread: clear its assignment, stop any in-flight turn, restore its provider. */
  shiftOut: {
    input: z.object({ threadId: z.string() }).strict(),
    output: z.object({ removed: z.boolean() }),
  },
  /** Block a parked thread: it stays parked but inactive until user activity (or `bb lrq unblock`) returns it to the back of the queue. */
  blockThread: {
    input: z.object({ threadId: z.string(), reason: z.string().optional() }).strict(),
    output: z.object({ blocked: z.boolean(), entry: queuedThreadSchema }),
  },
  /** Unblock a parked thread: it returns to the BACK of its LRQ's queue. */
  unblockThread: {
    input: z.object({ threadId: z.string() }).strict(),
    output: z.object({ unblocked: z.boolean() }),
  },
  /**
   * Resolve a parked thread: keep (clear the resolution and re-arm), done,
   * or failed (raises attention). The Outcomes plugin's pluginRpc side
   * effect resolves threads through this — the same path `bb lrq mark` wraps
   * — so a resolution never depends on the bb CLI being on PATH.
   */
  markThread: {
    input: z
      .object({
        threadId: z.string(),
        resolution: z.enum(["keep", "done", "failed"]),
        message: z.string().optional(),
      })
      .strict(),
    output: z.object({ marked: z.boolean() }),
  },
  /** Re-order one parked thread (the "move into top-pool" tooling). */
  moveIntoTopPool: {
    input: z.object({ threadId: z.string() }).strict(),
    output: z.object({ moved: z.boolean(), index: z.number().int().nullable() }),
  },
  /** One parked thread's live queue status (the composer dropdown reads it). */
  queueStatus: {
    input: z.object({ threadId: z.string() }).strict(),
    output: queueStatusSchema,
  },
  /**
   * Every parked thread's queue status, keyed for batch reads (the settings
   * UI lists their current state).
   */
  queueStatuses: {
    input: z.object({ threadIds: z.array(z.string()) }).strict(),
    output: z.object({ statuses: z.array(queueStatusSchema) }),
  },
  /**
   * Arm a pending park: the next thread created in this project (within a
   * short window) parks onto the LRQ. The new-thread orchestrator's LRQ
   * dropdown arms this when its composer submits — the thread only exists
   * after the send, so the park happens server-side the moment it appears.
   */
  armPendingPark: {
    input: z.object({ projectId: z.string(), lrqId: z.string() }).strict(),
    output: z.object({ armed: z.boolean() }),
  },

  /**
   * The LRQ assignments for a batch of threads (the sidebar row badge and the
   * batched assignment cache read them), each with its live queue position and
   * enough context to draw the badge: top-pool state, the LRQ's name/color,
   * and the thread's resolution.
   */
  threadAssignments: {
    input: z.object({ threadIds: z.array(z.string()) }).strict(),
    output: z.object({
      assignments: z.array(
        z.object({
          threadId: z.string(),
          lrqId: z.string(),
          /** 0-based index in the LRQ's FIFO queue; null when its LRQ vanished. */
          position: z.number().int().nullable(),
          inTopPool: z.boolean(),
          lrqName: z.string().nullable(),
          lrqColor: z.string().nullable(),
          topPoolSize: z.number().int().nullable(),
          resolution: z.string().nullable(),
          /** Blocked / inactive: set aside pending user activity. */
          blocked: z.boolean().default(false),
        }),
      ),
    }),
  },

  /** The provider+model roster for the settings resource picker. */
  agentOptions: {
    input: z.null(),
    output: z.object({ options: z.array(resourceOptionSchema) }),
  },
  /** The enabled Outcomes library (proxied from the Outcomes plugin). */
  outcomeOptions: {
    input: z.null(),
    output: z.object({ outcomes: z.array(outcomeOptionSchema) }),
  },
  /** The published personas (proxied from the Personas plugin). */
  personaOptions: {
    input: z.null(),
    output: z.object({
      personas: z.array(z.object({ id: z.string(), name: z.string(), icon: z.string() })),
    }),
  },

  /** Dependency health: basic-systemone, outcomes, personas. */
  status: {
    input: z.null(),
    output: z.object({
      outcomesAvailable: z.boolean(),
      outcomesDetail: z.string(),
      personasAvailable: z.boolean(),
      lrqCount: z.number().int(),
      parkedCount: z.number().int(),
    }),
  },
});

export type LrqDto = z.infer<typeof lrqSchema>;
export type LrqSummary = z.infer<typeof lrqSummarySchema>;
export type QueuedThread = z.infer<typeof queuedThreadSchema>;
export type QueueStatus = z.infer<typeof queueStatusSchema>;
export type ResourceOption = z.infer<typeof resourceOptionSchema>;
export type OutcomeOption = z.infer<typeof outcomeOptionSchema>;