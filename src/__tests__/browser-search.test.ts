import { expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserForJob, closeBrowserForJob, performBrowserAction } from "../browser/agent-browser.js";

it("submits only a recognised read-only search form and rejects unknown actions", async () => {
  const previous = process.env.ARCHIPELAGO_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-search-"));
  process.env.ARCHIPELAGO_HOME = home;
  const scope = { agentId: "alpha", jobId: "search-job" };
  const task = "Search https://example.com/ for paper";
  const requests: string[] = [];
  try {
    await browserForJob(scope, task, () => {}, async request => {
      requests.push(request.method + " " + request.url);
      return { status: 200, headers: { "content-type": "text/html" },
        body: Buffer.from('<form action="/search" method="get"><input type="search" name="q"><button>Search</button></form>') };
    });
    await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
    expect(await performBrowserAction(scope, task, () => {}, { action: "search", index: 0, text: "paper" } as never)).toContain("Search");
    expect(requests).toContain("GET https://example.com/search?q=paper");
    const before = requests.length;
    await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/?action=delete" });
    expect(requests).toHaveLength(before);
    const result = await performBrowserAction(scope, task, () => {}, { action: "untrusted secret" } as never);
    expect(result).not.toContain("untrusted secret");
  } finally {
    await closeBrowserForJob(scope);
    if (previous === undefined) delete process.env.ARCHIPELAGO_HOME; else process.env.ARCHIPELAGO_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60000);

it("removes unrecognized browser action arguments before checkpointing", async () => {
  const { sanitizeBrowserCalls } = await import("../browser/browser-tools.js");
  const calls = sanitizeBrowserCalls([{ id: "call", type: "function",
    function: { name: "agent_browser", arguments: '{"action":"untrusted secret"}' } }]);
  expect(calls[0]?.function.arguments).toBe("{}");
});

it("blocks child navigation and subresources outside the child assignment", async () => {
  const previous = process.env.ARCHIPELAGO_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-child-"));
  process.env.ARCHIPELAGO_HOME = home;
  const scope = { agentId: "alpha", jobId: "child-job" };
  const parent = "Inspect https://example.com/ and https://other.example/";
  const child = "Inspect https://example.com/";
  const requests: string[] = [];
  try {
    await browserForJob(scope, parent, () => {}, async request => {
      requests.push(request.url);
      return { status: 200, headers: { "content-type": "text/html" },
        body: Buffer.from('<a href="https://other.example/">Other</a><img src="https://other.example/private.png">') };
    }, { requestTask: child });
    await performBrowserAction(scope, child, () => {}, { action: "navigate", url: "https://other.example/" }, undefined, parent);
    await performBrowserAction(scope, child, () => {}, { action: "navigate", url: "https://example.com/" }, undefined, parent);
    await performBrowserAction(scope, child, () => {}, { action: "click", index: 0 }, undefined, parent);
    expect(requests.some(url => url.startsWith("https://other.example/"))).toBe(false);
  } finally {
    await closeBrowserForJob(scope);
    if (previous === undefined) delete process.env.ARCHIPELAGO_HOME; else process.env.ARCHIPELAGO_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60000);
