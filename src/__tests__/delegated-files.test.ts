import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

it("inspects recorded Worker output in Chief follow-up work and opens the original file as owner", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegated-files-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const filename = "reports/stocktake.md";
  const actual = "Count all stock at closing: batch #731.";
  const task = "Prepare the stocktake instructions in a workspace file.";
  let delegationId = "";
  const observations = new Map<string, string>();
  const advertised = new Map<string, string[]>();
  const tool = (name: string, args: object) => ({
    id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
  });
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const first = body.messages[0].content;
    const lastUser = body.messages.findLast((message: { role: string }) => message.role === "user")?.content ?? "";
    const results = body.messages.filter((message: { role: string }) => message.role === "tool");
    const phase = first.includes("You are Alpha.") ? "worker"
      : first.includes("You are Beta.") ? "peer"
      : lastUser.includes("Check the removed output") ? "missing"
      : lastUser.includes("Observed state: succeeded") ? "result" : "assign";
    advertised.set(phase, body.tools.map((item: { function: { name: string } }) => item.function.name));
    let calls: ReturnType<typeof tool>[] = [];
    let content = "Acknowledged.";
    if (phase === "assign") {
      if (!results.length) calls = [tool("delegate_work", { workerId: "alpha", task })];
      else {
        delegationId = JSON.parse(results[0].content).id;
        content = "Assignment queued.";
      }
    } else if (phase === "worker") {
      if (!results.length) calls = [
        tool("mkdir", { path: "reports" }),
        tool("write_file", { path: filename, content: actual }),
      ];
      else content = "Stocktake instructions saved. A mentioned file: imaginary.md.";
    } else if (phase === "result") {
      if (!results.length) calls = [tool("list_delegated_files", {})];
      else if (results.length === 1) {
        observations.set("listed", results[0].content);
        const found = JSON.parse(results[0].content).outputs?.find((entry: { file?: { path: string } }) => entry.file?.path === filename);
        calls = [
          tool("read_delegated_file", { delegationId: found?.delegationId ?? "", path: found?.file.path ?? "" }),
          tool("read_delegated_file", { delegationId, path: "private.txt" }),
        ];
      } else {
        observations.set("read", results[1].content);
        observations.set("unlinked", results[2].content);
        content = `Reviewed: ${JSON.parse(results[1].content).text ?? "Output unavailable"}`;
      }
    } else if (phase === "missing" || phase === "peer") {
      if (!results.length) calls = [tool("read_delegated_file", { delegationId, path: filename })];
      else observations.set(phase, results[0].content);
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length ? { tool_calls: calls } : { content } }],
    }));
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  async function listen(instance: typeof server) {
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  }
  async function close(instance: typeof server) {
    await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
  }
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const [id, name] of [["chief-of-staff", "Chief of Staff"], ["alpha", "Alpha"], ["beta", "Beta"]]) {
      await createConfiguredAgent({ id, name, instructions: "Ordinary local Business work.", openRouterKey: "fixture" });
      setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    const workerFile = path.join(agentDirectory("alpha"), "workspace", filename);
    writeFileSync(path.join(agentDirectory("alpha"), "workspace", "private.txt"), "Unrelated private material.");
    const origin = await listen(server);
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const post = async (route: string, body: object, status: number) => {
      const response = await fetch(origin + route, { method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      expect(response.status).toBe(status);
      return response.json();
    };
    const chat = randomUUID(), message = randomUUID();
    const chiefBase = "/api/chief/conversations";
    const chiefPath = `${chiefBase}/${chat}`;
    await post(chiefBase, { id: chat }, 200);
    await post(`${chiefPath}/messages`, { id: message, text: "Ask Alpha to write stocktake instructions.", workMode: "files" }, 202);
    await vi.waitFor(async () => {
      const snapshot = await read(chiefPath);
      expect(snapshot.messages[0].delegations[0].state).toBe("succeeded");
      expect(snapshot.messages[1]?.state).toBe("succeeded");
    }, { timeout: 15000 });
    const snapshot = await read(chiefPath);
    const assignment = snapshot.messages[0].delegations[0];
    const reference = { agentId: "alpha", conversationId: assignment.workerConversationId,
      jobId: assignment.workerJobId, path: filename, operation: "write_file" };
    expect(assignment.outputs).toMatchObject({ status: "recorded", files: [reference] });
    expect(snapshot.messages[1].output).toBe(`Reviewed: ${actual}`);
    expect(snapshot.messages[1].activity).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Read delegated Worker output", status: "Completed", detail: expect.stringContaining(filename) }),
    ]));
    expect(advertised.get("result")).toContain("read_delegated_file");
    expect(observations.get("listed")).toContain(filename);
    expect(observations.get("listed")).not.toContain("imaginary.md");
    expect(observations.get("listed")).not.toContain("private.txt");
    expect(observations.get("read")).toContain(actual);
    expect(observations.get("unlinked")).toContain("not authorized");
    expect(observations.get("unlinked")).not.toContain("Unrelated private material");
    expect(readFileSync(workerFile, "utf8")).toBe(actual);
    expect(existsSync(path.join(agentDirectory("chief-of-staff"), "workspace", filename))).toBe(false);
    const chiefContext = await read(`/api/agents/chief-of-staff/context?conversation=${chat}`);
    expect(chiefContext.files).toEqual([]);
    expect(chiefContext.delegatedOutputs).toEqual([expect.objectContaining({ delegationId, files: [expect.objectContaining(reference)] })]);
    expect((await read(`/api/agents/chief-of-staff/context?job=${snapshot.messages[1].jobId}`)).delegatedOutputs).toEqual(chiefContext.delegatedOutputs);
    expect((await read(`/api/agents/beta/context`)).delegatedOutputs).toEqual([]);

    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/chief?chat=${chat}`);
    const outputLink = page.getByRole("link", { name: filename, exact: true });
    await outputLink.waitFor();
    await outputLink.click();
    await expect.poll(() => page.getByLabel("Read-only file preview").textContent(), { timeout: 5_000 }).toBe(actual);
    const download = await page.getByRole("link", { name: "Download file" }).getAttribute("href");
    expect(await (await fetch(new URL(download!, origin))).text()).toBe(actual);
    expect(page.url()).toContain(`bot=alpha`);
    expect(page.url()).toContain(assignment.workerJobId);
    const outputPreview = page.url();
    await page.getByRole("link", { name: "Conversation", exact: true }).click();
    await page.getByRole("link", { name: "View originating Chief conversation" }).click();
    await outputLink.waitFor();
    await page.goto(`${origin}/agents?bot=chief-of-staff&chat=${chat}`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    const inspector = page.getByLabel("Agent context", { exact: true });
    const referenceLink = inspector.getByRole("link", { name: filename, exact: true });
    const transcript = page.locator("#chief-history");
    const transcriptLink = transcript.getByRole("link", { name: filename, exact: true });
    await referenceLink.waitFor();
    await transcriptLink.waitFor();
    const workerDB = new Database(stateFile(agentDirectory("alpha")));
    try {
      workerDB.exec("ALTER TABLE conversation_file_operations RENAME COLUMN status TO broken_status");
      await inspector.getByText("Last confirmed writes · Current references unavailable", { exact: true }).waitFor();
      await referenceLink.waitFor();
      expect(await referenceLink.getAttribute("href")).toContain(assignment.workerJobId);
      await transcript.getByText(/Last confirmed Worker file writes/).waitFor();
      expect(await transcriptLink.getAttribute("href")).toContain(assignment.workerJobId);
      workerDB.prepare("UPDATE chief_messages SET delegationId=NULL WHERE id=?").run(assignment.workerMessageId);
      try {
        await transcriptLink.waitFor({ state: "hidden" });
        await referenceLink.waitFor({ state: "hidden" });
        await transcript.getByText("Worker output references are not authorized.", { exact: true }).waitFor();
      } finally {
        workerDB.prepare("UPDATE chief_messages SET delegationId=? WHERE id=?").run(delegationId, assignment.workerMessageId);
      }
    } finally {
      workerDB.exec("ALTER TABLE conversation_file_operations RENAME COLUMN broken_status TO status");
      workerDB.close();
    }
    await inspector.getByText("Recorded writes · Contents verified when opened", { exact: true }).waitFor();
    const chiefDB = new Database(stateFile(agentDirectory("chief-of-staff")));
    try {
      chiefDB.exec("ALTER TABLE chief_delegations RENAME COLUMN originJobId TO broken_origin");
      await inspector.getByText("Delegated output references unavailable. Showing last confirmed records.", { exact: true }).waitFor();
      await referenceLink.waitFor();
    } finally {
      chiefDB.exec("ALTER TABLE chief_delegations RENAME COLUMN broken_origin TO originJobId");
      chiefDB.close();
    }
    await inspector.getByText("Recorded writes · Contents verified when opened", { exact: true }).waitFor();
    await referenceLink.click();
    await expect.poll(() => page.getByLabel("Read-only file preview").textContent(), { timeout: 5_000 }).toBe(actual);
    writeFileSync(workerFile, "Stocktake notes revised by owner.");
    await page.goto(outputPreview);
    await page.getByText("Recorded output contents could not be verified. Browse All agent work to inspect current workspace files.", { exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Download file" }).isVisible()).toBe(false);
    expect((await fetch(new URL(download!, origin))).status).toBe(403);
    expect(await read(`/api/agents/alpha/workspace?${new URLSearchParams({ path: filename, preview: "1" })}`))
      .toMatchObject({ text: "Stocktake notes revised by owner." });
    writeFileSync(workerFile, actual);

    const peerChat = randomUUID();
    await post("/api/agents/beta/conversations", { id: peerChat }, 200);
    await post(`/api/agents/beta/conversations/${peerChat}/messages`, { id: randomUUID(), text: "Try reading another Worker's output.", workMode: "files" }, 202);
    await vi.waitFor(() => expect(observations.get("peer")).toBeDefined(), { timeout: 7000 });
    expect(advertised.get("peer")).not.toContain("read_delegated_file");
    expect(observations.get("peer")).not.toContain(actual);

    rmSync(workerFile);
    const followupId = randomUUID();
    await post(`${chiefPath}/messages`, { id: followupId, text: "Check the removed output.", workMode: "files" }, 202);
    await vi.waitFor(() => expect(observations.get("missing")).toContain("missing"), { timeout: 7000 });
    expect(observations.get("missing")).not.toContain(actual);
    expect((await read(`/api/agents/chief-of-staff/context?job=chief-chat-${followupId}`)).delegatedOutputs)
      .toEqual(chiefContext.delegatedOutputs);
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(`${origin}/chief?chat=${chat}`);
    await page.getByRole("link", { name: filename, exact: true }).click();
    await page.getByText("File is missing.", { exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Download file" }).isVisible()).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await browser?.close();
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 75000);
