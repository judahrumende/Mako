import { createServer, request as localRequest } from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";
import type { ChatMessage, InferenceToolDefinition } from "../types.js";
import { parallelHost } from "./fixtures/parallel-host.js";

parallelHost();

const model = "z-ai/glm-5.3-flash-20260826";
const owner = "Ask Alpha to research the Orchid depot opening hours and email facilities@example.net confirming Tuesday collection.";
const assignment = "Research the Orchid depot opening hours and email facilities@example.net confirming Tuesday collection.";
const independent = "Record the Cedar equipment maintenance schedule.";
const intervention = "For Orchid depot collection, add a reminder to bring the access badge.";
const later = "Summarize the Orchid depot collection.";
const peerNote = "CEDAR-PRIVATE-731: Inspect the equipment on Friday.";
const source = "https://orchid.example.com/hours";
const hours = "Orchid depot opens Tuesday 9 am to 4 pm.";
const filename = "logistics/orchid/collection.md";
const note = `${hours}\nCollection at 10 am.`;
const updatedNote = `${note}\nBring the access badge.`;
const mail = { to: "facilities@example.net", subject: "Tuesday collection", body: "Confirming Orchid depot collection at 10 am Tuesday." };
const mailbox = "shared@example.net";
const secret = "fixture-gmail-credentials";
const childTasks = [
  { title: "Opening hours check", task: "Check the Tuesday collection time against the provided opening hours.", fileAccess: "write",
    file: "logistics/orchid/hours.md", result: "10 am falls within the published Tuesday opening hours." },
  { title: "Collection checklist", task: "Produce a concise office collection checklist from the provided hours.", fileAccess: "write",
    file: "logistics/orchid/checklist.md", result: "Checklist: arrive at 10 am and check in at reception." },
];
const call = (name: string, args: object) => ({
  id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
type ProviderRequest = { model: string; messages: ChatMessage[]; tools: InferenceToolDefinition[] };

it("completes a delegated office collection with live sources, overlapping helpers, scoped mail, files and remembered owner follow-up", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegated-business-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const realFetch = globalThis.fetch;
  const externalErrors: unknown[] = [];
  const childStarts = new Set<string>();
  const releaseChildren = new Map<string, () => void>();
  const heldChildren = new Map(childTasks.map(child => [child.task, new Promise<void>(resolve => releaseChildren.set(child.task, resolve))]));
  const pageRequests: string[] = [];
  const searchRequests: string[] = [];
  const sent: { to: string; from: string; subject: string; body: string }[] = [];
  let sourceId = "";
  let delegationId = "";

  async function provider(payload: ProviderRequest) {
    const [system, user] = payload.messages;
    const current = user.content;
    const results = payload.messages.filter(message => message.role === "tool");
    const tools = payload.tools.map(tool => tool.function.name);
    let calls: ReturnType<typeof call>[] = [];
    let content = "";
    const child = childTasks.find(item => item.task === current);
    if (child) {
      expect(system.content).toContain("temporary helper for Alpha");
      expect(payload.model).toBe("z-ai/glm-5.3-flash");
      expect(tools.sort()).toEqual(["list_files", "mkdir", "read_file", "write_file"]);
      expect(payload.messages[2].content).toContain(hours);
      if (!results.length) {
        childStarts.add(child.task);
        await heldChildren.get(child.task);
        calls = [call("write_file", { path: child.file, content: child.result })];
      } else content = child.result;
    } else if (system.content.includes("You are Chief of Staff.")) {
      if (current.includes("Observed state: succeeded") && current.includes("Recorded outcome:")) {
        if (current.includes("Direct owner instruction:")) {
          expect(current).toContain(intervention);
          expect(current).toContain("Access badge reminder added.");
          content = "Reviewed the owner's access badge correction.";
        } else if (!results.length) {
          expect(current).toContain("Gmail confirmed Tuesday collection.");
          calls = [call("list_delegated_files", {})];
        } else if (results.length === 1) {
          const listed = JSON.parse(results[0].content).outputs;
          const output = listed.find((entry: { file: { path: string } }) => entry.file.path === filename);
          expect(output.delegationId).toBe(delegationId);
          calls = [call("read_delegated_file", { delegationId: output.delegationId, path: output.file.path })];
        } else {
          expect(JSON.parse(results[1].content).text).toBe(note);
          content = `Chief verified the collection note: ${JSON.parse(results[1].content).text}`;
        }
      } else if (!results.length) {
        expect(current.endsWith(owner), current).toBe(true);
        calls = [call("delegate_work", { workerId: "alpha", task: assignment })];
      } else {
        delegationId = JSON.parse(results[0].content).id;
        content = "Alpha is assigned to confirm the collection.";
      }
    } else if (system.content.includes("You are Beta.")) {
      expect(current.endsWith(independent)).toBe(true);
      expect(current).not.toContain(hours);
      if (!results.length) calls = [call("write_file", { path: "maintenance.txt", content: peerNote })];
      else content = peerNote;
    } else if (system.content.includes("You are Alpha.")) {
      expect(current).not.toContain(peerNote);
      if (current.endsWith(assignment)) {
        const outcome = (name: string) => {
          const toolId = payload.messages.flatMap(message => message.tool_calls ?? []).find(tool => tool.function.name === name)?.id;
          return results.find(message => message.tool_call_id === toolId)?.content;
        };
        if (!results.length) calls = [call("web_search", { query: "Orchid depot opening hours" })];
        else if (!outcome("web_read")) {
          sourceId = JSON.parse(results[0].content).discovered[0].sourceId;
          calls = [call("web_read", { sourceId })];
        } else if (!outcome("spawn_subagent")) {
          expect(outcome("web_read")).toContain(hours);
          calls = [
            call("cite_source", { sourceId, readId: JSON.parse(outcome("web_read") ?? "{}").readId, reference: hours }),
            call("mkdir", { path: "logistics" }),
            call("mkdir", { path: "logistics/orchid" }),
            ...childTasks.map(({ title, task, fileAccess }) => call("spawn_subagent", { title, task, fileAccess, context: hours })),
          ];
        } else if (!outcome("gmail_prepare_draft")) {
          for (const child of childTasks) expect(results.some(result => result.content.includes(child.result))).toBe(true);
          calls = [call("write_file", { path: filename, content: note }), call("gmail_prepare_draft", mail)];
        } else if (!outcome("gmail_send")) {
          expect(JSON.parse(outcome("gmail_prepare_draft") ?? "{}").status).toBe("draft");
          calls = [call("gmail_send", { draftId: JSON.parse(outcome("gmail_prepare_draft") ?? "{}").draftId })];
        } else {
          expect(JSON.parse(outcome("gmail_send") ?? "{}")).toMatchObject({ status: "sent", providerId: "orchid-sent-1" });
          content = `Gmail confirmed Tuesday collection. ${hours} [[source:${sourceId}]]`;
        }
      } else if (current.endsWith(intervention)) {
        expect(current).toContain("Gmail confirmed Tuesday collection.");
        if (!results.length) calls = [call("write_file", { path: filename, content: updatedNote })];
        else content = "Access badge reminder added.";
      } else if (current.endsWith(later)) {
        expect(current).toContain("Gmail confirmed Tuesday collection.");
        expect(current).toContain("Access badge reminder added.");
        expect(current).toContain(filename);
        content = "Recalled Tuesday collection and access badge reminder.";
      } else throw new Error(`Unexpected Alpha task: ${current}`);
    } else throw new Error(`Unexpected provider role: ${system.content}`);
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(calls.every(tool => tools.includes(tool.function.name))).toBe(true);
    return Response.json({
      id: randomUUID(), model, usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content } }],
    });
  }

  const fixture = createServer((request, response) => {
    pageRequests.push(request.url ?? "");
    if (request.url !== "/hours" || request.headers.authorization || request.headers.cookie) {
      externalErrors.push(new Error("Unexpected public page request"));
      response.writeHead(400).end();
    } else response.writeHead(200, { "Content-Type": "text/html" }).end(`<html><title>Orchid depot</title><p>${hours}</p></html>`);
  });
  const dashboard = createDashboardServer();
  async function listen(server: typeof dashboard) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  }
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const fixtureOrigin = await listen(fixture);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureOrigin);
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      try {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.href === `${fixtureOrigin}/api/v1/chat/completions`) return await provider(JSON.parse(String(init?.body)));
        if (url.hostname === "127.0.0.1") return realFetch(input, { ...init, redirect: "error" });
        if (url.hostname === "api.search.brave.com") {
          const query = url.searchParams.get("q") ?? "";
          if (query === "Public search connection check") return Response.json({ type: "search" });
          searchRequests.push(query);
          return Response.json({ web: { results: [{ title: "Orchid depot", url: source, description: "Opening hours available." }] } });
        }
        if (url.href === "https://oauth2.googleapis.com/token") return Response.json({
          access_token: secret, refresh_token: secret, expires_in: 3600, token_type: "Bearer",
          scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
        });
        expect(url.origin).toBe("https://gmail.googleapis.com");
        expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${secret}`);
        if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: mailbox });
        if (url.pathname.endsWith("/messages/send")) {
          const raw = Buffer.from(JSON.parse(String(init?.body)).raw, "base64url").toString("utf8");
          const field = (name: string) => new RegExp(`^${name}: (.+)\\r$`, "m").exec(raw)?.[1] ?? "";
          expect(raw).not.toMatch(/\r\n(?:Cc|Bcc):/i);
          sent.push({ to: field("To"), from: field("From"), subject: field("Subject"),
            body: Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8") });
          return Response.json({ id: "orchid-sent-1", threadId: "orchid-thread-1" });
        }
        throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`);
      } catch (error) {
        externalErrors.push(error);
        throw error;
      }
    });
    vi.spyOn(dns, "lookup").mockImplementation(async hostname => {
      expect(hostname).toBe("orchid.example.com");
      return [{ address: "93.184.216.34", family: 4 }];
    });
    vi.spyOn(https, "request").mockImplementation((destination, options, callback) => {
      expect(String(destination)).toBe(source);
      expect(options.method).toBe("GET");
      options.lookup("orchid.example.com", {}, (error, address) => {
        expect(error).toBeNull();
        expect(address).toBe("93.184.216.34");
      });
      return localRequest(`${fixtureOrigin}/hours`, { method: "GET", headers: options.headers }, callback);
    });
    for (const [id, name, instructions] of [
      ["chief-of-staff", "Chief of Staff", "Coordinate office operations."],
      ["alpha", "Alpha", "Manage office collection logistics."],
      ["beta", "Beta", "Manage equipment maintenance."],
    ]) {
      const directory = await createConfiguredAgent({ id, name, instructions, openRouterKey: "fixture" });
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
      const config = path.join(directory, "agent.json");
      // Authorize the documented bounded turn range for the longer integrated task.
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), maxTurns: 12 }));
    }
    const initialFinance = withFinance(finance => finance.budget());
    const origin = await listen(dashboard);
    const read = async (route: string) => {
      const response = await realFetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const initialFleet = await read("/api/agents");
    const post = async (route: string, body: object) => {
      const response = await realFetch(origin + route, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    await post("/api/connectors", { action: "connect-brave", key: "fixture-brave-key", approved: true });
    await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 5 });
    const auth = new URL((await post("/api/connectors", {
      action: "connect-gmail", destination: "sales", clientId: "fixture", clientSecret: secret,
    })).url);
    const callback = new URL(auth.searchParams.get("redirect_uri") ?? "");
    callback.search = new URLSearchParams({ state: auth.searchParams.get("state") ?? "", code: "fixture" }).toString();
    expect((await realFetch(callback, { redirect: "manual" })).headers.get("location")).toContain("gmail=connected");

    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    // Keep local traffic native. WebKit's request interception can race the
    // agent-screen poll when a document navigates. Unavailable proxy access
    // blocks external traffic while the loopback fixture bypasses the proxy.
    const proxy = { server: "http://127.0.0.1:1", bypass: "127.0.0.1,localhost" };
    browser = await engine.launch(engine === chromium
      ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" } : { proxy });
    const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, reducedMotion: "reduce", acceptDownloads: true });
    const unexpectedOrigins: string[] = [];
    if (engine === chromium) {
      const externalUrl = new RegExp("^(?!" + origin.replaceAll(".", "\\.") + "/)");
      await context.route(externalUrl, route => route.abort());
    }
    context.on("request", request => {
      const url = new URL(request.url());
      if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== origin) {
        unexpectedOrigins.push(url.href);
      }
    });
    const pageErrors: string[] = [];
    const newTab = async () => {
      const tab = await context.newPage();
      tab.setDefaultTimeout(10_000);
      tab.on("pageerror", error => pageErrors.push(`${tab.url()}: ${error.stack || error.message}`));
      return tab;
    };
    let page = await newTab();
    const peer = await newTab();
    const navigation = { waitUntil: "domcontentloaded" as const, timeout: 20_000 };
    const navigateFresh = async (url: string) => {
      const previous = page;
      page = await newTab();
      await page.goto(url, navigation);
      await previous.close();
    };
    const send = async (tab: typeof page, label: string, text: string) => {
      await tab.getByRole("textbox", { name: label }).fill(text);
      await tab.getByRole("combobox", { name: "Conversation work mode" }).selectOption("files");
      await tab.getByRole("button", { name: "Send message", exact: true }).click();
      await tab.waitForURL("**/*chat=*");
    };
    const expectFilePreview = async (expected: string) => {
      const preview = page.getByLabel("Read-only file preview");
      // Wait in the browser for navigation, scoped provenance and the file read
      // to settle. Host-side polling competes with the dashboard under load.
      await preview.filter({ hasText: expected }).waitFor({ state: "visible", timeout: 15_000 });
      expect(await preview.textContent()).toBe(expected);
    };
    const alphaBase = "/api/agents/alpha/conversations";
    const betaBase = "/api/agents/beta/conversations";
    const chiefId = () => new URL(page.url()).searchParams.get("chat");
    const screenReady = async (tab: typeof page, name: string) => {
      await tab.getByRole("button", { name: `${name}’s screen` })
        .filter({ hasNotText: /Checking browser|Browser unavailable/ }).waitFor();
    };
    await page.goto(`${origin}/chief`, navigation);
    await send(page, "Message your Chief of Staff", owner);
    const chiefChat = chiefId();
    const chiefPath = `/api/chief/conversations/${chiefChat}`;
    const alphaLink = await page.getByRole("link", { name: "View Alpha conversation" }).getAttribute("href");
    expect(alphaLink).toBeTruthy();
    const alphaUrl = new URL(alphaLink!, origin);
    expect(alphaUrl.origin).toBe(origin);
    expect(alphaUrl.pathname + alphaUrl.search).toMatch(/^\/agents\?bot=alpha&chat=/);
    await navigateFresh(alphaUrl.href);
    await screenReady(page, "Alpha");
    const workerChat = new URL(page.url()).searchParams.get("chat");
    const workerPath = `${alphaBase}/${workerChat}`;
    const workerMessage = async () => (await read(workerPath)).messages[0];
    await vi.waitFor(() => expect(childStarts.size).toBe(childTasks.length), { timeout: 10_000 });
    const running = await workerMessage();
    expect(running).toMatchObject({ text: assignment, sender: "Chief of Staff", state: "running",
      delegation: { id: delegationId, originConversationId: chiefChat } });
    expect(running.subagents).toHaveLength(childTasks.length);
    for (const child of childTasks) {
      const card = page.locator(".ws-subagent-card").filter({ hasText: `Subagent · ${child.title}` });
      await card.getByText("Working", { exact: true }).waitFor();
      await card.getByText(/OpenRouter · z-ai\/glm-5.3-flash · Requested/).waitFor();
      await card.locator("summary").click();
      await card.getByText(child.task, { exact: true }).first().waitFor();
    }
    await peer.goto(`${origin}/agents?bot=beta&new=1`, navigation);
    await send(peer, "Message Beta", independent);
    await screenReady(peer, "Beta");
    await peer.getByText(peerNote, { exact: true }).waitFor();
    const betaChat = new URL(peer.url()).searchParams.get("chat");
    expect((await read(`${betaBase}/${betaChat}`)).messages[0].state).toBe("succeeded");
    expect((await workerMessage()).subagents.every((child: { status: string }) => child.status === "running")).toBe(true);
    const peerProviders = (await read("/api/agents/beta")).providers;
    expect(peerProviders).toMatchObject([{ provider: "openrouter", calls: 2, costNanos: 2800 }]);
    for (const child of childTasks) {
      releaseChildren.get(child.task)?.();
      const card = page.locator(".ws-subagent-card").filter({ hasText: `Subagent · ${child.title}` });
      await card.getByText("Completed", { exact: true }).first().waitFor();
      await card.getByText(`OpenRouter · ${model}`, { exact: true }).waitFor();
      await card.getByText(child.result, { exact: true }).first().waitFor();
      await card.getByText(`${child.file} · write_file`, { exact: true }).waitFor();
      if (child === childTasks[0]) {
        const remaining = page.locator(".ws-subagent-card").filter({ hasText: `Subagent · ${childTasks[1].title}` });
        await remaining.getByText("Working", { exact: true }).waitFor();
      }
      expect(readFileSync(path.join(agentDirectory("alpha"), "workspace", child.file), "utf8")).toBe(child.result);
    }
    await page.getByText(/Gmail confirmed Tuesday collection/).first().waitFor();
    const completed = await workerMessage();
    expect(completed.state).toBe("succeeded");
    expect(completed.subagents).toEqual(expect.arrayContaining(childTasks.map(child => expect.objectContaining({
      status: "succeeded", task: child.task, result: child.result, agentId: "alpha", jobId: completed.jobId,
      actualRunner: { provider: "openrouter", model, reported: true }, files: [expect.objectContaining({ path: child.file })],
    }))));
    expect(new Set(completed.subagents.map((child: { id: string }) => child.id)).size).toBe(childTasks.length);
    for (const child of completed.subagents) {
      const attempts = completed.attempts.filter((attempt: { purpose: string }) => attempt.purpose === `subagent:${child.id}`);
      expect(attempts).toHaveLength(2);
      expect(attempts.reduce((sum: number, item: { costNanos: number }) => sum + item.costNanos, 0)).toBe(2800);
    }
    expect(completed.attempts).toHaveLength(10);
    expect((await read("/api/agents/alpha")).providers).toMatchObject([{ provider: "openrouter", calls: 10, costNanos: 14_000 }]);
    expect((await read("/api/agents/beta")).providers).toEqual(peerProviders);
    expect(searchRequests).toEqual(["Orchid depot opening hours"]);
    expect(pageRequests).toEqual(["/hours"]);
    expect(sent).toEqual([{ ...mail, from: mailbox }]);
    const workerContext = `/api/agents/alpha/context?conversation=${workerChat}`;
    const evidence = await read(workerContext);
    expect(evidence.research).toMatchObject([{ agentId: "alpha", jobId: completed.jobId,
      status: "succeeded", query: "Orchid depot opening hours", sources: [{ sourceId, url: source }] }]);
    expect(evidence.sourceEvidence.sources).toMatchObject([{ sourceId, url: source, attempts: [
      { status: "read", excerpt: expect.stringContaining(hours) }, { status: "cited", reference: hours },
    ] }]);
    expect(evidence.mail).toHaveLength(2);
    expect(evidence.mail).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: "gmail_prepare_draft", status: "succeeded", draft: expect.objectContaining(mail) }),
      expect.objectContaining({ operation: "gmail_send", status: "succeeded", references: [expect.stringMatching(/^ordinary-/), "orchid-sent-1"] }),
    ]));
    expect((await read(`/api/agents/beta/context?conversation=${betaChat}`))).toMatchObject({
      mail: [], research: [], files: [expect.objectContaining({ path: "maintenance.txt" })],
    });
    expect(readFileSync(path.join(agentDirectory("alpha"), "workspace", filename), "utf8")).toBe(note);
    expect(existsSync(path.join(agentDirectory("beta"), "workspace", filename))).toBe(false);
    expect(existsSync(path.join(agentDirectory("alpha"), "workspace", "maintenance.txt"))).toBe(false);
    expect(readFileSync(path.join(agentDirectory("beta"), "workspace", "maintenance.txt"), "utf8")).toBe(peerNote);

    await navigateFresh(`${origin}/jobs/alpha/${completed.jobId}`);
    await page.locator(".ws-subagent-card").first().waitFor();
    expect(await page.locator(".ws-subagent-card").count()).toBe(childTasks.length);
    for (const child of childTasks) {
      const card = page.locator(".ws-subagent-card").filter({ hasText: `Subagent · ${child.title}` });
      if (await card.getAttribute("open") === null) await card.locator("summary").click();
      await card.getByText(child.result, { exact: true }).last().waitFor();
    }
    await page.setViewportSize({ width: 1199, height: 789 });
    await navigateFresh(`${origin}/agents?bot=alpha&chat=${workerChat}`);
    await page.getByText(/Gmail confirmed Tuesday collection/).first().waitFor();
    await screenReady(page, "Alpha");
    const inspector = page.locator(".agents-inspector");
    await page.getByRole("button", { name: "Open agent context" }).click();
    await inspector.getByRole("tab", { name: "Sources" }).click();
    await inspector.getByRole("button", { name: /Orchid depot.*Verified read.*1 reference/ }).click();
    const sourceDialog = page.getByRole("dialog", { name: "Source details" });
    await sourceDialog.getByText(hours, { exact: true }).first().waitFor();
    expect(await sourceDialog.getByRole("link", { name: "Open website" }).getAttribute("href")).toBe(source);
    await sourceDialog.getByRole("button", { name: "Close" }).click();
    await inspector.getByRole("tab", { name: "Connectors" }).click();
    await inspector.getByText("Gmail confirmed the exact sent message.", { exact: true }).waitFor();
    await inspector.getByText(/References: .*orchid-sent-1/).waitFor();
    await inspector.getByRole("tab", { name: "Chats" }).click();
    const workerTitle = (await read(workerPath)).title;
    expect(workerTitle).toMatch(/^Research the Orchid depot opening hours/);
    await inspector.getByText(workerTitle, { exact: true }).first().waitFor();
    await inspector.getByRole("tab", { name: "Home" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "View originating Chief conversation" }).click();
    await vi.waitFor(async () => {
      expect(externalErrors).toEqual([]);
      expect((await read(chiefPath)).messages.at(-1)?.output).toBe(`Chief verified the collection note: ${note}`);
    }, { timeout: 10_000 });
    await page.getByText(/Chief verified the collection note/).waitFor();
    const chief = await read(chiefPath);
    expect(chief.messages[0].delegations[0]).toMatchObject({ id: delegationId, state: "succeeded",
      workerConversationId: workerChat, outputs: { status: "recorded", files: expect.arrayContaining([
        expect.objectContaining({ agentId: "alpha", jobId: completed.jobId, path: filename }),
      ]) } });
    await page.getByRole("link", { name: filename, exact: true }).click();
    await expectFilePreview(note);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download file" }).click();
    expect(readFileSync((await (await download).path())!, "utf8")).toBe(note);
    await page.getByRole("link", { name: "Conversation", exact: true }).click();
    await send(page, "Message Alpha", intervention);
    await page.getByText("Access badge reminder added.", { exact: true }).waitFor();
    expect(readFileSync(path.join(agentDirectory("alpha"), "workspace", filename), "utf8")).toBe(updatedNote);
    await vi.waitFor(async () => {
      expect(externalErrors).toEqual([]);
      expect((await read(chiefPath)).messages.at(-1)?.output).toBe("Reviewed the owner's access badge correction.");
    }, { timeout: 15_000 });
    await page.getByRole("link", { name: "View originating Chief conversation" }).last().click();
    await page.waitForURL(`${origin}/chief?chat=${chiefChat}`);
    await page.getByText("Reviewed the owner's access badge correction.", { exact: true }).waitFor();
    expect((await read(workerPath)).messages[1]).toMatchObject({ sender: "You", text: intervention, delegation: { parentId: delegationId } });
    const lastActivity = (await read(workerPath)).messages[1].finishedAt;
    const now = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 151 * 60_000);
    try {
      expect(Date.now()).toBeGreaterThan(lastActivity + 150 * 60_000);
      await navigateFresh(`${origin}/agents?bot=alpha`);
      await send(page, "Message Alpha", later);
      await screenReady(page, "Alpha");
      await page.getByText("Recalled Tuesday collection and access badge reminder.", { exact: true }).waitFor();
      const newest = new URL(page.url()).searchParams.get("chat");
      expect(newest).not.toBe(workerChat);
      expect(await read(`${alphaBase}/${newest}`)).toMatchObject({ title: later,
        messages: [{ text: later, state: "succeeded" }] });
      await page.reload(navigation);
      await page.getByText("Recalled Tuesday collection and access badge reminder.", { exact: true }).waitFor();
    } finally { clock.mockRestore(); }
    await navigateFresh(`${origin}/agents?bot=alpha&chat=${workerChat}`);
    await page.getByText("Access badge reminder added.", { exact: true }).waitFor();
    await screenReady(page, "Alpha");
    expect(await page.locator(".ws-subagent-card").count()).toBe(childTasks.length);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open agent context" }).click();
    const finalInspector = page.locator(".agents-inspector");
    await finalInspector.getByRole("tab", { name: "Files" }).click();
    await finalInspector.getByRole("treeitem", { name: "logistics", exact: true }).click();
    await finalInspector.getByRole("treeitem", { name: "orchid", exact: true }).click();
    await finalInspector.getByRole("treeitem", { name: "collection.md", exact: true }).click();
    await expectFilePreview(updatedNote);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    expect(sent).toHaveLength(1);
    expect(withFinance(finance => finance.budget())).toEqual(initialFinance);
    const finalFleet = await read("/api/agents");
    expect(finalFleet.finances).toEqual(initialFleet.finances);
    expect(finalFleet.agents.map((agent: { id: string; earnings: string }) => [agent.id, agent.earnings]).sort())
      .toEqual(initialFleet.agents.map((agent: { id: string; earnings: string }) => [agent.id, agent.earnings]).sort());
    expect(pageErrors).toEqual([]);
    expect(unexpectedOrigins).toEqual([]);
    expect(externalErrors).toEqual([]);
  } finally {
    for (const release of releaseChildren.values()) release();
    await browser?.close();
    for (const server of [dashboard, fixture]) {
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
