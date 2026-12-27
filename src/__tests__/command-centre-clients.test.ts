import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";

const chat = randomUUID(), turn = randomUUID(), operation = randomUUID();
const observedAt = 1798339320000;
const command = {
  version: 1, status: "accepted", conversationId: chat, id: turn, requestId: turn, operationId: operation,
  scope: { kind: "portfolio" }, kind: "simulation", state: "completed", observedAt, currency: "AUD",
  text: "What would happen if I gave you A$500 more?", output: "Simulation · No changes made",
  rows: [{ key: "seed", recorded: 20000, calculated: 70000, source: "budget" }],
  sources: [{ id: "budget", revision: "b17", observedAt, availability: "current" }],
  jobId: null, approvalId: null, next: [],
};

it("reopens the selected past answer in Chief and Agents, retaining the draft through profile return without sending", async () => {
  const { createDashboardServer } = await import("../dashboard/server.js");
  const { createConfiguredAgent } = await import("../local-config.js");
  const { updateAgentConversation } = await import("../conversations/conversation-admission.js");
  const { submitChiefCommand, chiefCommandReceipt } = await import("../conversations/command-records.js");
  const { operatingFundsSimulation } = await import("../conversations/command-simulation.js");
  const { withFinance } = await import("../manual-finance.js");
  const { chiefConversation } = await import("../dashboard/chief-service.js");
  const { remoteChiefAt } = await import("../dashboard/command-clients.js");
  const home = mkdtempSync(join(tmpdir(), "mako-client-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_EVIDENCE", "1");
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Fixture", openRouterKey: "fixture" });
    updateAgentConversation("chief-of-staff", { id: chat, title: "Earlier plans" });
    withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    const input = { requestId: turn, conversationId: chat, text: command.text, scope: command.scope, modelSelection: null };
    const original = submitChiefCommand(input, operatingFundsSimulation);
    for (let i = 0; i < 51; i++) {
      submitChiefCommand({ ...input, requestId: randomUUID(), text: "What are my operating funds?" });
    }
    updateAgentConversation("chief-of-staff", { id: randomUUID(), title: "Newer chat" });
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
    const remote = remoteChiefAt(chiefConversation, chat, turn);
    expect(remote.messages).toMatchObject([{ id: turn, output: expect.stringContaining("A$200.00 → A$700.00"),
      command: { operationId: original.operationId, observedAt: original.observedAt } }]);
    server = createDashboardServer();
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    // The private dashboard gateway rewrites Host and Origin to loopback.
    const headers = { origin, "x-mako-forwarded": "1", "x-mako-local-owner": "1", "content-type": "application/json" };
    for (const path of ["/api/chief/conversations/" + chat, "/api/agents/chief-of-staff/conversations/" + chat,
      "/api/chief/commands/" + turn, "/api/pay-wallet?receiptId=" + operation]) {
      expect((await fetch(origin + path, { headers })).status).toBe(403);
    }
    expect((await fetch(origin + "/api/chief/operations/" + operation + "/confirm", {
      headers: { origin, forwarded: "for=127.0.0.1" }, method: "POST", body: "{}",
    })).status).toBe(403);
    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const effects: string[] = [];
    const disclosures: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname.includes("/sources/")) disclosures.push(url.searchParams.get("row") ?? "");
    });
    await page.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin && request.method() === "GET") return route.continue();
      effects.push(request.method() + " " + url.pathname);
      return route.abort();
    });
    const selection = new URLSearchParams({ chat, turn, operation: original.operationId, source: "budget", claim: "1" });
    for (const [path, theme] of [["/chief?", "light"], ["/agents?bot=chief-of-staff&", "dark"]] as const) {
      await page.goto(origin + path + selection + "&theme=" + theme, { waitUntil: "domcontentloaded" });
      expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
      await page.getByText(command.text, { exact: true }).first().waitFor();
      const inspector = page.getByRole("dialog", { name: "Evidence", exact: true });
      await inspector.getByRole("heading", { name: "Protected reserve" }).waitFor();
      const drawer = await inspector.evaluate(node => node.matches(":modal"));
      if (drawer) {
        await inspector.getByRole("button", { name: "Close", exact: true }).click();
        await page.waitForURL(url => !url.searchParams.has("source"));
      }
      const draft = page.getByLabel("Message your Chief of Staff", { exact: true });
      await draft.fill("Unsaved idea");
      await page.getByTitle("View profile", { exact: true }).filter({ visible: true }).first().click();
      await page.getByRole("link", { name: "Open chat", exact: true }).click();
      await page.waitForURL(url => url.pathname === path.split("?")[0]);
      for (const [name, value] of selection) {
        const closed = drawer && ["source", "claim"].includes(name);
        expect(new URL(page.url()).searchParams.get(name), path + name).toBe(closed ? null : value);
      }
      await expect.poll(() => draft.inputValue(), { timeout: 10000 }).toBe("Unsaved idea");
      await page.getByText(command.text, { exact: true }).first().waitFor();
      if (drawer) await page.getByRole("button", { name: "Evidence for Protected reserve", exact: true }).click();
      await inspector.getByRole("heading", { name: "Protected reserve" }).waitFor();
    }
    expect(disclosures.length).toBeGreaterThanOrEqual(4);
    expect(new Set(disclosures)).toEqual(new Set(["reserve"]));
    const beforeInvalidLinks = disclosures.length;
    for (const suffix of ["&claim=0", "&operation=" + randomUUID(), "&source=budget", "9"]) {
      await page.goto(origin + "/chief?" + selection + suffix);
      await page.getByText(/This saved message is unavailable/).first().waitFor();
      expect(await page.getByRole("dialog", { name: "Evidence" }).count()).toBe(0);
    }
    expect(disclosures).toHaveLength(beforeInvalidLinks);
    await page.goto(origin + "/chief?turn=" + turn);
    await page.getByText(/This saved message is unavailable/).first().waitFor();
    expect(await page.getByText("What are my operating funds?", { exact: true }).count()).toBe(0);
    await page.goto(origin + "/chief?chat=" + chat + "&turn=" + turn + "&operation=" + randomUUID());
    await page.getByText(/This saved message is unavailable/).first().waitFor();
    expect(chiefCommandReceipt(turn)).toEqual(original);
    expect(effects).toEqual([]);
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 90000);

it("shares the same dated comparison and financial identities over a text-only handoff without disclosing private evidence", async () => {
  const { remoteChiefHistory } = await import("../dashboard/command-clients.js");
  const baselineId = randomUUID(), proposalId = randomUUID();
  const secret = "PRIVATE customer /api/pay-wallet?approval=secret";
  const answer = { ...command, baselineId, proposalId, receiptRef: operation,
    text: secret, output: secret, scope: { kind: "record", recordId: randomUUID(), revision: 7, title: secret },
    sources: [{ id: "budget", href: secret }], approvalId: randomUUID(), previewId: randomUUID(),
    rows: [{ ...command.rows[0], label: secret }, { key: "additionalProfit", calculated: null, reason: secret }] };
  const history = { id: chat, title: secret, messages: [
    { id: turn, text: secret, output: secret, command: answer, attachments: [secret] },
    { id: randomUUID(), text: secret, output: secret, workMode: "files", sources: [secret] },
  ] };
  const projected = remoteChiefHistory(history);
  expect(projected.messages[0]).toMatchObject({
    id: turn, output: expect.stringContaining("Review on your Mac"),
    command: { version: 1, requestId: turn, conversationId: chat, operationId: operation, baselineId,
      proposalId, receiptRef: operation, observedAt, scope: { kind: "record", recordId: answer.scope.recordId, revision: 7 },
      rows: [{ key: "seed", recorded: 20000, calculated: 70000 }, { key: "additionalProfit", calculated: null }] },
  });
  expect(JSON.stringify(projected)).not.toMatch(/PRIVATE|approvalId|previewId|attachments|sources|next|href/);
  expect(() => remoteChiefHistory({ ...history, id: randomUUID() })).toThrow();
});

it("maps connected desktop Chief to the same local history and never copies instructions or approval into the handoff", async () => {
  const { desktopChiefPath } = await import("../dashboard/public/command-continuity.js");
  const params = new URLSearchParams({ chat, turn, operation, source: "budget" });
  const href = "#/chief?" + params;
  expect(desktopChiefPath(href + "&approve=yes&text=PRIVATE&previewId=123")).toBe("/chief?" + params);
  expect(desktopChiefPath("#/agents?" + params)).toBeUndefined();
  expect(desktopChiefPath("#/chief?turn=" + turn)).toBeNull();
  expect(desktopChiefPath(href + "&chat=" + randomUUID())).toBeNull();
  expect(desktopChiefPath("#/chief?chat=missing")).toBeNull();
});

it("exposes only text admission identity during recovery and keeps private records out of the chat list", async () => {
  const { remoteChiefList, remoteTextAdmission, remoteChiefHistory } = await import("../dashboard/command-clients.js");
  const secret = "PRIVATE /api/chief/attachments/source/preview";
  const saved = { status: "accepted", id: turn, conversationId: chat, workMode: "text", text: secret, modelSelection: secret };
  const list = { conversations: [{ id: chat, title: secret, workSession: { private: secret } }] };
  expect(JSON.stringify(remoteChiefList(list))).not.toContain("PRIVATE");
  expect(remoteTextAdmission(saved)).toEqual({ status: "accepted", id: turn, conversationId: chat });
  expect(remoteTextAdmission({ status: "absent" })).toEqual({ status: "absent" });
  expect(() => remoteTextAdmission({ ...saved, workMode: "files" })).toThrow();
  const linked = remoteChiefHistory({ id: chat, messages: [{ ...saved, output: secret, sourcesUnavailable: true }] });
  expect(JSON.stringify(linked)).not.toContain("PRIVATE");
});

it("keeps a paired client text-only, allows paused observation and refuses locked or frozen access", async () => {
  const { remoteChiefCapabilities } = await import("../dashboard/command-clients.js");
  const access = { paused: false, locked: false, frozen: false, runsEnabled: true };
  expect(remoteChiefCapabilities(access)).toEqual({ text: true, commands: "read-only", financialActions: "review-on-mac" });
  expect(remoteChiefCapabilities({ ...access, paused: true })).toMatchObject({ text: false, commands: "read-only" });
  expect(remoteChiefCapabilities({ ...access, runsEnabled: false }).text).toBe(false);
  expect(() => remoteChiefCapabilities({ ...access, locked: true })).toThrow();
  expect(() => remoteChiefCapabilities({ ...access, frozen: true })).toThrow();
});

it("uses the mixed-history cursor to return an older command and rejects a turn from another thread", async () => {
  const { remoteChiefAt } = await import("../dashboard/command-clients.js");
  const later = randomUUID();
  const read = (id: string, before?: string) => before === "cc1:8:9:" + later
    ? { id, messages: [{ id: turn, command }], next: null }
    : { id, messages: [{ id: later, text: "Later instruction", workMode: "text" }], next: "cc1:8:9:" + later };
  expect(remoteChiefAt(read, chat, turn).messages).toMatchObject([{ id: turn, command: { operationId: operation } }]);
  expect(() => remoteChiefAt(read, chat, randomUUID())).toThrow();
  expect(() => remoteChiefAt(read, randomUUID(), turn)).toThrow();
});

it("keeps commands and typed approvals out of the legacy paid text sender", async () => {
  const { remoteTextMessage } = await import("../dashboard/command-clients.js");
  const input = { id: turn, conversationId: chat, text: "Hello Chief" };
  expect(remoteTextMessage(input)).toEqual({ ...input, workMode: "text" });
  expect(() => remoteTextMessage({ ...input, workMode: "files" })).toThrow();
  expect(() => remoteTextMessage({ ...input, approvalId: randomUUID() })).toThrow();
  for (const text of [command.text, "What are my operating funds?", "Yes, do it", "Allocate A$500 from my Owner wallet"]) {
    expect(remoteTextMessage({ ...input, text })).toEqual({ status: "restricted", message: expect.stringContaining("Review on your Mac") });
  }
});

it("keeps the frozen baseline, immediate parent and recorded alternatives without accepting review terms", async () => {
  const { remoteChiefHistory } = await import("../dashboard/command-clients.js");
  const baselineId = randomUUID(), parentRequestId = randomUUID();
  const alternatives = [
    { amountCents: 25000, additionalCents: 25000, resultingCents: 45000 },
    { amountCents: 75000, additionalCents: 75000, resultingCents: 95000 },
  ];
  const linked = { ...command, baselineId, parentRequestId, mode: "by",
    alternatives: alternatives.map(option => ({ ...option, previewId: randomUUID(), note: "PRIVATE" })) };
  const { messages } = remoteChiefHistory({ id: chat, messages: [{ id: turn, command: linked }] });
  expect(messages[0]).toMatchObject({ command: { baselineId, parentRequestId, mode: "by", alternatives } });
  expect(messages[0].output).toContain("A$750.00 → A$950.00");
  expect(JSON.stringify(messages)).not.toMatch(/previewId|PRIVATE/);
});
