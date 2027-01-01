import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateWrite } from "../inference/chatgpt-session.js";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { supervise } from "../supervisor.js";

const spawned = vi.hoisted(() => [] as Array<{ id: string; env: NodeJS.ProcessEnv }>);

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: (_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    spawned.push({ id: args[2], env: options.env });
    queueMicrotask(() => child.emit("close", 0));
    return child;
  },
}));

vi.mock("../inference/chatgpt-session.js", async importOriginal => ({
  ...await importOriginal<typeof import("../inference/chatgpt-session.js")>(),
  chatGptStatus: () => ({ connected: true }),
}));

const disconnected = ["openai-a", "openai-b", "openai-c", "openai-d"];
let home: string;

function enqueue(id: string, dueAt: number) {
  const database = createDatabase(stateFile(agentDirectory(id)));
  try {
    new JobStore(database.raw, false).enqueue("Fixture work.", dueAt);
  } finally {
    database.close();
  }
}

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "mako-supervisor-mixed-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("NODE_OPTIONS", "--no-warnings");
  spawned.length = 0;
  for (const id of disconnected) {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture.", provider: "openai" });
    enqueue(id, 1);
  }
  await createConfiguredAgent({ id: "router", name: "router", instructions: "Fixture.", openRouterKey: "local-fixture" });
  setUnattended(agentDirectory("router"), { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 1_000_000, maxRequestNanos: 1_000_000 });
  enqueue("router", 2);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("gives no slot to disconnected OpenAI agents, even when their work is older", async () => {
  await supervise(true);

  expect(spawned.map(worker => worker.id)).toEqual(["router"]);
  expect(spawned[0].env).not.toHaveProperty("NODE_OPTIONS");
  expect(spawned[0].env).not.toHaveProperty("HOME");
});

it("dispatches OpenAI agents once the connection exists", async () => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "local-fixture", checkedAt: 1 }));

  await supervise(true);

  expect(spawned.map(worker => worker.id)).toEqual([...disconnected, "router"]);
});
