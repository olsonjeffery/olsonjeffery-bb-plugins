// contract.ts — the plugin's RPC contract.
//
// This is the library surface other plugins build on: they call these
// methods with `bb.sdk.plugins.callRpc({ pluginId: "basic-systemone", … })`.
// The CLI wraps the same handlers, so a thread agent (through `bb systemone`)
// and a dependent plugin see one behavior.
//
// The contract stays deliberately loose about SystemOne request and answer
// bodies: they are forwarded and echoed as received, validated only where a
// shape is certain (the top-level response envelope).

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const systemoneStatusOutput = z.object({
  enabled: z.boolean(),
  /** Present when disabled: "no-provider" | "no-model". */
  disabledReason: z.enum(["no-provider", "no-model"]).nullable(),
  providerId: z.string(),
  modelId: z.string(),
  /** Effective SystemOne base URL, "" when unresolved. */
  baseUrl: z.string(),
  /** Where the base URL came from, null when disabled or unresolved. */
  baseUrlSource: z.enum(["override", "profile"]).nullable(),
  /** URL the request would POST to, "" when unresolved. */
  requestUrl: z.string(),
  apiKeySet: z.boolean(),
});

export const systemoneAskInput = z
  .object({
    /** The full SystemOne request; `model` may be omitted (designation fills it). */
    request: z.record(z.string(), z.unknown()),
    /** Clamp for the upstream call; defaults to 60s, capped at 60s. */
    timeoutMs: z.number().int().min(1000).max(60_000).optional(),
  })
  .strict();

export const systemoneAskOutput = z.object({
  /** The SystemOne response body: { model, answers, usage }. */
  response: z.record(z.string(), z.unknown()),
  modelId: z.string(),
  requestUrl: z.string(),
});

export const systemoneProvidersOutput = z.object({
  providers: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      /** "builtin" profiles speak the SystemOne API natively; "catalog" is BB's provider directory. */
      source: z.enum(["builtin", "catalog"]),
      /** True when a SystemOne decision endpoint is known without --base-url. */
      decisionEndpoint: z.boolean(),
      /** Catalog availability; null for builtin profiles. */
      available: z.boolean().nullable(),
      notes: z.string(),
    }),
  ),
});

export const systemoneModelsOutput = z.object({
  providerId: z.string(),
  models: z.array(
    z.object({
      id: z.string(),
      description: z.string().nullable(),
      releaseDate: z.string().nullable(),
      inputModalities: z.array(z.string()).nullable(),
    }),
  ),
});

// ---- DMQL (Decision Model Query Library) -----------------------------------

export const dmqlStateSourceSchema = z.union([
  z.object({ type: z.literal("text"), content: z.string() }).strict(),
  z.object({ type: z.literal("docs"), vaultId: z.string(), path: z.string() }).strict(),
]);

export const dmqlEntrySchema = z
  .object({
    uniqueName: z.string(),
    kind: z.enum(["noul", "choice", "score"]),
    /** SystemOne question body WITHOUT state/instructions; may carry ${gaps}. */
    question: z.record(z.string(), z.unknown()),
    stateSources: z.array(dmqlStateSourceSchema),
    instruction: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const dmqlEntryInputSchema = z
  .object({
    uniqueName: z.string(),
    kind: z.enum(["noul", "choice", "score"]),
    question: z.record(z.string(), z.unknown()),
    stateSources: z.array(dmqlStateSourceSchema),
    instruction: z.string(),
  })
  .strict();

export const dmqlSummarySchema = z.object({
  uniqueName: z.string(),
  kind: z.enum(["noul", "choice", "score"]),
  instruction: z.string(),
  stateSourceCount: z.number().int(),
  gapNames: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const dmqlEntryOutputSchema = z.object({
  entry: dmqlEntrySchema.nullable(),
  /** The question's ${gap} names, sorted; the run-time fill-in list. */
  gaps: z.array(z.string()),
});

export const dmqlRunOutputSchema = z.object({
  /** The exact request sent, gaps filled: { model, state, questions }. */
  request: z.record(z.string(), z.unknown()),
  /** The SystemOne response body: { model, answers, usage }. */
  response: z.record(z.string(), z.unknown()),
  modelId: z.string(),
  requestUrl: z.string(),
});

export const dmqlKeptRunSchema = z.object({
  runId: z.string(),
  uniqueName: z.string(),
  keptAt: z.string(),
  request: z.record(z.string(), z.unknown()),
  response: z.record(z.string(), z.unknown()),
  modelId: z.string(),
});

export const dmqlDocsListOutputSchema = z.object({
  vaults: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** Host id the vault lives on, null for server-local vaults. */
      hostId: z.string().nullable(),
    }),
  ),
  notes: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      preview: z.string(),
      modifiedAtMs: z.number().nullable(),
    }),
  ),
  truncated: z.boolean(),
});

export const rpcContract = defineRpcContract({
  /** Designation + gate state; the first thing a dependent plugin checks. */
  status: { input: z.null(), output: systemoneStatusOutput },
  /** Post one full SystemOne request; throws with a code when gated or rejected. */
  ask: { input: systemoneAskInput, output: systemoneAskOutput },
  /** The models-dropdown data: builtin profiles plus BB's provider catalog. */
  listProviders: { input: z.null(), output: systemoneProvidersOutput },
  /** One provider's decision models. */
  listModels: {
    input: z.object({ providerId: z.string() }).strict(),
    output: systemoneModelsOutput,
  },

  // ---- DMQL: the template question library ------------------------------

  /** All entries, as summary rows sorted by uniqueName. */
  dmqlList: {
    input: z.null(),
    output: z.object({ entries: z.array(dmqlSummarySchema) }),
  },
  /** One entry blob + its gap names; `entry` is null when the name is unknown. */
  dmqlGet: {
    input: z.object({ uniqueName: z.string() }).strict(),
    output: dmqlEntryOutputSchema,
  },
  /** Validate + store one entry (create or overwrite by uniqueName). */
  dmqlSet: {
    input: z.object({ entry: dmqlEntryInputSchema }).strict(),
    output: dmqlEntryOutputSchema,
  },
  /** Remove one entry; false when the name was unknown. */
  dmqlDelete: {
    input: z.object({ uniqueName: z.string() }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },
  /** Fill + execute one entry through the designated decision model. */
  dmqlRun: {
    input: z
      .object({
        uniqueName: z.string(),
        /** Template gap values keyed by gap name; every gap must be filled. */
        fills: z.record(z.string(), z.string()).optional(),
        /** Extra state appended after the entry's pre-packed sources. */
        runtimeState: z.string().optional(),
        /** Extra instruction text appended after the entry's label. */
        runtimeInstruction: z.string().optional(),
        timeoutMs: z.number().int().min(1000).max(60_000).optional(),
      })
      .strict(),
    output: dmqlRunOutputSchema,
  },
  /** Kept runs of one entry, newest first. */
  dmqlRunsList: {
    input: z.object({ uniqueName: z.string() }).strict(),
    output: z.object({ runs: z.array(dmqlKeptRunSchema) }),
  },
  /** Keep (opt-in persist) one run result. */
  dmqlRunKeep: {
    input: z.object({ run: dmqlRunOutputSchema, uniqueName: z.string() }).strict(),
    output: z.object({ run: dmqlKeptRunSchema }),
  },
  /** Delete one kept run; false when it was already gone. */
  dmqlRunDelete: {
    input: z.object({ uniqueName: z.string(), runId: z.string() }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },
  /** Docs-vault browser data for state-source pickers (via the docs plugin). */
  dmqlDocsList: {
    input: z.object({ vaultId: z.string().optional() }).strict(),
    output: dmqlDocsListOutputSchema,
  },
});

export type SystemoneStatus = z.infer<typeof systemoneStatusOutput>;
export type SystemoneAskResult = z.infer<typeof systemoneAskOutput>;
export type SystemoneProviders = z.infer<typeof systemoneProvidersOutput>;
export type SystemoneModels = z.infer<typeof systemoneModelsOutput>;
export type DmqlEntry = z.infer<typeof dmqlEntrySchema>;
export type DmqlEntryInput = z.infer<typeof dmqlEntryInputSchema>;
export type DmqlSummary = z.infer<typeof dmqlSummarySchema>;
export type DmqlRunResult = z.infer<typeof dmqlRunOutputSchema>;
export type DmqlKeptRun = z.infer<typeof dmqlKeptRunSchema>;
export type DmqlDocsList = z.infer<typeof dmqlDocsListOutputSchema>;
export type DmqlStateSource = z.infer<typeof dmqlStateSourceSchema>;
