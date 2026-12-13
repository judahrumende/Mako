import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { addSalesLead, recordBusinessInbound, salesLeads } from "../sales.js";
import { agentDirectory, stateFile } from "../fleet-paths.js";
import { createConfiguredAgent } from "../local-config.js";
import { pauseFleet } from "../state/fleet-state.js";
import { runLocalAutomaton } from "../agent/local-loop.js";
import { createDatabase } from "../state/database.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-opportunities-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const start = (channel: string) => salesService({
  action: "restart-demand-test", approved: true, hypothesis: "Find supplier audit requests", channel,
});

it.each([
  ["buyer-requests", ["buyer-request"]],
  ["inbound", ["referral-signal", "inbound"]],
  ["introductions", ["referral-signal"]],
  ["partners", ["referral-signal"]],
] as const)("only ranks evidence eligible for %s", async (channel, kinds) => {
  await start(channel);
  await salesService({ action: "record-demand-evidence", kind: "buyer-request", approved: true,
    sourceUrl: "https://buyer.example/request", evidence: "Compare two lists", responseRoute: "Tender portal", fit: "supported" });
  for (const [from, text] of [
    ["a@first.example", "We have a question."],
    ["b@second.example", "Our partner referred us for a supplier audit."],
  ]) {
    recordBusinessInbound("inbox@example.org", {
      id: from, threadId: from, from, text, subject: "Enquiry", receivedAt: Date.now(),
    });
  }
  expect(await salesService()).toMatchObject({
    opportunities: kinds.map(kind => ({ kind, contactAuthorized: false })),
    summary: { qualified: 0, drafts: 0 },
  });
});

it("prioritises checked scope over newer public research without converting searches to demand", async () => {
  await start("buyer-requests");
  const request = { action: "record-demand-evidence", kind: "buyer-request", approved: true,
    evidence: "Compare two supplier CSVs", responseRoute: "Tender portal only", fit: "supported" };
  await salesService({ ...request, sourceUrl: "https://buyer.example/request" });
  await salesService({ ...request, sourceUrl: "https://old.example/request", deadline: "2020-01-01" });
  await salesService({ ...request, sourceUrl: "https://other.example/request", fit: "unsupported" });
  await salesService({ action: "save-search", key: "fixture-search-key", enabled: true, market: "Australia" });
  const queries: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    queries.push(input);
    return Response.json({ web: { results: [
      { title: "Listing", url: "https://listing.example/rfq", description: "Seeking a price list comparison." },
      { title: "Duplicate", url: "https://www.buyer.example/other", description: "Public address only." },
    ] } });
  });
  pauseFleet(true);
  await expect(salesService({ action: "discover" })).rejects.toThrow(/paused/i);
  expect(queries).toEqual([]);
  pauseFleet(false);
  expect(await salesService({ action: "discover" })).toMatchObject({ skipped: false });
  expect(await salesService({ action: "discover" })).toMatchObject({ skipped: true });
  expect(await salesService()).toMatchObject({
    leads: [], experiments: [{ offers: 0, conversations: 0, paidCustomers: 0 }],
    opportunities: [
      { kind: "buyer-request", source: "https://buyer.example/request", observedAt: expect.any(Number),
        fit: "supported", estimatedReviewMinutes: 10, uncertainty: expect.stringMatching(/permission/i),
        nextAction: "review-route", contactAuthorized: false },
      { kind: "public-research", source: "https://listing.example/rfq", fit: "unknown",
        uncertainty: expect.stringMatching(/unverified/i), nextAction: "verify-request", contactAuthorized: false },
    ],
  });
  expect(queries).toHaveLength(1);
  expect(queries[0]).toContain("api.search.brave.com");
  for (const sourceUrl of ["https://buyer.example/request", "https://listing.example/rfq"]) {
    await salesService({ ...request, sourceUrl, fit: "unsupported" });
  }
  expect(await salesService()).toMatchObject({
    opportunities: [{ source: "https://www.buyer.example/other", kind: "public-research" }],
  });
});

it("ranks inbox evidence once per organisation, never as permission, and drops suppressed contacts", async () => {
  await start("inbound");
  const receivedAt = Date.now();
  const receive = (from: string, text: string) => recordBusinessInbound("inbox@example.org", {
    id: from + text, threadId: from, from, text, subject: "Introduction", receivedAt,
  });
  receive("a@buyer.example", "We were referred for a supplier audit.");
  receive("a@buyer.example", "We were referred for a supplier audit.");
  receive("b@buyer.example", "I have a question.");
  receive("c@second.example", "An enquiry.");
  const first = salesLeads().find(lead => lead.organization === "a@buyer.example")!;
  const ranked = [
    { kind: "referral-signal", source: "mailto:a@buyer.example", observedAt: receivedAt, leadId: first.id,
      fit: "possible", estimatedReviewMinutes: 15, uncertainty: expect.stringMatching(/opt-in/i),
      nextAction: "check-opt-in", contactAuthorized: false },
    { kind: "inbound", source: "mailto:c@second.example", fit: "unknown", contactAuthorized: false },
  ];
  expect(await salesService()).toMatchObject({ opportunities: ranked, summary: { total: 3, qualified: 0, drafts: 0 } });
  await expect(salesService({ action: "draft", id: first.id })).rejects.toThrow(/permission/);
  const third = salesLeads().find(lead => lead.organization === "c@second.example")!;
  await salesService({ action: "link-demand-organization", leadId: third.id, organizationId: first.id,
    approved: true, evidence: "Same verified purchasing organisation." });
  expect(await salesService()).toMatchObject({ opportunities: [ranked[0]] });
  receive("a@buyer.example", "Unsubscribe");
  receive("first@third.example", "Unsubscribe");
  receive("second@third.example", "We were referred for a price list review.");
  expect(await salesService()).toMatchObject({ opportunities: [], experiments: [{ conversations: 0, offers: 0 }] });
  for (const lead of salesLeads()) expect(lead).toMatchObject({ messages: [], consentAt: null });
});

it.each([
  ["b@buyer.example", "alias.example"],
  ["a@alias.example", "buyer.example"],
])("keeps linked domains suppressed after %s opts out and the experiment restarts", async (optOut, otherDomain) => {
  await start("inbound");
  const receive = (from: string, text = "An enquiry") => recordBusinessInbound("inbox@example.org", {
    id: from + text, threadId: from, from, text, subject: "Question", receivedAt: Date.now(),
  });
  receive("a@alias.example");
  receive("b@buyer.example");
  const leads = salesLeads();
  await salesService({ action: "link-demand-organization", approved: true, evidence: "Same purchasing team",
    leadId: leads.find(lead => lead.organization === "a@alias.example")!.id,
    organizationId: leads.find(lead => lead.organization === "b@buyer.example")!.id });
  receive("c@alias.example", "Compare supplier prices");
  expect(await salesService()).toMatchObject({
    opportunities: [{ source: "mailto:c@alias.example", organization: "buyer.example", contactAuthorized: false }],
  });
  receive(optOut, "Unsubscribe");
  receive(`new@${otherDomain}`);
  receive("one@gmail.com", "Unsubscribe");
  receive("two@gmail.com");
  expect(await salesService()).toMatchObject({
    opportunities: [{ source: "mailto:two@gmail.com", contactAuthorized: false }],
    summary: { qualified: 0, drafts: 0 },
  });
  await salesService({ action: "close-demand-test", approved: true, evidence: "Switch to tenders" });
  await start("buyer-requests");
  for (const domain of [otherDomain, "independent.example"]) {
    await salesService({ action: "record-demand-evidence", kind: "buyer-request", approved: true,
      sourceUrl: `https://www.${domain}/fresh`, evidence: "Compare lists", responseRoute: "Portal", fit: "supported" });
  }
  expect(await salesService()).toMatchObject({
    opportunities: [{ source: "https://www.independent.example/fresh", contactAuthorized: false }],
  });
});

it("lets the Chief review ranked evidence after reopening without exposing it to a Worker", async () => {
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review sales.", openRouterKey: "fixture" });
  await start("buyer-requests");
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example/request",
    buyerRequest: true, evidence: "Compare supplier exports" });
  await salesService({ action: "record-demand-evidence", kind: "buyer-request", approved: true,
    leadId: lead.id, sourceUrl: lead.sourceUrl, evidence: lead.evidence,
    responseRoute: "Tender portal only", fit: "supported" });
  const review = async (agent: string) => {
    const directory = agentDirectory(agent);
    const workspace = path.join(directory, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const db = createDatabase(stateFile(directory));
    try {
      let result = "";
      await runLocalAutomaton({
        db, name: agent, instructions: "Review opportunities.", prompt: "Check the next action.", workspace,
        purchaseContext: { agent, jobId: "review" }, active() {}, beforeEffect() {}, saveProgress() {},
        inference: {
          setLowComputeMode() {}, getDefaultModel: () => "fixture",
          async chat(messages) {
            const last = messages.at(-1)!;
            if (last.role === "tool") result = last.content;
            return {
              id: "review", model: "fixture", message: { role: "assistant", content: "Review" },
              usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, finishReason: "stop",
              toolCalls: result ? [] : [{ id: "rank", type: "function",
                function: { name: "sales_opportunities", arguments: "{}" } }],
            };
          },
        },
      });
      return result;
    } finally {
      db.close();
    }
  };
  expect(await review("chief-of-staff")).toContain("https://buyer.example/request");
  expect(await review("worker")).not.toContain("buyer.example");
  await salesService({ action: "decline", id: lead.id });
  expect(await salesService({ action: "preview-retention", id: lead.id })).toMatchObject({ status: "blocked", reason: "linked-records" });
  expect(await salesService()).toMatchObject({ opportunities: [] });
  await salesService({ action: "record-demand-evidence", kind: "buyer-request", approved: true,
    sourceUrl: "https://next.example/request", evidence: "Compare two lists", responseRoute: "Portal only", fit: "unknown" });
  for (const domain of ["one", "two"]) {
    await salesService({ action: "record-demand-evidence", kind: "buyer-request", approved: true,
      sourceUrl: `https://${domain}.example/${"x".repeat(1400)}`, evidence: "Long link", responseRoute: "Portal only", fit: "unknown" });
  }
  const shortlist = JSON.parse(await review("chief-of-staff"));
  expect(shortlist[0]).toMatchObject({ kind: "buyer-request", nextAction: "review-route", contactAuthorized: false });
  await salesService({ action: "record-demand-time", approved: true, requestId: "limit", minutes: 360, evidence: "Review time" });
  expect(await review("chief-of-staff")).toBe("[]");
});
