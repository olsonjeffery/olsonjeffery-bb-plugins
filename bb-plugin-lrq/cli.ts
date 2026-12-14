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
  /** Block a parked thread: inactive until the user (or the CLI) acts. */
  blockThread(threadId: string, reason: string): Promise<LrqEntry>;
  /** Unblock: the thread returns to the BACK of its LRQ's queue. */
  unblockThread(threadId: string): Promise<LrqEntry | null>;
  queueStatus(threadId: string): Promise<Record<string, unknown>>;
  queueOf(lrqId: string): Promise<Array<LrqEntry & { threadId: string }>>;
  readMetadata(threadId: string): Promise<Record<string, unknown> | null>;
  writeResolution(threadId: string, row: Record<string, unknown>): Promise<void>;
  /** A terminal resolution (done/failed): writes the row AND demotes the
   * thread to the back of its queue, so its vacated top-pool slot promotes
   * the next queued thread immediately. */
  markResolved(threadId: string, resolution: "done" | "failed", message: string): Promise<void>;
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
              const blockedNote =
                entry.blocked === true
                  ? ` — BLOCKED${entry.blockedReason !== undefined && entry.blockedReason !== "" ? `: ${entry.blockedReason}` : ""}`
                  : "";
              lines.push(
                `  ${index + 1}. ${entry.threadId} (queued ${new Date(entry.queuedAt).toISOString()})${blockedNote}`,
              );
            }
          }
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(lrqs, null, 2) };
          }
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      block: cliCommand({
        summary: "Block a parked thread: it stays parked but inactive until user activity unblocks it",
        positionals: [{ name: "threadId", description: "The parked thread", required: true }],
        options: {
          reason: { type: "string", description: "Why the thread is blocked (shown to the user)" },
        },
        async run(input) {
          const entry = await deps.blockThread(input.positionals.threadId, input.options.reason ?? "");
          return {
            exitCode: 0,
            stdout: `Blocked ${input.positionals.threadId} in its LRQ. It stays parked, inactive, until a user message (or bb lrq unblock) returns it to the back of the queue.`,
          };
        },
      }),

      unblock: cliCommand({
        summary: "Unblock a parked thread: it returns to the BACK of its LRQ's queue",
        positionals: [{ name: "threadId", description: "The blocked thread", required: true }],
        async run(input) {
          const entry = await deps.unblockThread(input.positionals.threadId);
          if (entry === null) {
            throw new PluginCliError(
              `${input.positionals.threadId} is not parked, or is not blocked.`,
              { code: "not_found" },
            );
          }
          return {
            exitCode: 0,
            stdout: `Unblocked ${input.positionals.threadId} — re-queued at the back of its LRQ (position ${entry.position}).`,
          };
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
          // A terminal resolution supersedes the blocked state and sinks the
          // thread to the BACK of its queue: its work is over, the pool seat
          // it held is vacated, and the next queued thread promotes now.
          await deps.markResolved(
            input.positionals.threadId,
            resolution,
            input.options.message ?? "",
          );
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
          const blockedNote =
            status["blocked"] === true && status["position"] !== "done" && status["position"] !== "failed"
              ? " — blocked/inactive"
              : "";
          return {
            exitCode: 0,
            stdout: `${input.positionals.threadId}: ${String(status["position"])}${blockedNote}${status["lrqName"] !== null ? ` in "${String(status["lrqName"])}"` : ""}${status["index"] !== null ? ` (index ${String(status["index"])} of top-pool ${String(status["topPoolSize"])})` : ""}`,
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
          if (queue.length === 0) {
            return { exitCode: 0, stdout: "Next candidate: (the queue is empty)." };
          }
          // Nothing is running for the CLI's read: every parked thread counts
          // as idle with no queued rows. Blocked threads hold no top-pool slot.
          const next = nextToStart(
            lrq,
            queue.map((entry) => ({
              threadId: entry.threadId,
              running: false,
              queued: 0,
              blocked: entry.blocked === true,
            })),
          );
          const blockedCount = queue.filter((entry) => entry.blocked === true).length;
          if (next.threadId === null && blockedCount === queue.length) {
            return {
              exitCode: 0,
              stdout: `Every thread in "${lrq.name}" is blocked/inactive — the queue idles until one is unblocked.`,
            };
          }
          return {
            exitCode: 0,
            stdout:
              next.threadId !== null
                ? `Next candidate: ${next.threadId}.`
                : `No candidate right now (${next.reason}).`,
          };
        },
      }),
    },
  });
}