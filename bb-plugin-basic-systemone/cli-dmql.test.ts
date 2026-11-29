// cli-dmql.test.ts — the `dmql` command group driven through the real CLI
// dispatcher (argv in, stdout out) over an in-memory store: registration,
// the set → list → show round trip, fill parsing errors, and the
// unknown-entry error path.

import { describe, expect, it } from "vitest";
import { DmqlStore, memoryKv } from "./dmql.js";
import { buildSystemoneCli } from "./cli.js";
import type { PluginCliContext } from "@get-bb/plugin-sdk";

const CTX = { cwd: "/tmp", signal: new AbortController().signal } as unknown as PluginCliContext;

const ENTRY = {
  kind: "score",
  question: { type: "score", text: "Rate ${subject}.", criteria: ["calm", "furious"] },
  stateSources: [{ type: "text", content: "transcript" }],
  instruction: "classify tone",
};

function makeCli() {
  const store = new DmqlStore(memoryKv());
  const deps = {
    readSettings: async () => ({ providerId: "", modelId: "", baseUrl: "", apiKey: "" }),
    patchSettings: async () => ({ providerId: "", modelId: "", baseUrl: "", apiKey: "" }),
    listCatalogProviders: async () => [],
    listCatalogModels: async () => [],
    readPayloadFile: async (_ctx: PluginCliContext, path: string) => {
      throw new Error(`unexpected payload file read: ${path}`);
    },
    dmql: {
      dmqlList: () => store.list(),
      dmqlGet: (uniqueName: string) => store.get(uniqueName),
      dmqlSet: (input: Parameters<DmqlStore["set"]>[0]) => store.set(input),
      dmqlDelete: (uniqueName: string) => store.delete(uniqueName),
      dmqlRun: async (uniqueName: string, input: { fills?: Record<string, string> }) => {
        throw new Error(
          `dmqlRun(${uniqueName}, ${JSON.stringify(input)}) needs the gate; parts tests cover it.`,
        );
      },
      dmqlPreview: async (uniqueName: string) => {
        throw new Error(`dmqlPreview(${uniqueName}) needs the gate; parts tests cover it.`);
      },
    },
  };
  return { store, spec: buildSystemoneCli(deps) };
}

async function runCli(
  spec: ReturnType<typeof buildSystemoneCli>,
  argv: string[],
): Promise<{ exitCode: number; stdout?: string; stderr?: string }> {
  const result = await spec.run(argv, CTX);
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

describe("dmql CLI commands", () => {
  it("registers every dmql command in the spec", () => {
    const { spec } = makeCli();
    const names = (spec.commands ?? []).map((command) => command.name);
    for (const name of ["dmql-list", "dmql-show", "dmql-set", "dmql-delete", "dmql-preview", "dmql-run"]) {
      expect(names).toContain(name);
    }
  });

  it("round-trips set → list → show", async () => {
    const { store, spec } = makeCli();
    const setResult = await runCli(spec, [
      "dmql", "set", "tone", JSON.stringify(ENTRY),
    ]);
    expect(setResult.exitCode).toBe(0);
    expect(setResult.stdout).toContain('Stored DMQL entry "tone" (score).');
    expect(setResult.stdout).toContain("Template gaps: ${subject}");
    expect((await store.get("tone"))!.createdAt).toBeTruthy();

    const list = await runCli(spec, ["dmql", "list", "--json"]);
    const rows = JSON.parse(list.stdout!).entries;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      uniqueName: "tone",
      kind: "score",
      gapNames: ["subject"],
      stateSourceCount: 1,
    });

    const shown = await runCli(spec, ["dmql", "show", "tone"]);
    expect(JSON.parse(shown.stdout!)).toMatchObject({
      uniqueName: "tone",
      instruction: "classify tone",
    });
  });

  it("fails a payload whose uniqueName disagrees with the positional", async () => {
    const { spec } = makeCli();
    const result = await runCli(spec, [
      "dmql", "set", "tone", JSON.stringify({ ...ENTRY, uniqueName: "other" }),
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("must match the positional");
  });

  it("reports unknown entries on show and delete", async () => {
    const { spec } = makeCli();
    const shown = await runCli(spec, ["dmql", "show", "ghost"]);
    expect(shown.exitCode).toBe(1);
    expect(shown.stderr).toContain('No DMQL entry named "ghost"');
    const deleted = await runCli(spec, ["dmql", "delete", "ghost"]);
    expect(deleted.exitCode).toBe(1);
    expect(deleted.stderr).toContain('No DMQL entry named "ghost"');
  });

  it("lists an empty library with the create hint", async () => {
    const { spec } = makeCli();
    const result = await runCli(spec, ["dmql", "list"]);
    expect(result.stdout).toContain("The Decision Model Query Library is empty.");
  });
});
