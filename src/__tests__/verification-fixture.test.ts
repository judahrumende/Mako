import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { createBrowserFixture, sendChatCompletion, toolCall } from "../../scripts/verification-fixture.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("isolates the standalone process and disposes listeners and fleet", async () => {
  vi.stubEnv("ARCHIPELAGO_HOME", "/fixture-parent");
  vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", "/fixture-parent-secrets");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "https://fixture.invalid");
  const originalFetch = globalThis.fetch;
  const guardedFetch = vi.fn<typeof fetch>((input, init) => {
    if (new URL(String(input)).hostname !== "127.0.0.1") {
      throw new Error("Unexpected non-local request");
    }
    return originalFetch(input, init);
  });
  vi.stubGlobal("fetch", guardedFetch);

  const fixture = await createBrowserFixture({ prefix: "archipelago-test-fixture-", allowPaid: "0", openRouterKeyProbe: true });
  const usage = { prompt_tokens: 12, completion_tokens: 3, cost: 0.0000014 };
  const server = createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/answer" }).end();
      return;
    }
    const message = request.url === "/tool"
      ? { tool_calls: [toolCall("example", { path: "note.txt" }, "tool-1")] }
      : { content: "Fixture answer" };
    sendChatCompletion(response, { id: "test-1", model: "fixture-model", usage, message });
  });

  try {
    expect(process.env.ARCHIPELAGO_HOME).toBe(fixture.fleet);
    expect((await stat(fixture.fleet)).isDirectory()).toBe(true);
    expect(process.env.ARCHIPELAGO_SECRETS_DIR).toBeUndefined();
    expect(process.env.ARCHIPELAGO_FIXTURE_URL).toBeUndefined();
    expect(process.env.ARCHIPELAGO_ALLOW_PAID).toBe("0");
    expect(() => fetch("https://fixture.invalid")).toThrow();
    expect(await (await fetch("https://openrouter.ai/api/v1/key")).json()).toEqual({
      data: { limit: 0.5, is_management_key: false },
    });
    expect(guardedFetch).not.toHaveBeenCalled();

    await fixture.startProvider(server);
    const origin = process.env.ARCHIPELAGO_FIXTURE_URL;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${origin}/answer`)).json()).toEqual({
      id: "test-1", model: "fixture-model", usage,
      choices: [{ finish_reason: "stop", message: { content: "Fixture answer" } }],
    });
    expect(await (await fetch(`${origin}/tool`)).json()).toEqual({
      id: "test-1", model: "fixture-model", usage,
      choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{
        id: "tool-1", type: "function", function: { name: "example", arguments: '{"path":"note.txt"}' },
      }] } }],
    });
    await expect(fetch(`${origin}/redirect`)).rejects.toThrow();
  } finally {
    await fixture.dispose();
  }

  expect(server.listening).toBe(false);
  expect(() => fetch("https://fixture.invalid")).toThrow();
  await expect(stat(fixture.fleet)).rejects.toMatchObject({ code: "ENOENT" });
  expect(process.env.ARCHIPELAGO_HOME).toBe(fixture.fleet);
  expect(process.env.ARCHIPELAGO_SECRETS_DIR).toBeUndefined();
  expect(process.env.ARCHIPELAGO_FIXTURE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(process.env.ARCHIPELAGO_ALLOW_PAID).toBe("0");
});

it("does not inherit a provider or paid permission when a scenario fails before starting a browser", async () => {
  vi.stubEnv("ARCHIPELAGO_HOME", "/fixture-parent");
  vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", "/fixture-parent-secrets");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "https://fixture.invalid");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  const unreachableFetch = vi.fn(() => { throw new Error("Unexpected network request"); });
  vi.stubGlobal("fetch", unreachableFetch);
  const fixture = await createBrowserFixture({ prefix: "archipelago-test-unpaid-", allowPaid: undefined });
  const dashboard = createServer();
  const scenario = async () => {
    try {
      expect(process.env.ARCHIPELAGO_ALLOW_PAID).toBeUndefined();
      expect(process.env.ARCHIPELAGO_FIXTURE_URL).toBeUndefined();
      expect(() => fetch("https://openrouter.ai/api/v1/key")).toThrow();
      expect(unreachableFetch).not.toHaveBeenCalled();
      await fixture.listen(dashboard);
      throw new Error("Scenario failed");
    } finally {
      await fixture.dispose();
    }
  };
  await expect(scenario()).rejects.toThrow("Scenario failed");
  expect(dashboard.listening).toBe(false);
  await expect(stat(fixture.fleet)).rejects.toMatchObject({ code: "ENOENT" });
  expect(process.env.ARCHIPELAGO_HOME).toBe(fixture.fleet);
  expect(process.env.ARCHIPELAGO_ALLOW_PAID).toBeUndefined();
  expect(process.env.ARCHIPELAGO_FIXTURE_URL).toBeUndefined();
});
