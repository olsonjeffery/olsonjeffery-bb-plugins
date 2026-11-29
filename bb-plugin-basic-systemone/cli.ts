// cli.ts — the `bb systemone` command.
//
// The spec is built by buildSystemoneCli(deps) so the server factory wires
// settings, the BB provider catalog, and host file reads in one place, and
// the handlers stay small. Every command reports the gate honestly: model
// selection stays available while every question command refuses until a
// provider + decision model are designated.

import { PluginCliError, cliCommand, defineCli, type PluginCliContext } from "@get-bb/plugin-sdk";
import { DECISION_PROVIDER_PROFILES, providerProfile, type DecisionProviderProfile } from "./providers.js";
import { findDmqlGaps } from "./dmql.js";
import type {
  DmqlEntry,
  DmqlEntryInput,
  DmqlEntrySummary,
  DmqlRunResult,
} from "./dmql.js";

/** The DMQL library slice the `dmql` commands call; handlers live server-side. */
export interface DmqlCliDeps {
  dmqlList(): Promise<DmqlEntrySummary[]>;
  dmqlGet(uniqueName: string): Promise<DmqlEntry | null>;
  dmqlSet(input: DmqlEntryInput): Promise<DmqlEntry>;
  dmqlDelete(uniqueName: string): Promise<boolean>;
  /** Build + execute one entry; throws DmError on gate/gap/HTTP failures. */
  dmqlRun(
    uniqueName: string,
    input: {
      fills?: Record<string, string>;
      runtimeState?: string;
      runtimeInstruction?: string;
      timeoutMs?: number;
    },
  ): Promise<DmqlRunResult>;
  /** Build one entry's request WITHOUT executing; same inputs as dmqlRun. */
  dmqlPreview(
    uniqueName: string,
    input: {
      fills?: Record<string, string>;
      runtimeState?: string;
      runtimeInstruction?: string;
    },
  ): Promise<JsonObject>;
}
import {
  DECISION_MODELS_PATH,
  SYSTEMONE_REQUEST_PATH,
  DmError,
  describeBadHeaderChar,
  endpointUrl,
  invalidHeaderChar,
  listDecisionModels,
  postDecisionRequest,
  prepareRequest,
  resolveDesignation,
  type DecisionDesignation,
  type DecisionSettings,
  type DecisionModelInfo,
  type JsonObject,
} from "./dm.js";

export interface CatalogProvider {
  id: string;
  displayName: string;
  available: boolean;
}

export interface CatalogModel {
  id: string;
  displayName: string;
  description: string | null;
}

/** One field set by `model set`; null resets it to its default. */
export interface DesignationPatch {
  providerId: string;
  modelId: string;
  baseUrl: string | null;
  apiKey?: string | null;
}

/** What the server factory provides; keeps handlers free of bb plumbing. */
export interface SystemoneCliDeps {
  readSettings(): Promise<DecisionSettings>;
  patchSettings(patch: DesignationPatch): Promise<DecisionSettings>;
  listCatalogProviders(): Promise<CatalogProvider[]>;
  listCatalogModels(providerId: string): Promise<CatalogModel[]>;
  /** Read a payload file from the invoking thread's host. */
  readPayloadFile(ctx: PluginCliContext, path: string): Promise<string>;
  /** Injectable fetch for tests; defaults to the global. */
  fetchImpl?: typeof fetch;
  /** The DMQL library; omitted only in tests that do not exercise `dmql`. */
  dmql?: DmqlCliDeps;
}

const DECISION_PROVIDER_IDS: ReadonlySet<string> = new Set(
  DECISION_PROVIDER_PROFILES.map((profile) => profile.id),
);

export const DEFAULT_QUESTION_TIMEOUT_MS = 60_000;
const MODELS_LIST_LIMIT = 100;

/** Translate DmError into the CLI's error envelope shape. */
function toCliError(error: unknown): unknown {
  if (error instanceof DmError) {
    return new PluginCliError(error.message, { code: error.code, hint: error.hint });
  }
  return error;
}

/** Effective base URL for listing models of one provider. */
function listingBaseUrl(
  settings: DecisionSettings,
  providerId: string,
  profile: DecisionProviderProfile | null,
): string {
  if (settings.providerId === providerId && settings.baseUrl !== "") {
    return settings.baseUrl;
  }
  if (profile !== null) return profile.baseUrl;
  throw new DmError(
    `No decision endpoint is known for provider "${providerId}": it is not a built-in profile ` +
      "and no --base-url override is stored for it.",
    {
      code: "endpoint_unresolved",
      hint:
        "Designate it with `bb systemone model set " +
        providerId +
        " <model> --base-url <url>` (SystemOne base URL, ending before /v1/systemone).",
    },
  );
}

function authLine(
  settings: DecisionSettings,
  profile: DecisionProviderProfile | null,
): string {
  if (settings.apiKey !== "") {
    const bad = invalidHeaderChar(settings.apiKey);
    if (bad !== null) {
      return (
        "Bearer API key set — but it is NOT sendable: it contains " +
        `${describeBadHeaderChar(bad)}; re-set it with --api-key-stdin`
      );
    }
    return "Bearer API key set";
  }
  if (profile === null) return "No API key set";
  return profile.auth === "none"
    ? "No auth (open endpoint)"
    : "No API key set (the endpoint may answer HTTP 401)";
}

function gateError(status: Extract<ReturnType<typeof resolveDesignation>, { enabled: false }>): PluginCliError {
  const hint =
    status.reason === "no-provider"
      ? "Run `bb systemone model set <provider> <model>` — candidates: `bb systemone model list-providers`."
      : "Run `bb systemone model list-models " +
        "<provider>` to see its decision models, then `bb systemone model set <provider> <model>`.";
  const detail =
    status.reason === "no-provider"
      ? "no provider is designated"
      : "no decision model is designated for the provider";
  return new PluginCliError(`SystemOne is disabled: ${detail}.`, {
    code: "systemone_disabled",
    hint,
  });
}

export function buildSystemoneCli(deps: SystemoneCliDeps) {
  return defineCli({
    name: "systemone",
    summary: "SystemOne decision-model queries (Basic SystemOne)",
    description:
      "Ask a designated decision model typed questions over the SystemOne API. " +
      "Everything except `model` commands stays disabled until " +
      "`bb systemone model set` picks a provider and decision model.",
    commands: {
      "model show": cliCommand({
        summary: "Show the designated provider and decision model, or why SystemOne is disabled",
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run(input) {
          const settings = await deps.readSettings();
          const profile = providerProfile(settings.providerId);
          const status = resolveDesignation(settings, profile?.baseUrl);
          const effectiveBase =
            settings.baseUrl !== "" ? settings.baseUrl : (profile?.baseUrl ?? "");
          let requestUrl = "";
          if (effectiveBase !== "") {
            try {
              requestUrl = endpointUrl(effectiveBase, SYSTEMONE_REQUEST_PATH);
            } catch {
              requestUrl = ""; // an invalid stored override surfaces when it is used
            }
          }
          const baseUrlSource =
            settings.baseUrl !== "" ? "override" : profile !== null ? "profile" : null;
          if (input.options.json) {
            return {
              exitCode: 0,
              stdout:
                JSON.stringify(
                  status.enabled
                    ? {
                        enabled: true,
                        disabledReason: null,
                        providerId: settings.providerId,
                        modelId: settings.modelId,
                        baseUrl: status.designation.baseUrl,
                        baseUrlSource,
                        requestUrl,
                        apiKeySet: settings.apiKey !== "",
                      }
                    : {
                        enabled: false,
                        disabledReason: status.reason,
                        providerId: settings.providerId,
                        modelId: settings.modelId,
                        baseUrl: effectiveBase,
                        baseUrlSource,
                        requestUrl,
                        apiKeySet: settings.apiKey !== "",
                      },
                ) + "\n",
            };
          }
          if (!status.enabled) {
            const lines =
              status.reason === "no-provider"
                ? [
                    "SystemOne: disabled — no provider is designated.",
                    "Designate a provider and model:",
                    "  bb systemone model set <provider> <model>",
                    "Candidates:",
                    "  bb systemone model list-providers",
                  ]
                : [
                    "SystemOne: disabled — no decision model designated.",
                    `Provider "${settings.providerId}" is designated; pick its model:`,
                    `  bb systemone model list-models ${settings.providerId}`,
                    `  bb systemone model set ${settings.providerId} <model>`,
                  ];
            return { exitCode: 0, stdout: lines.join("\n") + "\n" };
          }
          const designation = status.designation;
          const lines = [
            "SystemOne: enabled",
            `Provider: ${designation.providerId}${profile === null ? "" : ` — ${profile.displayName}`}`,
            `Model: ${designation.modelId}`,
            `Endpoint: ${requestUrl} (base ${designation.baseUrlSource}: ${designation.baseUrl})`,
            `Auth: ${authLine(settings, profile)}`,
          ];
          return { exitCode: 0, stdout: lines.join("\n") + "\n" };
        },
      }),

      "model set": cliCommand({
        summary: "Designate the provider and decision model that every question command uses",
        positionals: [
          { name: "providerId", description: "Provider id (see `model list-providers`)", required: true },
          { name: "modelId", description: "Decision model id, exactly as its provider lists it", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
          "base-url": {
            type: "string",
            placeholder: "url",
            description:
              "SystemOne base URL override, ending before /v1/systemone " +
              "(required for providers without a built-in endpoint)",
          },
          "api-key": {
            type: "string",
            stdin: true,
            description:
              "Bearer API key for the decision endpoint; pipe it as --api-key-stdin to keep it out of argv",
          },
          "clear-api-key": {
            type: "boolean",
            description: "Forget the stored API key",
          },
        },
        constraints: [{ kind: "at-most-one", options: ["api-key", "clear-api-key"] }],
        async run(input) {
          const providerId = input.positionals.providerId.trim();
          const modelId = input.positionals.modelId.trim();
          if (providerId === "" || modelId === "") {
            throw new PluginCliError("The provider and model ids must not be empty.", {
              code: "invalid_value",
            });
          }
          const profile = providerProfile(providerId);
          const baseUrlOption = input.options["base-url"];
          let baseUrl: string | null;
          if (baseUrlOption !== undefined) {
            const trimmed = baseUrlOption.trim().replace(/\/+$/, "");
            let parsed: URL;
            try {
              parsed = new URL(trimmed);
            } catch {
              throw new PluginCliError(`--base-url is not a valid URL: ${trimmed}`, {
                code: "invalid_value",
                hint: "Use a base like https://api.liquid.ai/decisions or http://127.0.0.1:9931.",
              });
            }
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
              throw new PluginCliError(`--base-url must use http or https: ${trimmed}`, {
                code: "invalid_value",
              });
            }
            baseUrl = trimmed;
          } else if (profile !== null) {
            baseUrl = null; // clear any override; the profile default applies again
          } else {
            throw new PluginCliError(
              `No built-in decision endpoint for provider "${providerId}".`,
              {
                code: "endpoint_unresolved",
                hint:
                  "Pass --base-url <url> (the SystemOne base URL, ending before /v1/systemone) — " +
                  "e.g. --base-url https://api.liquid.ai/decisions or --base-url http://127.0.0.1:9931 — " +
                  "plus --api-key-stdin when the endpoint needs a key.",
              },
            );
          }
          const patch: DesignationPatch = { providerId, modelId, baseUrl };
          if (input.options["clear-api-key"]) {
            patch.apiKey = null;
          } else if (input.options["api-key"] !== undefined) {
            const bad = invalidHeaderChar(input.options["api-key"]);
            if (bad !== null) {
              throw new PluginCliError(
                "The API key cannot be sent in an HTTP Authorization header: it contains " +
                  `${describeBadHeaderChar(bad)}.`,
                {
                  code: "invalid_value",
                  hint:
                    "Paste the raw credential only — typographic dashes or smart quotes from " +
                    "copied text break HTTP headers; pipe it with --api-key-stdin.",
                },
              );
            }
            patch.apiKey = input.options["api-key"];
          }
          const settings = await deps.patchSettings(patch);
          const effectiveBase =
            settings.baseUrl !== "" ? settings.baseUrl : (providerProfile(providerId)?.baseUrl ?? "");
          if (input.options.json) {
            return {
              exitCode: 0,
              stdout:
                JSON.stringify({
                  ok: true,
                  enabled: true,
                  providerId,
                  modelId,
                  baseUrl: effectiveBase,
                  apiKeySet: settings.apiKey !== "",
                }) + "\n",
            };
          }
          const lines = [
            "Designated the SystemOne decision model:",
            `Provider: ${providerId}${profile === null ? "" : ` — ${profile.displayName}`}`,
            `Model: ${modelId}`,
            `Endpoint base: ${effectiveBase}`,
            `Auth: ${authLine(settings, providerProfile(providerId))}`,
            "SystemOne is enabled; check with `bb systemone model show`.",
          ];
          return { exitCode: 0, stdout: lines.join("\n") + "\n" };
        },
      }),

      "model clear": cliCommand({
        summary: "Clear the designation; every question command stops until a model is set again",
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run(input) {
          await deps.patchSettings({ providerId: "", modelId: "", baseUrl: null });
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify({ ok: true, enabled: false }) + "\n" };
          }
          return {
            exitCode: 0,
            stdout:
              "Cleared the designation and the endpoint override; SystemOne commands are " +
              "disabled until `bb systemone model set` runs again. The stored API key is kept; " +
              "forget it with `model set … --clear-api-key`.\n",
          };
        },
      }),

      "model list-providers": cliCommand({
        summary:
          "List providers that can serve the decision model: built-in profiles and BB's provider catalog",
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run(input) {
          let catalog: CatalogProvider[];
          try {
            catalog = await deps.listCatalogProviders();
          } catch (cause) {
            throw new PluginCliError(
              `Could not list BB's provider catalog: ${cause instanceof Error ? cause.message : String(cause)}`,
              { code: "catalog_unavailable", hint: "Check `bb provider list`." },
            );
          }
          const builtinRows = DECISION_PROVIDER_PROFILES.map((profile) => ({
            id: profile.id,
            displayName: profile.displayName,
            source: "builtin" as const,
            decisionEndpoint: true,
            available: null,
            baseUrl: profile.baseUrl,
            auth: profile.auth,
            notes: profile.notes,
          }));
          const catalogRows = catalog
            .filter((provider) => !DECISION_PROVIDER_IDS.has(provider.id))
            .map((provider) => ({
              id: provider.id,
              displayName: provider.displayName,
              source: "catalog" as const,
              decisionEndpoint: false,
              available: provider.available,
              baseUrl: null,
              auth: null,
              notes:
                "BB provider catalog; decision requests need --base-url " +
                "(and an API key when the endpoint needs one).",
            }));
          const rows = [...builtinRows, ...catalogRows];
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify({ providers: rows }, null, 2) + "\n" };
          }
          const pad = (value: string, width: number) => value.padEnd(width, " ");
          const idWidth = Math.max(...rows.map((row) => row.id.length), "Provider".length);
          const lines = [
            pad("Provider", idWidth) + "  Source    Auth     State       Name",
            ...rows.map((row) =>
              pad(row.id, idWidth) +
              "  " +
              pad(row.source, 9) +
              " " +
              pad(row.auth ?? "?", 8) +
              " " +
              pad(
                row.available === null ? "—" : row.available ? "available" : "signed out",
                11,
              ) +
              " " +
              row.displayName,
            ),
            "",
            "Set one with: bb systemone model set <provider> <model> [--base-url <url>] [--api-key-stdin]",
          ];
          return { exitCode: 0, stdout: lines.join("\n") + "\n" };
        },
      }),

      "model list-models": cliCommand({
        summary: "List the decision models one provider exposes",
        positionals: [
          { name: "providerId", description: "Provider id (see `model list-providers`)", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
          limit: {
            type: "integer",
            min: 1,
            max: 500,
            default: MODELS_LIST_LIMIT,
            description: "Cap on listed models (catalog providers can list hundreds)",
          },
        },
        async run(input, ctx) {
          const providerId = input.positionals.providerId.trim();
          const settings = await deps.readSettings();
          const profile = providerProfile(providerId);
          const models: DecisionModelInfo[] = [];
          let truncated = false;
          let total: number | undefined;
          if (profile === null) {
            let catalog: CatalogModel[];
            try {
              catalog = await deps.listCatalogModels(providerId);
            } catch (cause) {
              throw new PluginCliError(
                `Could not list models for provider "${providerId}": ${cause instanceof Error ? cause.message : String(cause)}`,
                {
                  code: "catalog_unavailable",
                  hint: "Enable or sign in to the provider first (see `bb provider list`).",
                },
              );
            }
            if (catalog.length === 0) {
              throw new PluginCliError(
                `Provider "${providerId}" listed no models.`,
                { code: "catalog_unavailable", hint: "Check `bb provider models " + providerId + "`." },
              );
            }
            total = catalog.length;
            truncated = catalog.length > input.options.limit;
            models.push(
              ...catalog.slice(0, input.options.limit).map((model) => ({
                id: model.id,
                description: model.description ?? model.displayName,
                releaseDate: null,
                inputModalities: null,
              })),
            );
          } else {
            const base = listingBaseUrl(settings, providerId, profile);
            const url = endpointUrl(base, profile.modelsPath ?? DECISION_MODELS_PATH);
            const listed = await listDecisionModels({
              url,
              apiKey: settings.apiKey,
              signal: ctx.signal,
              fetchImpl: deps.fetchImpl,
            });
            total = listed.length;
            truncated = listed.length > input.options.limit;
            models.push(...listed.slice(0, input.options.limit));
          }
          if (input.options.json) {
            return {
              exitCode: 0,
              stdout:
                JSON.stringify(
                  total === undefined
                    ? { providerId, models }
                    : { providerId, models, total, truncated },
                  null,
                  2,
                ) + "\n",
            };
          }
          const lines = [`Decision models for ${providerId}:`];
          for (const model of models) {
            const description = model.description === null ? "" : `  ${model.description}`;
            const modalities =
              model.inputModalities === null ? "" : `  [${model.inputModalities.join(", ")}]`;
            lines.push(`  ${model.id}${description}${modalities}`);
          }
          if (truncated && total !== undefined) {
            lines.push(
              `  … ${total - models.length} more; raise --limit (default ${MODELS_LIST_LIMIT}).`,
            );
          }
          return { exitCode: 0, stdout: lines.join("\n") + "\n" };
        },
      }),

      question: cliCommand({
        summary: "Ask the designated decision model; echoes the structured answer JSON to stdout",
        description:
          "The payload is the full SystemOne decision-model request and stays authoritative; " +
          "the designated model fills in `model` when the payload omits it. " +
          "The response JSON is echoed whole on stdout for capture.",
        positionals: [
          {
            name: "payload",
            description:
              'Full decision-model request as JSON: {"model"?,"state"?,"images"?,"questions":{…}}',
            required: false,
          },
        ],
        options: {
          file: {
            type: "string",
            short: "f",
            placeholder: "path",
            description:
              "Load the request payload from this JSON file on the invoking thread's host",
          },
          timeout: {
            type: "duration",
            defaultUnit: "s",
            default: DEFAULT_QUESTION_TIMEOUT_MS,
            min: 1_000,
            max: 600_000,
            description: "How long to wait for the decision response",
          },
          json: {
            type: "boolean",
            description: "Echo the response as one line of JSON (default: pretty-printed)",
          },
        },
        async run(input, ctx) {
          const payloadArg = input.positionals.payload;
          const fileArg = input.options.file;
          if (payloadArg !== undefined && fileArg !== undefined) {
            throw new PluginCliError(
              "Give the request payload either as the JSON argument or with --file, not both.",
              { code: "invalid_value" },
            );
          }
          let raw: string;
          if (fileArg !== undefined) {
            raw = await deps.readPayloadFile(ctx, fileArg);
          } else if (payloadArg !== undefined) {
            if (payloadArg.trim() === "-") {
              throw new PluginCliError(
                "Reading the payload from stdin is not supported; pass the JSON argument, " +
                  "or write it to a file and use --file.",
                { code: "invalid_value" },
              );
            }
            raw = payloadArg;
          } else {
            throw new PluginCliError(
              "No request payload given. Pass the full decision-model request JSON as the " +
                "argument, or load one with --file <path>.",
              { code: "missing_required", hint: "Check the designation first: `bb systemone model show`." },
            );
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch (cause) {
            throw new PluginCliError(
              `The request payload is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
              {
                code: "invalid_payload",
                hint:
                  "The payload is one JSON object, the full decision-model request " +
                  '(e.g. {"model":"…","state":"…","questions":{…}}); --file reads it from a path.',
              },
            );
          }
          const settings = await deps.readSettings();
          const profile = providerProfile(settings.providerId);
          const status = resolveDesignation(settings, profile?.baseUrl);
          if (!status.enabled) throw gateError(status);
          const designation: DecisionDesignation = status.designation;
          let request: JsonObject;
          try {
            request = prepareRequest(parsed, designation.modelId);
          } catch (cause) {
            throw toCliError(cause);
          }
          let url: string;
          try {
            url = endpointUrl(designation.baseUrl, SYSTEMONE_REQUEST_PATH);
          } catch (cause) {
            throw toCliError(cause);
          }
          const result = await postDecisionRequest({
            url,
            request,
            apiKey: designation.apiKey,
            timeoutMs: input.options.timeout,
            signal: ctx.signal,
            fetchImpl: deps.fetchImpl,
          });
          const body = input.options.json
            ? JSON.stringify(result.json)
            : JSON.stringify(result.json, null, 2);
          return { exitCode: 0, stdout: body + "\n" };
        },
      }),

      // ---- DMQL: the Decision Model Query Library ------------------------

      "dmql list": cliCommand({
        summary: "List the DMQL template-question entries (the Decision Model Query Library)",
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
          kind: {
            type: "enum",
            values: ["noul", "choice", "score"],
            description: "Only entries of this question kind",
          },
        },
        async run(input) {
          const dmql = requireDmql(deps);
          const entries = (await dmql.dmqlList()).filter(
            (entry) => input.options.kind === undefined || entry.kind === input.options.kind,
          );
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify({ entries }) + "\n" };
          }
          if (entries.length === 0) {
            return {
              exitCode: 0,
              stdout:
                "The Decision Model Query Library is empty.\nCreate an entry with `bb systemone dmql set <name> -f <entry.json>`, " +
                "or in BB's Question Library UI.\n",
            };
          }
          const pad = (value: string, width: number) => value.padEnd(width, " ");
          const nameWidth = Math.max(...entries.map((entry) => entry.uniqueName.length), "Name".length);
          const lines = [
            pad("Name", nameWidth) + "  Kind    Gaps  Sources  Instruction",
            ...entries.map((entry) =>
              pad(entry.uniqueName, nameWidth) +
              `  ${pad(entry.kind, 7)} ${String(entry.gapNames.length).padStart(4)}  ${String(entry.stateSourceCount).padStart(7)}  ${entry.instruction}`,
            ),
            "",
            "Run one: bb systemone dmql run <name> [--fill gap=value …]   Preview the request: dmql preview",
          ];
          return { exitCode: 0, stdout: lines.join("\n") + "\n" };
        },
      }),

      "dmql show": cliCommand({
        summary: "Print one DMQL entry's full JSON blob — the round-trip form for `dmql set`",
        positionals: [
          { name: "uniqueName", description: "The entry's unique name (see `dmql list`)", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit as one line of JSON (default: pretty-printed)" },
        },
        async run(input) {
          const dmql = requireDmql(deps);
          const entry = await dmql.dmqlGet(input.positionals.uniqueName);
          if (entry === null) throw unknownEntryError(input.positionals.uniqueName);
          const body = input.options.json
            ? JSON.stringify(entry)
            : JSON.stringify(entry, null, 2);
          return { exitCode: 0, stdout: body + "\n" };
        },
      }),

      "dmql set": cliCommand({
        summary: "Create or overwrite one DMQL entry from its JSON blob",
        description:
          "The payload is one JSON object: { kind, question, stateSources, instruction }. " +
          "`question` is the SystemOne question body WITHOUT state and instructions fields; " +
          "any ${name} token inside it is a template gap the run must fill. " +
          "The unique name comes from the positional and must match the payload's, when it has one.",
        positionals: [
          { name: "uniqueName", description: "The entry's unique name (the key for get/set/run)", required: true },
          {
            name: "payload",
            description: "The entry JSON object; omit it and pass --file <path>",
            required: false,
          },
        ],
        options: {
          file: {
            type: "string",
            short: "f",
            placeholder: "path",
            description: "Load the entry blob from this JSON file on the invoking thread's host",
          },
          json: { type: "boolean", description: "Emit the stored entry as one line of JSON" },
        },
        async run(input, ctx) {
          const dmql = requireDmql(deps);
          const payloadArg = input.positionals.payload;
          const fileArg = input.options.file;
          if (payloadArg !== undefined && fileArg !== undefined) {
            throw new PluginCliError(
              "Give the entry blob either as the JSON argument or with --file, not both.",
              { code: "invalid_value" },
            );
          }
          let raw: string;
          if (fileArg !== undefined) {
            raw = await deps.readPayloadFile(ctx, fileArg);
          } else if (payloadArg !== undefined && payloadArg.trim() !== "-") {
            raw = payloadArg;
          } else {
            throw new PluginCliError(
              "No entry blob given. Pass the entry JSON as the argument, or load one with --file <path>.",
              { code: "missing_required", hint: "`dmql show <name>` prints the round-trip form." },
            );
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch (cause) {
            throw new PluginCliError(
              `The entry blob is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
              { code: "invalid_value" },
            );
          }
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new PluginCliError("The entry blob must be one JSON object.", { code: "invalid_value" });
          }
          const payload = parsed as Record<string, unknown>;
          if (
            payload["uniqueName"] !== undefined &&
            payload["uniqueName"] !== input.positionals.uniqueName
          ) {
            throw new PluginCliError(
              `The payload's uniqueName (${JSON.stringify(String(payload["uniqueName"]))}) must match the positional ` +
                `(${JSON.stringify(input.positionals.uniqueName)}).`,
              { code: "invalid_value" },
            );
          }
          const entry = await dmql.dmqlSet({
            uniqueName: input.positionals.uniqueName,
            kind: String(payload["kind"] ?? ""),
            question: payload["question"],
            stateSources: payload["stateSources"],
            instruction: String(payload["instruction"] ?? ""),
          });
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(entry) + "\n" };
          }
          const gaps = findDmqlGaps(entry.question);
          return {
            exitCode: 0,
            stdout:
              `Stored DMQL entry "${entry.uniqueName}" (${entry.kind}).\n` +
              (gaps.length > 0
                ? `Template gaps: ${gaps.map((name) => `\${${name}}`).join(", ")} — fill them at run time.\n`
                : "No template gaps; the question runs as stored.\n"),
          };
        },
      }),

      "dmql delete": cliCommand({
        summary: "Delete one DMQL entry (its kept runs go with it)",
        positionals: [
          { name: "uniqueName", description: "The entry's unique name", required: true },
        ],
        options: {
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run(input) {
          const dmql = requireDmql(deps);
          const deleted = await dmql.dmqlDelete(input.positionals.uniqueName);
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify({ deleted }) + "\n" };
          }
          if (!deleted) throw unknownEntryError(input.positionals.uniqueName);
          return { exitCode: 0, stdout: `Deleted DMQL entry "${input.positionals.uniqueName}".\n` };
        },
      }),

      "dmql preview": cliCommand({
        summary: "Build one entry's SystemOne request and print it WITHOUT executing",
        description:
          "Dry-run legibility: shows the exact request (filled gaps, concatenated state, " +
          "instructions) that `dmql run` would POST. Docs state sources resolve too.",
        positionals: [
          { name: "uniqueName", description: "The entry's unique name", required: true },
        ],
        options: DMQL_RUN_OPTIONS,
        async run(input, ctx) {
          const dmql = requireDmql(deps);
          const { fills, runtimeState, runtimeInstruction } = await dmqlRunInputs(deps, input, ctx);
          const request = await dmql.dmqlPreview(input.positionals.uniqueName, {
            fills,
            runtimeState,
            runtimeInstruction,
          });
          const body = input.options.json
            ? JSON.stringify(request)
            : JSON.stringify(request, null, 2);
          return { exitCode: 0, stdout: body + "\n" };
        },
      }),

      "dmql run": cliCommand({
        summary: "Fill + execute one DMQL entry; echoes the decision response JSON to stdout",
        description:
          "Fills the entry's template gaps, appends runtime state and instruction text, " +
          "then posts through the designated decision model. The response JSON is echoed " +
          "whole on stdout for capture. Nothing is persisted unless you keep the run in the UI.",
        positionals: [
          { name: "uniqueName", description: "The entry's unique name", required: true },
        ],
        options: DMQL_RUN_OPTIONS,
        async run(input, ctx) {
          const dmql = requireDmql(deps);
          const { fills, runtimeState, runtimeInstruction, timeout } =
            await dmqlRunInputs(deps, input, ctx);
          const result = await dmql.dmqlRun(input.positionals.uniqueName, {
            fills,
            runtimeState,
            runtimeInstruction,
            timeoutMs: timeout,
          });
          const body = input.options.json
            ? JSON.stringify(result.response)
            : JSON.stringify(result.response, null, 2);
          return { exitCode: 0, stdout: body + "\n" };
        },
      }),
    },
  });
}

const DMQL_RUN_OPTIONS = {
  fill: {
    type: "string",
    repeatable: true,
    placeholder: "name=value",
    description: "One template gap's value; repeat once per gap (e.g. --fill topic=pricing)",
  },
  "state-text": {
    type: "string",
    placeholder: "text",
    description: "Extra state content appended after the entry's pre-packed sources",
  },
  "state-file": {
    type: "string",
    placeholder: "path",
    description: "Extra state content read from this file on the invoking thread's host",
  },
  instruction: {
    type: "string",
    placeholder: "text",
    description: "Extra instruction text appended after the entry's label",
  },
  timeout: {
    type: "duration",
    defaultUnit: "s",
    default: DEFAULT_QUESTION_TIMEOUT_MS,
    min: 1_000,
    max: 600_000,
    description: "How long to wait for the decision response",
  },
  json: {
    type: "boolean",
    description: "Emit as one line of JSON (default: pretty-printed)",
  },
} as const;

function requireDmql(deps: SystemoneCliDeps): DmqlCliDeps {
  if (deps.dmql === undefined) {
    throw new PluginCliError("The DMQL library is not wired into this CLI context.", {
      code: "dmql_unavailable",
    });
  }
  return deps.dmql;
}

function unknownEntryError(uniqueName: string): PluginCliError {
  return new PluginCliError(`No DMQL entry named "${uniqueName}".`, {
    code: "dmql_unknown",
    hint: "List the entries with `bb systemone dmql list`.",
  });
}

function parseFills(values: readonly string[] | undefined): Record<string, string> | undefined {
  if (values === undefined || values.length === 0) return undefined;
  const fills: Record<string, string> = {};
  for (const value of values) {
    const eq = value.indexOf("=");
    if (eq <= 0) {
      throw new PluginCliError(`--fill expects name=value, got ${JSON.stringify(value)}.`, {
        code: "invalid_value",
        hint: "Repeat --fill once per template gap, e.g. --fill topic=pricing --fill audience=enterprise.",
      });
    }
    const name = value.slice(0, eq).trim();
    if (name === "") {
      throw new PluginCliError(`--fill needs a gap name before "=": ${JSON.stringify(value)}.`, {
        code: "invalid_value",
      });
    }
    fills[name] = value.slice(eq + 1);
  }
  return fills;
}

interface DmqlRunCliInputs {
  fills: Record<string, string> | undefined;
  runtimeState: string | undefined;
  runtimeInstruction: string | undefined;
  timeout?: number;
}

/** Shared input assembly for `dmql run` and `dmql preview`. */
async function dmqlRunInputs(
  deps: SystemoneCliDeps,
  input: {
    options: {
      fill?: string[];
      "state-text"?: string;
      "state-file"?: string;
      instruction?: string;
      timeout?: number;
    };
  },
  ctx: PluginCliContext,
): Promise<DmqlRunCliInputs> {
  if (input.options["state-text"] !== undefined && input.options["state-file"] !== undefined) {
    throw new PluginCliError(
      "Give runtime state either as --state-text or --state-file, not both.",
      { code: "invalid_value" },
    );
  }
  let runtimeState = input.options["state-text"];
  const stateFile = input.options["state-file"];
  if (stateFile !== undefined) {
    const content = await deps.readPayloadFile(ctx, stateFile);
    runtimeState = content;
  }
  return {
    fills: parseFills(input.options.fill),
    runtimeState,
    runtimeInstruction: input.options.instruction,
    timeout: input.options.timeout,
  };
}
