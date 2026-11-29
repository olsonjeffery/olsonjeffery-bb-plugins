// bb-plugin-basic-systemone — the SystemOne Decision Model foundation plugin.
//
// One job, four surfaces:
// - Settings designate the provider + decision model. Until both exist every
//   SystemOne feature is disabled (the `bb systemone` CLI included).
// - The `bb systemone` CLI designates the model, asks questions, and works
//   the Decision Model Query Library (DMQL), echoing structured JSON.
// - The RPC contract (status / ask / listProviders / listModels / dmql.*) is
//   the library other plugins build on; the CLI wraps the same handlers.
// - The Question Library UI (app.tsx): browse, author, and experiment with
//   DMQL entries in a rail panel. Runs are ephemeral unless kept.

import {
  PluginCliError,
  type BbPluginApi,
  type PluginCliContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  SYSTEMONE_REQUEST_PATH,
  DmError,
  endpointUrl,
  listDecisionModels,
  postDecisionRequest,
  prepareRequest,
  resolveDesignation,
  type DecisionSettings,
  type DesignationStatus,
  type JsonObject,
} from "./dm.js";
import { providerProfile } from "./providers.js";
import {
  buildSystemoneCli,
  type CatalogModel,
  type CatalogProvider,
  type DesignationPatch,
} from "./cli.js";
import { rpcContract } from "./contract.js";
import {
  DmqlStore,
  buildDmqlRunParts,
  findDmqlGaps,
  summarizeDmqlEntry,
  validateUniqueName,
  type DmqlEntry,
  type DmqlEntryInput,
  type DmqlStateSource,
} from "./dmql.js";

/**
 * Resolve the host that owns the invoking CLI call: the thread's
 * environment's host when a thread invoked the command, else the server
 * machine (`bb.sdk.files`' default). Payload files for `-f` live there.
 */
async function invokingHostId(
  bb: BbPluginApi,
  ctx: PluginCliContext,
): Promise<string | undefined> {
  if (ctx.threadId === undefined) return undefined;
  try {
    const thread = await bb.sdk.threads.get({ threadId: ctx.threadId });
    if (thread.environmentId === null) return undefined;
    const environment = await bb.sdk.environments.get({
      environmentId: thread.environmentId,
    });
    return environment.hostId;
  } catch (cause) {
    bb.log.debug(
      `could not resolve the invoking host for the payload file read: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    return undefined;
  }
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loading");

  const settings = bb.settings.define({
    providerId: {
      type: "string",
      label: "Decision-model provider",
      default: "",
    },
    modelId: {
      type: "string",
      label: "Decision model",
      default: "",
    },
    baseUrl: {
      type: "string",
      label: "Endpoint base URL override",
      default: "",
    },
    apiKey: {
      type: "string",
      label: "Decision endpoint API key",
      secret: true,
    },
  });

  // Settings read fresh in every handler, so `model set` needs no reload.
  const readSettings = async (): Promise<DecisionSettings> => {
    const values = await settings.get();
    return {
      providerId: typeof values.providerId === "string" ? values.providerId : "",
      modelId: typeof values.modelId === "string" ? values.modelId : "",
      baseUrl: typeof values.baseUrl === "string" ? values.baseUrl : "",
      apiKey: typeof values.apiKey === "string" ? values.apiKey : "",
    };
  };

  // The shared core: one designation check for CLI and RPC.
  const currentDesignation = async (): Promise<DesignationStatus> => {
    const values = await readSettings();
    return resolveDesignation(values, providerProfile(values.providerId)?.baseUrl);
  };

  /** The one decision request path; CLI `question` and RPC `ask` share it. */
  async function ask(
    request: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ response: Record<string, unknown>; modelId: string; requestUrl: string }> {
    const status = await currentDesignation();
    if (!status.enabled) {
      const detail =
        status.reason === "no-provider"
          ? "no provider is designated"
          : "no decision model is designated for the provider";
      throw new DmError(`SystemOne is disabled: ${detail}.`, {
        code: "systemone_disabled",
        hint: "Designate one with `bb systemone model set <provider> <model>`.",
      });
    }
    const designation = status.designation;
    const prepared = prepareRequest(request, designation.modelId);
    const url = endpointUrl(designation.baseUrl, SYSTEMONE_REQUEST_PATH);
    const result = await postDecisionRequest({
      url,
      request: prepared,
      apiKey: designation.apiKey,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    if (result.status !== 200) {
      throw new DmError(`The decision endpoint answered HTTP ${result.status}.`, {
        code: "upstream_error",
      });
    }
    return {
      response: result.json as Record<string, unknown>,
      modelId: designation.modelId,
      requestUrl: url,
    };
  }

  // ---- DMQL: the Decision Model Query Library -----------------------------

  /** The slice of the docs plugin's readDocument output this plugin reads. */
  const docsReadDocumentOutputSchema = z
    .object({ content: z.string() })
    .passthrough();

  /** The slice of the docs plugin's listNotes output the pickers read. */
  const docsListNotesOutputSchema = z
    .object({
      vaults: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            hostId: z.string().nullable(),
          })
          .passthrough(),
      ),
      notes: z.array(
        z
          .object({
            path: z.string(),
            title: z.string(),
            preview: z.string(),
            modifiedAtMs: z.number().optional(),
          })
          .passthrough(),
      ),
      truncated: z.boolean().optional(),
    })
    .passthrough();

  const dmqlStore = new DmqlStore(bb.storage.kv);

  /**
   * Resolve one entry's state sources into plain text. `docs` sources read
   * through the Docs plugin's RPC (its vaults are filesystem-first and may
   * live on another host); a failure is a run-blocking error, never an
   * empty string riding silently into the request.
   */
  async function resolveDmqlStateSources(entry: DmqlEntry): Promise<Record<number, string>> {
    const resolved: Record<number, string> = {};
    for (let index = 0; index < entry.stateSources.length; index++) {
      const source = entry.stateSources[index]! as DmqlStateSource;
      if (source.type !== "docs") continue;
      try {
        const read = await bb.sdk.plugins.callRpc<{ content: string }>({
          pluginId: "docs",
          method: "readDocument",
          input: { vaultId: source.vaultId, path: source.path },
          outputSchema: docsReadDocumentOutputSchema,
        });
        resolved[index] = read.content;
      } catch (cause) {
        throw new DmError(
          `Could not resolve the docs state source "${source.path}" (${source.vaultId}): ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          { code: "state_source_unresolved", hint: "Re-open the entry in the Question Library and re-pick the document." },
        );
      }
    }
    return resolved;
  }

  /**
   * The one DMQL build path: entry + runtime inputs → the exact request the
   * designated decision model would receive. Shared by `run` and `preview`;
   * throws on unknown names, unfilled gaps, unresolved docs sources, and the
   * designation gate.
   */
  async function buildDmqlRequest(
    uniqueName: string,
    input: {
      fills?: Record<string, string>;
      runtimeState?: string;
      runtimeInstruction?: string;
    },
  ): Promise<{ request: JsonObject; modelId: string; requestUrl: string; apiKey: string }> {
    const name = validateUniqueName(uniqueName);
    const entry = await dmqlStore.get(name);
    if (entry === null) {
      throw new DmError(`No DMQL entry named "${name}".`, {
        code: "dmql_unknown",
        hint: "List the entries with `bb systemone dmql list`.",
      });
    }
    const resolvedDocs = await resolveDmqlStateSources(entry);
    const parts = buildDmqlRunParts(entry, {
      fills: input.fills,
      runtimeState: input.runtimeState,
      runtimeInstruction: input.runtimeInstruction,
      resolvedDocs,
    });
    const status = await currentDesignation();
    if (!status.enabled) {
      const detail =
        status.reason === "no-provider"
          ? "no provider is designated"
          : "no decision model is designated for the provider";
      throw new DmError(`SystemOne is disabled: ${detail}.`, {
        code: "systemone_disabled",
        hint: "Designate one with `bb systemone model set <provider> <model>`.",
      });
    }
    const designation = status.designation;
    const request: JsonObject = { model: designation.modelId };
    if (parts.state !== "") request["state"] = parts.state;
    request["questions"] = { [entry.uniqueName]: parts.question };
    const url = endpointUrl(designation.baseUrl, SYSTEMONE_REQUEST_PATH);
    return { request, modelId: designation.modelId, requestUrl: url, apiKey: designation.apiKey };
  }

  /** Execute one built request through the designated decision model. */
  async function dmqlExecute(
    uniqueName: string,
    input: {
      fills?: Record<string, string>;
      runtimeState?: string;
      runtimeInstruction?: string;
      timeoutMs?: number;
    },
    options: { signal?: AbortSignal },
  ): Promise<{ request: JsonObject; response: Record<string, unknown>; modelId: string; requestUrl: string }> {
    const built = await buildDmqlRequest(uniqueName, input);
    const result = await postDecisionRequest({
      url: built.requestUrl,
      request: built.request,
      apiKey: built.apiKey,
      timeoutMs: input.timeoutMs,
      signal: options.signal,
    });
    if (result.status !== 200) {
      throw new DmError(`The decision endpoint answered HTTP ${result.status}.`, {
        code: "upstream_error",
      });
    }
    return {
      request: built.request,
      response: result.json as Record<string, unknown>,
      modelId: built.modelId,
      requestUrl: built.requestUrl,
    };
  }

  const listProviders = async (): Promise<CatalogProvider[]> => {
    const providers = await bb.sdk.providers.list();
    return providers.map((provider) => ({
      id: provider.id,
      displayName: provider.displayName,
      available: provider.available,
    }));
  };

  const listCatalogModels = async (providerId: string): Promise<CatalogModel[]> => {
    const options = await bb.sdk.providers.models({ providerId });
    return options.models.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      description: model.description,
    }));
  };

  // ---- CLI ----------------------------------------------------------------

  bb.cli.register(
    buildSystemoneCli({
      readSettings,
      patchSettings: async (patch: DesignationPatch) => {
        await settings.experimental_set({
          providerId: patch.providerId,
          modelId: patch.modelId,
          baseUrl: patch.baseUrl,
          ...(patch.apiKey === undefined ? {} : { apiKey: patch.apiKey }),
        });
        return readSettings();
      },
      listCatalogProviders: listProviders,
      listCatalogModels,
      dmql: {
        dmqlList: () => dmqlStore.list(),
        dmqlGet: (uniqueName) => dmqlStore.get(uniqueName),
        dmqlSet: (input: DmqlEntryInput) => dmqlStore.set(input),
        dmqlDelete: (uniqueName: string) => dmqlStore.delete(uniqueName),
        dmqlRun: (
          uniqueName: string,
          input: {
            fills?: Record<string, string>;
            runtimeState?: string;
            runtimeInstruction?: string;
            timeoutMs?: number;
          },
        ) => dmqlExecute(uniqueName, input, {}),
        dmqlPreview: async (
          uniqueName: string,
          input: {
            fills?: Record<string, string>;
            runtimeState?: string;
            runtimeInstruction?: string;
          },
        ) => {
          const built = await buildDmqlRequest(uniqueName, input);
          return built.request;
        },
      },
      readPayloadFile: async (ctx: PluginCliContext, path: string) => {
        const trimmed = path.trim();
        let absolute = trimmed;
        if (absolute.startsWith("~")) {
          throw new PluginCliError(
            "The payload file path must be absolute (a leading ~ is not resolved).",
            { code: "invalid_value" },
          );
        }
        if (!absolute.startsWith("/")) {
          if (ctx.cwd === undefined) {
            throw new PluginCliError("The payload file path must be absolute.", {
              code: "invalid_value",
              hint: "Pass an absolute path, e.g. --file /tmp/request.json.",
            });
          }
          absolute = `${ctx.cwd.replace(/\/+$/, "")}/${absolute}`;
        }
        const hostId = await invokingHostId(bb, ctx);
        try {
          const file = await bb.sdk.files.read({ hostId, path: absolute });
          return file.contentEncoding === "base64"
            ? Buffer.from(file.content, "base64").toString("utf8")
            : file.content;
        } catch (cause) {
          throw new PluginCliError(
            `Could not read the payload file: ${cause instanceof Error ? cause.message : String(cause)}`,
            {
              code: "payload_file_unreadable",
              hint:
                "--file reads the file from the invoking thread's host; " +
                "check the path, or pass the payload as the JSON argument.",
            },
          );
        }
      },
    }),
  );

  // ---- RPC (the library other plugins build on) ---------------------------

  bb.rpc.register(
    rpcContract,
    {
      status: async () => {
        const values = await readSettings();
        const profile = providerProfile(values.providerId);
        const status = resolveDesignation(values, profile?.baseUrl);
        const effectiveBase =
          values.baseUrl !== "" ? values.baseUrl : (profile?.baseUrl ?? "");
        let requestUrl = "";
        if (effectiveBase !== "") {
          try {
            requestUrl = endpointUrl(effectiveBase, SYSTEMONE_REQUEST_PATH);
          } catch {
            requestUrl = ""; // an invalid stored override surfaces when it is used
          }
        }
        const baseUrlSource =
          effectiveBase === ""
            ? null
            : values.baseUrl !== ""
              ? ("override" as const)
              : profile !== null
                ? ("profile" as const)
                : null;
        return {
          enabled: status.enabled,
          disabledReason: status.enabled ? null : status.reason,
          providerId: values.providerId,
          modelId: values.modelId,
          baseUrl: effectiveBase,
          baseUrlSource,
          requestUrl,
          apiKeySet: values.apiKey !== "",
        };
      },
      ask: async (input, context) =>
        ask(input.request, {
          timeoutMs: input.timeoutMs,
          signal: context.experimental_signal,
        }),
      listProviders: async () => {
        const providers = await listProviders();
        return {
          providers: [
            {
              id: "liquid",
              displayName: "Liquid AI (hosted decision models)",
              source: "builtin" as const,
              decisionEndpoint: true,
              available: null,
              notes:
                "SystemOne API at api.liquid.ai; Bearer LIQUID_API_KEY. Hosted models: d1.2, d1.2-ultra.",
            },
            {
              id: "llama-server",
              displayName: "llama.cpp llama serve (local decision models)",
              source: "builtin" as const,
              decisionEndpoint: true,
              available: null,
              notes:
                "POST /v1/systemone from `llama serve` (llama.cpp 0.8.0+); open-weight d1 GGUF servers answer Noul, Choice, and Score over text, pictures, and video.",
            },
            ...providers
              .filter(
                (provider) => provider.id !== "liquid" && provider.id !== "llama-server",
              )
              .map((provider) => ({
                id: provider.id,
                displayName: provider.displayName,
                source: "catalog" as const,
                decisionEndpoint: false,
                available: provider.available,
                notes:
                  "BB provider catalog; decision requests need --base-url (and an API key when the endpoint needs one).",
              })),
          ],
        };
      },
      listModels: async ({ providerId }) => {
        const values = await readSettings();
        const profile = providerProfile(providerId);
        if (profile === null) {
          const models = await listCatalogModels(providerId);
          return {
            providerId,
            models: models.map((model) => ({
              id: model.id,
              description: model.description ?? model.displayName,
              releaseDate: null,
              inputModalities: null,
            })),
          };
        }
        const base =
          values.providerId === providerId && values.baseUrl !== ""
            ? values.baseUrl
            : profile.baseUrl;
        const models = await listDecisionModels({
          url: endpointUrl(base, profile.modelsPath ?? "/v1/models"),
          apiKey: values.apiKey,
        });
        return { providerId, models };
      },

      // ---- DMQL handlers --------------------------------------------------

      dmqlList: async () => ({ entries: await dmqlStore.list() }),
      dmqlGet: async ({ uniqueName }) => {
        const name = validateUniqueName(uniqueName);
        const entry = await dmqlStore.get(name);
        if (entry === null) return { entry: null, gaps: [] };
        return { entry, gaps: findDmqlGaps(entry.question) };
      },
      dmqlSet: async ({ entry }) => {
        const stored = await dmqlStore.set(entry);
        return { entry: stored, gaps: findDmqlGaps(stored.question) };
      },
      dmqlDelete: async ({ uniqueName }) => ({ deleted: await dmqlStore.delete(uniqueName) }),
      dmqlRun: async (input, context) => {
        const built = await dmqlExecute(input.uniqueName, input, {
          signal: context.experimental_signal,
        });
        return built;
      },
      dmqlRunsList: async ({ uniqueName }) => ({
        runs: await dmqlStore.listRuns(uniqueName),
      }),
      dmqlRunKeep: async ({ uniqueName, run }) => {
        const name = validateUniqueName(uniqueName);
        const kept = await dmqlStore.keepRun({
          uniqueName: name,
          request: run.request,
          response: run.response,
          modelId: run.modelId,
        });
        return { run: kept };
      },
      dmqlRunDelete: async ({ uniqueName, runId }) => ({
        deleted: await dmqlStore.deleteRun(uniqueName, runId),
      }),
      dmqlDocsList: async ({ vaultId }) => {
        const listed = await bb.sdk.plugins.callRpc<
          z.infer<typeof docsListNotesOutputSchema>
        >({
          pluginId: "docs",
          method: "listNotes",
          input: vaultId === undefined ? null : { vaultId },
          outputSchema: docsListNotesOutputSchema,
        });
        return {
          vaults: listed.vaults.map((vault) => ({
            id: vault.id,
            name: vault.name,
            hostId: vault.hostId ?? null,
          })),
          notes: listed.notes.map((note) => ({
            path: note.path,
            title: note.title,
            preview: note.preview,
            modifiedAtMs: typeof note.modifiedAtMs === "number" ? note.modifiedAtMs : null,
          })),
          truncated: listed.truncated === true,
        };
      },
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "SystemOne Decision Model library: designate a provider + decision model, ask full SystemOne requests, list decision-model providers and models, and work the Decision Model Query Library (DMQL template questions).",
    },
  );

  bb.onDispose(() => {
    bb.log.info("disposed");
  });

  bb.log.info("loaded");
}
