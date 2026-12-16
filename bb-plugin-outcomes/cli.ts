// cli.ts — the `bb outcomes` command.
//
// A thread agent drives the same library the dashboard does: list and show
// Outcomes, run one against a thread (or standalone), and read recent runs.
// Output is bounded JSON or readable text, one behavior with the RPC.

import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import type { RunRecordDto } from "./contract.js";
import type { Outcome } from "./outcomes.js";
import { TRIGGER_LABELS, type TriggerRule } from "./outcomes.js";

export interface OutcomesCliDeps {
  listOutcomes(): Promise<Outcome[]>;
  readOutcome(id: string): Promise<Outcome | null>;
  saveOutcome(input: Outcome): Promise<Outcome>;
  deleteOutcome(id: string): Promise<boolean>;
  attachOutcome(threadId: string, outcomeId: string): Promise<boolean>;
  detachOutcome(threadId: string, outcomeId: string): Promise<boolean>;
  listAttachments(threadId?: string): Promise<Array<{ threadId: string; outcomeIds: string[] }>>;
  dmqlEntries(): Promise<Array<{ uniqueName: string; kind: string; instruction: string; gapNames: string[] }>>;
  execute(
    id: string,
    threadId: string | undefined,
    fills: Record<string, string> | undefined,
  ): Promise<RunRecordDto>;
  listRuns(outcomeId?: string): Promise<RunRecordDto[]>;
  settings(): Promise<{
    autoTriggersEnabled: boolean;
    triggerCooldownMs: number;
    bashTimeoutMs: number;
    bashRetries: number;
    maxAutoRunsPerThread: number;
    autoRunsInFlight: number;
    suspendedAutoRuns: Array<{ threadId: string; outcomeId: string; outcomeName: string; suspendedAt: number }>;
  }>;
}

function describeTriggers(rules: TriggerRule[]): string {
  if (rules.length === 0) return "(manual only)";
  return rules
    .map((rule) => {
      switch (rule.kind) {
        case "hung":
          return `${TRIGGER_LABELS.hung} >${rule.minutes}m`;
        case "repetitiveToolCalls":
          return `${TRIGGER_LABELS.repetitiveToolCalls} (×${rule.threshold}/${rule.window})`;
        case "contextWindow":
          return `${TRIGGER_LABELS.contextWindow} ${rule.percent}%`;
        case "stringMatch":
          return `${TRIGGER_LABELS.stringMatch} ${rule.strings.join(" | ")}`;
        default:
          return TRIGGER_LABELS[rule.kind];
      }
    })
    .filter(Boolean)
    .join("; ");
}

function runLine(record: RunRecordDto): string {
  const status = record.status === "success" ? "✓" : "✗";
  const slot = record.slotLabel !== null ? ` → ${record.slotLabel}` : "";
  const error = record.error !== null ? ` (${record.error})` : "";
  return `${status} ${new Date(record.startedAt).toISOString()} ${record.outcomeName} [${record.cause}]${slot}${error}`;
}

export function buildOutcomesCli(deps: OutcomesCliDeps) {
  return defineCli({
    name: "outcomes",
    summary: "Outcome library and runs (Outcomes)",
    description:
      "Author and run Outcomes: decision-model based micro-orchestration over BB threads. " +
      "The library lives beside the Basic SystemOne DMQL library; a run collects the " +
      "Outcome's pre-actions, asks the designated decision model, and fires the winning " +
      "slot's side effects.",
    commands: {
      list: cliCommand({
        summary: "List the Outcome library",
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const outcomes = await deps.listOutcomes();
          if (input.options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                outcomes.map((outcome) => ({
                  id: outcome.id,
                  name: outcome.name,
                  enabled: outcome.enabled,
                  dmqlEntry: outcome.dmqlEntry,
                  questionKind: outcome.constraints.kind,
                  triggers: outcome.triggers.length,
                })),
                null,
                2,
              ),
            };
          }
          if (outcomes.length === 0) {
            return { exitCode: 0, stdout: "No outcomes yet — author one in the Outcomes dashboard." };
          }
          const lines = outcomes.map((outcome) => {
            const state = outcome.enabled ? "enabled " : "disabled";
            return `${state}  ${outcome.name} (${outcome.id}) — ${outcome.constraints.kind} via ${outcome.dmqlEntry}`;
          });
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      show: cliCommand({
        summary: "Show one Outcome's definition",
        positionals: [
          { name: "id", description: "The Outcome's id", required: true },
        ],
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const outcome = await deps.readOutcome(input.positionals.id);
          if (outcome === null) {
            throw new PluginCliError(`No outcome "${input.positionals.id}".`, { code: "not_found" });
          }
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(outcome, null, 2) };
          }
          const lines = [
            `${outcome.name} (${outcome.id})${outcome.enabled ? "" : " [disabled]"}`,
            outcome.description !== "" ? `  ${outcome.description}` : "",
            `  question: ${outcome.constraints.kind} via DMQL "${outcome.dmqlEntry}"`,
            `  pre-actions (${outcome.preActions.length}):`,
            ...outcome.preActions.map(
              (action) =>
                `    - ${action.label ?? action.kind} → ${action.routing.type === "gap" ? `gap ${action.routing.gapName}` : "STATE"}`,
            ),
            `  triggers: ${describeTriggers(outcome.triggers)}`,
            `  slots: ${outcome.constraints.kind === "noul" ? "success / failure / below-threshold" : outcome.constraints.kind === "choice" ? `${outcome.constraints.choiceSlots.length} choices + below-threshold` : `${outcome.constraints.pointSlots.length} points + below-threshold`}`,
          ].filter(Boolean);
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      run: cliCommand({
        summary: "Execute one Outcome (optionally against a thread)",
        positionals: [
          { name: "id", description: "The Outcome's id", required: true },
        ],
        options: {
          thread: { type: "string", description: "The thread id to run against" },
          fill: {
            type: "string",
            description: "Fill one DMQL gap: --fill name=value (repeatable)",
            repeatable: true,
          },
          json: { type: "boolean", description: "Emit the full run record as JSON" },
        },
        async run(input) {
          const fills: Record<string, string> = {};
          for (const pair of input.options.fill ?? []) {
            const eq = pair.indexOf("=");
            if (eq <= 0) {
              throw new PluginCliError(`--fill expects name=value, got "${pair}".`, { code: "invalid_value" });
            }
            fills[pair.slice(0, eq)] = pair.slice(eq + 1);
          }
          const record = await deps.execute(input.positionals.id, input.options.thread, Object.keys(fills).length > 0 ? fills : undefined);
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(record, null, 2) };
          }
          const lines = [
            `${record.status === "success" ? "Ran" : "FAILED"}: ${record.outcomeName} (${record.id})`,
            ...record.inputs.map((block) => `  input: ${block.label} (${block.chars} chars, → ${block.routedTo})`),
            `  answer: ${record.answerSummary}`,
            `  routing: ${record.routingNote}`,
            ...(record.slotLabel !== null ? [`  slot: ${record.slotLabel}`] : []),
            ...record.sideEffectResults.map(
              (result) => `  effect ${result.ok ? "✓" : "✗"} ${result.label}: ${result.detail}`,
            ),
            ...(record.error !== null ? [`  error: ${record.error}`] : []),
          ];
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      runs: cliCommand({
        summary: "List recent runs",
        positionals: [
          { name: "outcomeId", description: "Filter to one Outcome (optional)", required: false },
        ],
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const runs = await deps.listRuns(input.positionals.outcomeId);
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(runs, null, 2) };
          }
          if (runs.length === 0) return { exitCode: 0, stdout: "No runs recorded yet." };
          return { exitCode: 0, stdout: runs.map(runLine).join("\n") };
        },
      }),

      delete: cliCommand({
        summary: "Delete an Outcome from the library",
        positionals: [{ name: "id", description: "The Outcome's id", required: true }],
        async run(input) {
          const deleted = await deps.deleteOutcome(input.positionals.id);
          if (!deleted) {
            throw new PluginCliError(`No outcome "${input.positionals.id}".`, { code: "not_found" });
          }
          return { exitCode: 0, stdout: `Deleted outcome ${input.positionals.id}.` };
        },
      }),

      attach: cliCommand({
        summary: "Attach an Outcome to a thread: its triggers watch the thread",
        positionals: [{ name: "outcomeId", description: "The Outcome's id", required: true }],
        options: {
          thread: { type: "string", description: "The thread id to attach to", required: true },
        },
        async run(input) {
          await deps.attachOutcome(input.options.thread, input.positionals.outcomeId);
          return { exitCode: 0, stdout: `Attached ${input.positionals.outcomeId} to ${input.options.thread}.` };
        },
      }),

      detach: cliCommand({
        summary: "Detach an Outcome from a thread",
        positionals: [{ name: "outcomeId", description: "The Outcome's id", required: true }],
        options: {
          thread: { type: "string", description: "The thread id to detach from", required: true },
        },
        async run(input) {
          const removed = await deps.detachOutcome(input.options.thread, input.positionals.outcomeId);
          return {
            exitCode: 0,
            stdout: removed
              ? `Detached ${input.positionals.outcomeId} from ${input.options.thread}.`
              : `${input.positionals.outcomeId} was not attached to ${input.options.thread}.`,
          };
        },
      }),

      attached: cliCommand({
        summary: "List Outcome↔thread attachments (the armed triggers)",
        positionals: [{ name: "threadId", description: "Filter to one thread (optional)", required: false }],
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const attachments = await deps.listAttachments(input.positionals.threadId);
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(attachments, null, 2) };
          }
          if (attachments.length === 0) return { exitCode: 0, stdout: "No attachments yet." };
          const names = new Map((await deps.listOutcomes()).map((outcome) => [outcome.id, outcome.name]));
          const lines = attachments.map((row) =>
            `${row.threadId}: ${row.outcomeIds.map((id) => names.get(id) ?? id).join(", ") || "(none)"}`,
          );
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      status: cliCommand({
        summary: "Show the trigger system's state (incl. the auto-run circuit breaker)",
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const settings = await deps.settings();
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(settings, null, 2) };
          }
          const suspended = settings.suspendedAutoRuns.map(
            (row) =>
              `  suspended: "${row.outcomeName}" on ${row.threadId} (since ${new Date(row.suspendedAt).toISOString()})`,
          );
          return {
            exitCode: 0,
            stdout: [
              `auto-triggers: ${settings.autoTriggersEnabled ? "enabled" : "disabled (manual runs only)"}`,
              `cooldown: ${settings.triggerCooldownMs}ms · bash timeout: ${settings.bashTimeoutMs}ms · bash retries: ${settings.bashRetries}`,
              `circuit breaker: cap ${settings.maxAutoRunsPerThread} auto-runs per (thread, Outcome) per 15min · ${settings.autoRunsInFlight} run(s) in flight`,
              ...(suspended.length > 0
                ? ["suspended pairs:", ...suspended]
                : ["suspended pairs: none"]),
            ].join("\n"),
          };
        },
      }),
    },
  });
}
