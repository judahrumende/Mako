import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDatabase } from "../state/database.js";
import { beforeEach, expect, it, vi } from "vitest";
import { createOpenRouter, OPENROUTER_MODEL } from "../inference/openrouter.js";
import { readUsage } from "../state/provider-usage.js";

beforeEach(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "openrouter-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  return () => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  };
});

const messages = [{ role: "user" as const, content: "Fixture" }];
const usage = {
  prompt_tokens: 80, completion_tokens: 10, cost: 0.000012345,
  prompt_tokens_details: { cached_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 2 },
};
const answer = {
  id: "fixture", model: OPENROUTER_MODEL, usage,
  choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
};

it("pins the model, passes tool IDs and planner format, and records actual cost before blocking another call", async () => {
  const db = createDatabase(":memory:").raw;
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(answer));
    const inference = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 12_345, lifetimeLimitNanos: 20_000, transport });
    const result = await inference.chat([...messages, { role: "tool", tool_call_id: "call-1", content: "output" }], {
      model: "ignored", purpose: "planner_or_worker", responseFormat: { type: "json_object" },
    });
    expect(result.message.content).toBe("Done");
    const [url, request] = transport.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(request?.headers).toMatchObject({ Authorization: "Bearer fixture" });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: OPENROUTER_MODEL, provider: { allow_fallbacks: false }, response_format: { type: "json_object" },
      messages: [messages[0], { role: "tool", tool_call_id: "call-1" }],
    });
    expect(readUsage(db)).toMatchObject({ calls: 1, costNanos: 12_345, cachedTokens: 5, reasoningTokens: 2 });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "budget" });
    expect(transport).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});

it.each([[401, "auth"], [402, "budget"], [200, "usage"]])("stops after HTTP %i without retrying or finding another key", async (status, kind) => {
  const db = createDatabase(":memory:").raw;
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...answer, usage: undefined }, { status }));
    const inference = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 20_000, lifetimeLimitNanos: 20_000, transport });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind });
    expect(readUsage(db)).toMatchObject({ costNanos: 0, attempts: 1, unresolved: status === 200 ? 1 : 0 });
    if (status === 200) await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "usage" });
    expect(transport).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});

it.each([null, 0.01])("rejects a missing or oversized key cap (%s) before sending a model request", async (limit) => {
  const db = createDatabase(":memory:").raw;
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { limit, limit_remaining: limit } }));
    const inference = createOpenRouter({
      db, apiKey: "fixture", dailyLimitNanos: 20_000, lifetimeLimitNanos: 20_000, transport, verifyCap: true,
    });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "auth" });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/key");
    expect(readUsage(db)).toMatchObject({ attempts: 0, costNanos: 0 });
  } finally {
    db.close();
  }
});

it("records the charge but rejects output without a confirmed model", async () => {
  const db = createDatabase(":memory:").raw;
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...answer, model: undefined }));
    const inference = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 20_000, lifetimeLimitNanos: 20_000, transport });
    await expect(inference.chat(messages)).rejects.toThrow("did not confirm the configured model");
    expect(readUsage(db)).toMatchObject({ costNanos: 12_345, unresolved: 0 });
    expect(db.prepare("SELECT model FROM provider_usage").pluck().get()).toBe("unreported");
  } finally {
    db.close();
  }
});

it("uses the same capped key for the metadata check and the pinned request", async () => {
  const db = createDatabase(":memory:").raw;
  try {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { limit: 0.00002, limit_remaining: 0.00002 } }))
      .mockResolvedValueOnce(Response.json(answer));
    const inference = createOpenRouter({
      db, apiKey: "fixture", dailyLimitNanos: 20_000, lifetimeLimitNanos: 20_000, transport, verifyCap: true,
    });
    await expect(inference.chat(messages)).resolves.toMatchObject({ model: OPENROUTER_MODEL });
    expect(transport.mock.calls.map(([, request]) => request?.headers)).toEqual([
      { Authorization: "Bearer fixture" },
      { Authorization: "Bearer fixture", "Content-Type": "application/json" },
    ]);
  } finally {
    db.close();
  }
});

it("does not treat a pending attempt from another client as a live reservation", async () => {
  const db = createDatabase(":memory:").raw;
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const transport = vi.fn<typeof fetch>(async () => { await wait; return Response.json(answer); });
  const options = { db, apiKey: "fixture", dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 2_000_000,
    transport, requestCeilingNanos: 200_000, boundRequestCost: true, jobId: "same-job" };
  const inference = createOpenRouter(options);
  const pending = inference.chat(messages);
  try {
    await expect(createOpenRouter(options).chat(messages)).rejects.toMatchObject({ kind: "usage" });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(readUsage(db)).toMatchObject({ attempts: 1, unresolved: 1 });
  } finally {
    release();
    await pending;
    db.close();
  }
});
