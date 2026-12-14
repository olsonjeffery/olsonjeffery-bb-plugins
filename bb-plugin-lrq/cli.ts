// cli.ts — the `bb lrq` command.
//
// The Outcome plugin's side effects drive the queue through these commands
// (its `pluginRpc` and `bash` side effects call `bb lrq` on the server), and
// a thread agent or the user runs the same commands by hand: push a thread
// onto an LRQ, move it into the top pool, shift it out, mark it done or
// failed, and read the queue. Output is bounded JSON or readable text.

import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import type { Lrq, LrqEntry, QueueStatusInput } from "./lrq.js";
import { queuePositionOf, nextToStart } from "./lrq.js";

export interface LrqCliDeps {
  listLrqs(): Promise<Lrq[]>;
  readLrq(id: string): Promise<Lrq | null>;
  saveLrq(input: unknown): Promise<Lrq>;
  deleteLrq(id: string): Promise<boolean>;
  pushOnto(lrqId: string, threadId: string, top?: boolean): Promise<LrqEntry>;
  shiftOut(threadId: string): Promise<boolean>;
  moveIntoTopPool(threadId: string): Promise<{ moved: boolean; index: number | null }>;
  queueStatus(threadId: string): Promise<Record<string, unknown>>;
  queueOf(lrqId: string): Promise<Array<LrqEntry & { threadId: string }>>;
  /** Top-pool threads whose own attached Outcomes disable the LRQ's Outcome. */
  outcomeOverrides(lrqId: string): Promise<Array<{ threadId: string; outcomeIds: string[]; sharedTriggerKinds: string[] }>>;
  readMetadata(threadId: string): Promise<Record<string, unknown> | null>;
  writeResolution(threadId: string, row: Record<string, unknown>): Promise<void>;
  raiseFailedEvent(threadId: string, message: string): Promise<void>;
}

export function buildLrqCli(deps: LrqCliDeps) {
  return defineCli({
    name: "lrq",
    summary: "Linear Resource Queue: throttle threads through a FIFO queue (LRQ)",
    description:
      "Manage the Linear Resource Queue: park threads onto an LRQ, move them into " +
      "its top pool, shift them out, resolve them (done/failed), and inspect the queue. " +
      "Outcomes side effects use `mark` to resolve a thread the decision model judged.",
    commands: {
      list: cliCommand({
        summary: "List the LRQs and their queues",
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const lrqs = await deps.listLrqs();
          if (lrqs.length === 0) {
            return { exitCode: 0, stdout: "No LRQs yet — configure one in the LRQ plugin settings." };
          }
          const lines: string[] = [];
          for (const lrq of lrqs) {
            const queue = await deps.queueOf(lrq.id);
            lines.push(
              `${lrq.name} (${lrq.id}) — top pool ${lrq.topPoolSize}, ${queue.length} parked, resource ${lrq.resource.providerId}/${lrq.resource.model}`,
            );
            for (let index = 0; index < queue.length; index++) {
              const entry = queue[index] as LrqEntry & { threadId: string };
              lines.push(`  ${index + 1}. ${entry.threadId} (queued ${new Date(entry.queuedAt).toISOString()})`);
            }
          }
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(lrqs, null, 2) };
          }
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      push: cliCommand({
        summary: "Push a thread onto an LRQ (park it; halts its activity)",
        positionals: [{ name: "threadId", description: "The thread to park", required: true }],
        options: {
          lrq: { type: "string", description: "The LRQ's id", required: true },
          top: { type: "boolean", description: "Park at the head of the queue instead of the tail" },
          json: { type: "boolean", description: "Emit the queue entry as JSON" },
        },
        async run(input) {
          const entry = await deps.pushOnto(input.options.lrq ?? "", input.positionals.threadId, input.options.top === true);
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(entry, null, 2) };
          return { exitCode: 0, stdout: `Parked ${input.positionals.threadId} onto ${entry.lrqId} at position ${entry.position}.` };
        },
      }),

      move: cliCommand({
        summary: "Move a parked thread into the top pool (head of its LRQ's queue)",
        positionals: [{ name: "threadId", description: "The parked thread", required: true }],
        async run(input) {
          const result = await deps.moveIntoTopPool(input.positionals.threadId);
          if (!result.moved) {
            throw new PluginCliError(`${input.positionals.threadId} is not parked in any LRQ.`, {
              code: "not_found",
            });
          }
          return {
            exitCode: 0,
            stdout: `Moved ${input.positionals.threadId} into the top pool${result.index !== null ? ` (queue index ${result.index})` : ""}.`,
          };
        },
      }),

      shift: cliCommand({
        summary: "Shift a thread out of its LRQ (unpark; halts it)",
        positionals: [{ name: "threadId", description: "The parked thread", required: true }],
        async run(input) {
          const removed = await deps.shiftOut(input.positionals.threadId);
          return {
            exitCode: 0,
            stdout: removed
              ? `Shifted ${input.positionals.threadId} out of its LRQ.`
              : `${input.positionals.threadId} was not parked in any LRQ.`,
          };
        },
      }),

      mark: cliCommand({
        summary: "Resolve a parked thread: keep it, mark it done, or fail it",
        positionals: [{ name: "threadId", description: "The parked thread", required: true }],
        options: {
          resolution: {
            type: "enum",
            values: ["keep", "done", "failed"],
            description: "keep = stay in the queue; done = leave marked complete; failed = leave marked failed (raises attention)",
            required: true,
          },
          message: { type: "string", description: "A note recorded with the resolution" },
        },
        async run(input) {
          const resolution = input.options.resolution as "keep" | "done" | "failed";
          if (resolution === "keep") {
            // Clearing a resolution re-arms the thread: it stays parked but
            // dispatches again (the admission hook only holds done/failed).
            const status = await deps.queueStatus(input.positionals.threadId);
            if (status["lrqId"] === null || status["lrqId"] === undefined) {
              throw new PluginCliError(`${input.positionals.threadId} is not parked in any LRQ.`, {
                code: "not_found",
              });
            }
            const metadata = await deps.readMetadata(input.positionals.threadId);
            const row = { ...((metadata?.["lrq"] as Record<string, unknown> | undefined) ?? {}) };
            delete row["resolution"];
            delete row["resolutionMessage"];
            delete row["resolvedAt"];
            await deps.writeResolution(input.positionals.threadId, row);
            return { exitCode: 0, stdout: `${input.positionals.threadId} stays in the queue (resolution cleared).` };
          }
          const metadata = await deps.readMetadata(input.positionals.threadId);
          const row = {
            ...((metadata?.["lrq"] as Record<string, unknown> | undefined) ?? {}),
            resolution,
            ...(input.options.message !== undefined ? { resolutionMessage: input.options.message } : {}),
            resolvedAt: Date.now(),
          };
          await deps.writeResolution(input.positionals.threadId, row);
          if (resolution === "failed") {
            await deps.raiseFailedEvent(input.positionals.threadId, input.options.message ?? "");
          }
          return {
            exitCode: 0,
            stdout: `Marked ${input.positionals.threadId} ${resolution}.`,
          };
        },
      }),

      status: cliCommand({
        summary: "One thread's live queue status",
        positionals: [{ name: "threadId", description: "The thread", required: true }],
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const status = await deps.queueStatus(input.positionals.threadId);
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(status, null, 2) };
          if (status["position"] === "none") {
            return { exitCode: 0, stdout: `${input.positionals.threadId} is not in any LRQ.` };
          }
          return {
            exitCode: 0,
            stdout: `${input.positionals.threadId}: ${String(status["position"])}${status["lrqName"] !== null ? ` in "${String(status["lrqName"])}"` : ""}${status["index"] !== null ? ` (index ${String(status["index"])} of top-pool ${String(status["topPoolSize"])})` : ""}`,
          };
        },
      }),

      next: cliCommand({
        summary: "The next thread an LRQ would start (read-only)",
        positionals: [{ name: "lrqId", description: "The LRQ's id", required: true }],
        async run(input) {
          const lrq = await deps.readLrq(input.positionals.lrqId);
          if (lrq === null) {
            throw new PluginCliError(`No LRQ "${input.positionals.lrqId}".`, { code: "not_found" });
          }
          const queue = await deps.queueOf(lrq.id);
          // Nothing is running for the CLI's read: every parked thread counts
          // as idle with no queued rows.
          const next = nextToStart(
            lrq,
            queue.map((entry) => ({ threadId: entry.threadId, running: false, queued: 0 })),
          );
          void next;
          return { exitCode: 0, stdout: `Next candidate: ${queue[0]?.threadId ?? "(the queue is empty)"}.` };
        },
      }),

      overrides: cliCommand({
        summary: "Threads whose own attached Outcomes disable an LRQ's Outcome",
        positionals: [{ name: "lrqId", description: "The LRQ's id", required: true }],
        options: { json: { type: "boolean", description: "Emit machine-readable JSON" } },
        async run(input) {
          const lrq = await deps.readLrq(input.positionals.lrqId);
          if (lrq === null) {
            throw new PluginCliError(`No LRQ "${input.positionals.lrqId}".`, { code: "not_found" });
          }
          const notes = await deps.outcomeOverrides(lrq.id);
          if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(notes, null, 2) };
          if (notes.length === 0) {
            return {
              exitCode: 0,
              stdout: lrq.outcomeId === null
                ? `"${lrq.name}" carries no Outcome.`
                : `No thread in "${lrq.name}" carries attached Outcomes that disable its Outcome.`,
            };
          }
          const lines = notes.map(
            (note) =>
              `  ${note.threadId}: LRQ outcome disabled by its attached outcomes (${note.outcomeIds.join(", ")}) sharing trigger(s) ${note.sharedTriggerKinds.join(", ")}`,
          );
          return {
            exitCode: 0,
            stdout: [`"${lrq.name}" — ${notes.length} thread(s) judged by their own outcomes:`, ...lines].join("\n"),
          };
        },
      }),
    },
  });
}