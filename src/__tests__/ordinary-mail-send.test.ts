import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { addSalesLead, qualifySalesLead, defaultSalesDraft, salesLead } from "../sales.js";
import { issueDashboardOrder } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { parallelHost } from "./fixtures/parallel-host.js";

parallelHost();

type Call = [name: string, args: object];
type Draft = { to: string; subject: string; body: string; threadId?: string };
type Scenario = { draft?: Draft; calls?: (results: Record<string, unknown>[], prompt: string) => Call | undefined | Promise<Call | undefined>;
  afterDraft?: () => void | Promise<void>; repeat?: number };
const encode = (value: string) => Buffer.from(value).toString("base64url");

it("dispatches ordinary sends, coordinates threads, and reconciles exact uncertain sends without granting commercial authority", async () => {
  const home = fs.mkdtempSync(path.join(process.cwd(), ".scratch", "ordinary-mail-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  const mailbox = "shared@example.net";
  const scenarios = new Map<string, Scenario>();
  const reviewScenarios = new Map<string, Scenario>();
  const results = new Map<string, Record<string, unknown>[]>();
  const sent = new Map<string, { id: string; threadId: string; to: string; subject: string; body: string; header: string }>();
  const sendRequests: string[] = [];
  const lookups: string[] = [];
  const secret = "fixture-gmail-credentials";
  let evidence: "missing" | "wrong" | "exact" = "missing";
  let releaseAlpha: () => void = () => {};
  const alphaHeld = new Promise<void>(resolve => { releaseAlpha = resolve; });
  const subject = "Office delivery";
  const vendor = "vendor@example.net";
  const courier = "courier@example.net";
  const rejectedRecipient = "reject@example.net";
  const rejectedRootRecipient = "root-reject@example.net";
  const rejectedThreadRecipient = "dispatch@example.net";
  let rejectAccess = true;
  let rejectRoot = true;
  let rejectedReply: string | undefined;
  const threadAnchors = new Map<string, string>();
  const latestAnchor = (thread: string) => threadAnchors.get(thread) ?? thread;
  const threadRecipient = (thread: string) => thread === "shared-thread" ? vendor :
    thread === "rejected-thread" ? rejectedThreadRecipient : courier;
  const plain = (from: string, to: string, subject: string, id: string, body: string) => ({
    mimeType: "text/plain",
    headers: [{ name: "From", value: from }, { name: "To", value: to },
      { name: "Subject", value: subject }, { name: "Message-ID", value: id }],
    body: { data: encode(body) },
  });
  let held = false;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" && url.pathname === "/api/v1/chat/completions") {
      const data = JSON.parse(String(init?.body));
      const prompt = data.messages.find((message: { role: string }) => message.role === "user").content;
      const current = prompt.replace(/^\[creator\]\s*/, "").split(/Current owner message:|Current task assigned by Chief of Staff:/).at(-1).trim();
      const review = current.includes("Review the recorded outcome for the owner.") && /Delegation ID: [a-f0-9-]+/.test(current);
      const reviewTask = review
        ? [...reviewScenarios.keys()].find(task => current.includes(`Direct owner instruction:\n${task}\n`))
        : undefined;
      const text = reviewTask ? `${reviewTask} [review]`
        : current;
      const scenario = review ? (reviewTask ? reviewScenarios.get(reviewTask) : {}) : scenarios.get(text);
      if (!scenario) throw new Error(`No model fixture for ${text}`);
      expect(data.tools.map((item: { function: { name: string } }) => item.function.name)).toContain("gmail_send");
      const names = data.tools.map((item: { function: { name: string } }) => item.function.name);
      for (const name of ["read_worker_retention_cases", "start_worker_remediation", "submit_worker_retention_case", "retire_reviewed_worker"]) {
        expect(names).not.toContain(name);
      }
      expect(String(init?.body)).not.toContain(secret);
      const seen = results.get(text) ?? [];
      const last = data.messages.at(-1);
      if (last.role === "tool") seen.push(JSON.parse(last.content));
      results.set(text, seen);
      let next: Call | undefined;
      if (scenario.calls) next = await scenario.calls(seen, current);
      else if (scenario.draft) {
        const draft = scenario.draft;
        const offset = draft.threadId ? 1 : 0;
        if (draft.threadId && !seen.length) next = ["gmail_read_thread", { threadId: draft.threadId }];
        else if (seen.length === offset) next = ["gmail_prepare_draft", draft];
        else if (seen.length === offset + 1) {
          await scenario.afterDraft?.();
          next = ["gmail_send", { draftId: seen[offset].draftId }];
        } else if (seen.length <= offset + 1 + (scenario.repeat ?? 0)) next = ["gmail_send", { draftId: seen[offset].draftId }];
      }
      const calls = next ? [{ id: randomUUID(), type: "function", function: { name: next[0], arguments: JSON.stringify(next[1]) } }] : [];
      return Response.json({ id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
        choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
          message: calls.length ? { tool_calls: calls } : { content: "Mail turn finished." } }] });
    }
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://oauth2.googleapis.com/token") return Response.json({
      access_token: secret, refresh_token: secret, expires_in: 3600, token_type: "Bearer",
      scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
    });
    expect(url.origin).toBe("https://gmail.googleapis.com");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${secret}`);
    if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: mailbox });
    if (url.pathname.endsWith("/messages/send")) {
      const input = JSON.parse(String(init?.body));
      const raw = Buffer.from(input.raw, "base64url").toString("utf8");
      const field = (name: string) => new RegExp(`^${name}: (.+)\\r$`, "m").exec(raw)?.[1] ?? "";
      const header = field("Message-ID"), to = field("To"), messageSubject = field("Subject");
      const body = Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8");
      expect(header).toMatch(/^<ordinary-[a-f0-9-]+@archipelago.local>$/);
      expect(field("From")).toBe(mailbox);
      expect(raw).not.toMatch(/\r\n(?:Cc|Bcc):/i);
      if (input.threadId) expect(field("In-Reply-To")).toBe(`<${latestAnchor(input.threadId)}@example.net>`);
      sendRequests.push(to);
      if (rejectAccess && to === rejectedRecipient || rejectRoot && to === rejectedRootRecipient ||
          rejectedReply && input.threadId === rejectedReply) {
        return new Response("Rejected", { status: 403 });
      }
      const message = { id: `sent-${sendRequests.length}`, threadId: input.threadId ?? `new-thread-${sendRequests.length}`, to, subject: messageSubject, body, header };
      if (body === "Alpha confirms Tuesday.") {
        held = true;
        await alphaHeld;
      }
      sent.set(header, message);
      if (to === "interrupted@example.net") throw new Error("Connection interrupted after fixture delivery.");
      return Response.json({ id: message.id, threadId: message.threadId });
    }
    if (url.pathname.includes("/threads/")) {
      const threadId = url.pathname.split("/").at(-1) ?? "";
      expect(["shared-thread", "independent-thread", "rejected-thread"]).toContain(threadId);
      expect(url.searchParams.get("format")).toBe("full");
      return Response.json({ id: threadId, messages: [
        { id: `${latestAnchor(threadId)}-message`, threadId, payload: plain(threadRecipient(threadId), mailbox, subject,
          `<${latestAnchor(threadId)}@example.net>`, "Would Tuesday work?"), internalDate: "1730000000000" },
      ] });
    }
    if (url.pathname.endsWith("/messages")) {
      const query = url.searchParams.get("q") ?? "";
      expect(query).toMatch(/^in:sent rfc822msgid:ordinary-/);
      lookups.push(query);
      const match = sent.get(`<${query.split(":").at(-1)}>`);
      return Response.json({ messages: evidence !== "missing" && match ? [{ id: match.id }] : [] });
    }
    if (url.pathname.includes("/messages/sent-")) {
      const match = [...sent.values()].find(message => url.pathname.endsWith(`/${message.id}`));
      if (!match) throw new Error("Unexpected Gmail message.");
      return Response.json({ id: match.id, threadId: match.threadId, labelIds: ["SENT"],
        payload: plain(mailbox, match.to, match.subject, match.header, evidence === "wrong" ? "Different content." : match.body) });
    }
    throw new Error(`Unexpected outbound request to ${url.hostname}${url.pathname}`);
  });

  const server = createDashboardServer();
  try {
    for (const id of ["alpha", "beta", "gamma", "chief-of-staff"]) {
      const directory = await createConfiguredAgent({ id, name: id, instructions: `${id} private work`, openRouterKey: "fixture" });
      // The Chief's tool schemas and second turn exceed 1M nanos in conservative
      // input reservation alone. Leave room for output in this offline fixture.
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_500_000 });
    }
    withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" }));
    const initialFinance = withFinance(finance => finance.budget());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin);
    const post = (route: string, body: object) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await actualFetch(origin + route);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(secret);
      return JSON.parse(text);
    };
    const reconnect = async () => {
      const start = await post("/api/connectors", { action: "connect-gmail", destination: "sales", clientId: "fixture", clientSecret: secret });
      expect(start.status).toBe(200);
      const auth = new URL((await start.json()).url);
      const callback = new URL(auth.searchParams.get("redirect_uri") ?? "");
      callback.search = new URLSearchParams({ state: auth.searchParams.get("state") ?? "", code: "fixture" }).toString();
      expect((await actualFetch(callback, { redirect: "manual" })).headers.get("location")).toContain("gmail=connected");
    };
    await reconnect();
    const submit = async (agent: string, text: string, scenario: Scenario, existingChat?: string) => {
      scenarios.set(text, scenario);
      const base = agent === "chief-of-staff" ? "/api/chief/conversations" : `/api/agents/${agent}/conversations`;
      const chat = existingChat ?? randomUUID(), id = randomUUID();
      if (!existingChat) expect((await post(base, { id: chat })).status).toBe(200);
      const route = `${base}/${chat}/messages`;
      const payload = { id, text, workMode: "files" };
      expect((await post(route, payload)).status).toBe(202);
      expect((await post(route, payload)).status).toBe(202);
      return { chat, job: `${agent === "chief-of-staff" ? "chief" : "worker"}-chat-${id}`,
        messages: `${base}/${chat}`, context: `/api/agents/${agent}/context?job=${agent === "chief-of-staff" ? "chief" : "worker"}-chat-${id}` };
    };
    const waitFinished = async (run: Awaited<ReturnType<typeof submit>>) => vi.waitFor(async () => {
      expect((await read(run.messages)).messages.at(-1).state).toBe("succeeded");
    }, { timeout: 8000 });
    const last = (text: string) => results.get(text)?.at(-1);
    const sendsFor = async (run: Awaited<ReturnType<typeof submit>>) =>
      (await read(run.context)).mail.filter((item: { operation: string }) => item.operation === "gmail_send");
    const alphaTask = `Reply to ${vendor} confirming Tuesday.`;
    const alpha = await submit("alpha", alphaTask, {
      draft: { threadId: "shared-thread", to: vendor, subject: `Re: ${subject}`, body: "Alpha confirms Tuesday." }, repeat: 1,
    });
    await vi.waitFor(() => expect(held).toBe(true), { timeout: 8000 });
    expect(await sendsFor(alpha)).toMatchObject([{ status: "pending", threadId: "shared-thread" }]);
    const betaTask = `Reply to ${vendor} with the different arrival time.`;
    const gammaTask = `Reply to ${courier} confirming Wednesday.`;
    const [beta, gamma] = await Promise.all([
      submit("beta", betaTask, { draft: { threadId: "shared-thread", to: vendor, subject: `Re: ${subject}`, body: "Make it Friday." } }),
      submit("gamma", gammaTask, { draft: { threadId: "independent-thread", to: courier, subject: `Re: ${subject}`, body: "Wednesday works." } }),
    ]);
    await Promise.all([waitFinished(beta), waitFinished(gamma)]);
    expect(last(betaTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("responsible agent") });
    expect(JSON.stringify(last(betaTask))).not.toContain("alpha");
    expect(last(gammaTask)).toMatchObject({ status: "sent", threadId: "independent-thread" });
    expect(sendRequests).toEqual([vendor, courier]);
    releaseAlpha();
    await waitFinished(alpha);
    expect(last(alphaTask)).toMatchObject({ status: "sent", threadId: "shared-thread", providerId: "sent-1" });
    expect(await sendsFor(alpha)).toMatchObject([
      { agentId: "alpha", jobId: alpha.job, mailbox, status: "succeeded", references: [expect.stringMatching(/^ordinary-/), "sent-1"] },
      { agentId: "alpha", jobId: alpha.job, mailbox, status: "succeeded", references: [expect.stringMatching(/^ordinary-/), "sent-1"] },
    ]);
    expect((await read(`/api/agents/beta/context?conversation=${alpha.chat}`)).mail).toEqual([]);
    const peerTask = `Send a note to ${vendor} confirming Tuesday.`;
    const peer = await submit("beta", peerTask, { calls: values => values.length ? undefined : ["gmail_send", { draftId: last(alphaTask)?.draftId }] });
    await waitFinished(peer);
    expect(last(peerTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("unavailable") });
    expect(sendRequests).toEqual([vendor, courier]);
    const duplicateReplyTask = `Reply to ${vendor} with the same delivery confirmation.`;
    const duplicateReply = await submit("alpha", duplicateReplyTask, {
      draft: { threadId: "shared-thread", to: vendor, subject: `Re: ${subject}`, body: "Tuesday is confirmed again." },
    });
    await waitFinished(duplicateReply);
    expect(last(duplicateReplyTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("already recorded") });

    const interruptedTask = "Email interrupted@example.net confirming the meeting.";
    const interrupted = await submit("chief-of-staff", interruptedTask, {
      draft: { to: "interrupted@example.net", subject: "Meeting", body: "We can meet at 2 pm." }, repeat: 1,
    });
    await waitFinished(interrupted);
    expect(last(interruptedTask)).toMatchObject({ status: "unconfirmed", providerId: null });
    expect(lookups).toHaveLength(1);
    expect(await sendsFor(interrupted)).toMatchObject([{ status: "pending" }, { status: "pending" }]);
    const replacementWhileUnknown = "Email interrupted@example.net about the same meeting again.";
    const uncertainReplacement = await submit("alpha", replacementWhileUnknown, {
      draft: { to: "interrupted@example.net", subject: "Meeting follow-up", body: "2 pm confirmed." },
    });
    await waitFinished(uncertainReplacement);
    expect(last(replacementWhileUnknown)).toMatchObject({ status: "blocked", detail: expect.stringContaining("unconfirmed") });
    const interruptedId = last(interruptedTask)?.draftId;
    const retryTask = `Check the outcome of draft ${interruptedId}.`;
    evidence = "wrong";
    const retry = await submit("chief-of-staff", retryTask, { calls: values => {
      if (values.length === 1) evidence = "exact";
      return values.length < 3 ? ["gmail_send", { draftId: interruptedId }] : undefined;
    } }, interrupted.chat);
    await waitFinished(retry);
    expect(results.get(retryTask)).toMatchObject([
      { status: "unconfirmed", providerId: null }, { status: "sent", providerId: "sent-3", threadId: "new-thread-3" },
      { status: "sent", providerId: "sent-3", threadId: "new-thread-3" },
    ]);
    expect(lookups).toHaveLength(3);
    expect(await sendsFor(interrupted)).toMatchObject([{ status: "succeeded" }, { status: "succeeded" }]);
    expect(sendRequests).toEqual([vendor, courier, "interrupted@example.net"]);
    const replacementTask = "Send an email to interrupted@example.net confirming the same meeting.";
    const replacement = await submit("alpha", replacementTask, { draft: { to: "interrupted@example.net", subject: "Meeting", body: "We can meet at 2 pm." } });
    await waitFinished(replacement);
    expect(last(replacementTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("already recorded") });

    const draftOnlyTask = "Prepare an email to colleague@example.net but do not send it.";
    const draftOnly = await submit("alpha", draftOnlyTask, { draft: { to: "colleague@example.net", subject: "Meeting", body: "2 pm works." } });
    await waitFinished(draftOnly);
    expect(last(draftOnlyTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("does not clearly authorize") });
    const unknownIntent = "Email new@example.net confirming Tuesday's meeting.";
    const hiddenCommercial = await submit("alpha", unknownIntent, { draft: { to: "new@example.net", subject: "Our offer", body: "Would you buy a paid audit?" } });
    await waitFinished(hiddenCommercial);
    expect(last(unknownIntent)).toMatchObject({ status: "blocked", detail: expect.stringContaining("ambiguous") });
    const delegatedTask = "Email delegated@example.net confirming the meeting.";
    scenarios.set(delegatedTask, { draft: { to: "delegated@example.net", subject: "Meeting", body: "The meeting is confirmed." } });
    const delegate = await submit("chief-of-staff", "Ask beta to email delegated@example.net confirming the meeting.", {
      calls: values => values.length ? undefined : ["delegate_work", { workerId: "beta", task: delegatedTask }],
    });
    await vi.waitFor(() => expect(last(delegatedTask)).toMatchObject({ status: "sent", providerId: "sent-4" }), { timeout: 8000 });
    await waitFinished(delegate);
    const unauthorizedDelegatedTask = "Email unauthorized@example.net confirming the meeting.";
    scenarios.set(unauthorizedDelegatedTask, { draft: { to: "unauthorized@example.net", subject: "Meeting", body: "The meeting is confirmed." } });
    const unauthorizedDelegate = await submit("chief-of-staff", "Prepare meeting notes locally.", {
      calls: values => values.length ? undefined : ["delegate_work", { workerId: "beta", task: unauthorizedDelegatedTask }],
    });
    await vi.waitFor(() => expect(last(unauthorizedDelegatedTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("does not clearly authorize") }), { timeout: 8000 });
    await waitFinished(unauthorizedDelegate);
    let salesLeadId = "";
    const commercialTask = "Email contact@example.net confirming Tuesday.";
    const commercial = await submit("alpha", commercialTask, {
      draft: { to: "contact@example.net", subject: "Meeting", body: "Tuesday works." },
      afterDraft() {
        const { lead } = addSalesLead({ organization: "Fixture prospect", sourceUrl: "https://example.net/prospect", evidence: "Owner referral." });
        salesLeadId = lead.id;
        qualifySalesLead(lead.id, "contact@example.net", "Owner recorded permission.", { requestedAt: Date.now() }, "sales@example.org");
        defaultSalesDraft(lead.id);
      },
    });
    await waitFinished(commercial);
    expect(last(commercialTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("commercial sales") });
    expect(salesLead(salesLeadId).messages).toMatchObject([{ state: "draft", providerId: null }]);
    const paidTask = "Email report-recipient@example.net confirming the result.";
    const paidReport = await submit("beta", paidTask, {
      draft: { to: "report-recipient@example.net", subject: "Result", body: "Here is the result." },
      async afterDraft() {
        expect(await issueDashboardOrder("gamma", { id: "fixture-order", recipient: "report-recipient@example.net",
          optedIn: true, amountAud: "299.00", prompt: "Prepare a supplier report." })).toMatchObject({ state: "awaiting_payment" });
      },
    });
    await waitFinished(paidReport);
    expect(last(paidTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("paid report") });
    expect((await read("/api/payments/gamma")).orders).toMatchObject([{ state: "awaiting_payment" }]);
    const paidDraftTask = "Email report-recipient@example.net with the meeting update.";
    const paidDraft = await submit("alpha", paidDraftTask, {
      calls: values => values.length ? undefined : ["gmail_prepare_draft", {
        to: "report-recipient@example.net", subject: "Meeting update", body: "Tuesday works.",
      }],
    });
    await waitFinished(paidDraft);
    expect(last(paidDraftTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("paid report") });
    expect((await read(paidDraft.context)).mail).toMatchObject([
      { operation: "gmail_prepare_draft", status: "blocked", draft: null },
    ]);
    expect(sendRequests).toEqual([vendor, courier, "interrupted@example.net", "delegated@example.net"]);
    const failedTask = "Email reject@example.net to confirm Tuesday.";
    const rejectedDraft = { to: rejectedRecipient, subject: "Meeting", body: "Tuesday works." };
    const failed = await submit("gamma", failedTask, {
      calls: async values => {
        if (values.length === 0) return ["gmail_prepare_draft", rejectedDraft];
        if (values.length === 1) return ["gmail_send", { draftId: values[0].draftId }];
        if (values.length === 2) {
          expect((await read("/api/connectors")).gmail.state).toBe("expired");
          rejectAccess = false;
          await reconnect();
          return ["gmail_prepare_draft", rejectedDraft];
        }
        if (values.length === 3) return ["gmail_send", { draftId: values[2].draftId }];
        if (values.length === 4) return ["gmail_send", { draftId: values[0].draftId }];
      },
    });
    await waitFinished(failed);
    expect(last(failedTask)).toMatchObject({ status: "failed", detail: expect.stringContaining("Reconnect Gmail") });
    expect(results.get(failedTask)?.[3]).toMatchObject({ status: "blocked", detail: expect.stringContaining("already recorded") });
    expect(sendRequests).toEqual([vendor, courier, "interrupted@example.net", "delegated@example.net", "reject@example.net"]);

    const failedDraftId = last(failedTask)?.draftId;
    const checkFailedTask = `Check the outcome of draft ${failedDraftId}.`;
    const checkFailed = await submit("gamma", checkFailedTask, {
      calls: values => values.length ? undefined : ["gmail_send", { draftId: failedDraftId }],
    }, failed.chat);
    await waitFinished(checkFailed);
    expect(last(checkFailedTask)).toMatchObject({ status: "failed", draftId: failedDraftId });
    expect(sendRequests.filter(to => to === rejectedRecipient)).toHaveLength(1);
    const unsentDraftId = results.get(failedTask)?.[2].draftId;
    const reuseDraftTask = `Send the draft ${unsentDraftId} to ${rejectedRecipient} confirming Tuesday.`;
    const reuseDraft = await submit("gamma", reuseDraftTask, {
      calls: values => values.length ? undefined : ["gmail_send", { draftId: unsentDraftId }],
    }, failed.chat);
    await waitFinished(reuseDraft);
    expect(last(reuseDraftTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("new draft") });

    rejectedReply = "rejected-thread";
    const rejectThreadTask = `Reply to ${rejectedThreadRecipient} confirming Tuesday.`;
    const rejectThreadDraft = { threadId: "rejected-thread", to: rejectedThreadRecipient, subject: `Re: ${subject}`, body: "Tuesday works." };
    const rejectThread = await submit("gamma", rejectThreadTask, { draft: rejectThreadDraft });
    await waitFinished(rejectThread);
    expect(last(rejectThreadTask)).toMatchObject({ status: "failed" });
    rejectedReply = undefined;
    await reconnect();

    const legacy = new Database(path.join(home, "ordinary-mail.db"));
    try {
      legacy.exec(`DROP INDEX ordinary_send_active_reply;
        CREATE UNIQUE INDEX legacy_reply_key ON ordinary_send_intents(replyKey);`);
      legacy.prepare("INSERT INTO ordinary_thread_claims VALUES(?,?,?)").run(mailbox, "rejected-thread", "gamma");
    } finally { legacy.close(); }

    const retryRejectedTask = `Email ${rejectedRecipient} confirming the meeting after reconnect.`;
    const retryRejected = await submit("gamma", retryRejectedTask, {
      draft: rejectedDraft, repeat: 1,
    }, failed.chat);
    await waitFinished(retryRejected);
    expect(last(retryRejectedTask)).toMatchObject({ status: "sent", providerId: expect.any(String) });
    expect(sendRequests.filter(to => to === rejectedRecipient)).toHaveLength(2);
    expect(await sendsFor(failed)).toMatchObject([
      { status: "failed", draftId: failedDraftId }, { status: "blocked" }, { status: "failed", draftId: failedDraftId },
    ]);

    const recoverThreadTask = `Reply to ${rejectedThreadRecipient} confirming Tuesday after reconnect.`;
    const recoverThread = await submit("alpha", recoverThreadTask, { draft: rejectThreadDraft });
    await waitFinished(recoverThread);
    expect(last(recoverThreadTask)).toMatchObject({ status: "sent", threadId: "rejected-thread" });
    expect(sendRequests.filter(to => to === rejectedThreadRecipient)).toHaveLength(2);
    expect(await sendsFor(rejectThread)).toMatchObject([{ status: "failed", threadId: "rejected-thread" }]);

    const staleThreadTask = `Reply to ${rejectedThreadRecipient} confirming the delivery time.`;
    threadAnchors.set("rejected-thread", "new-anchor");
    const staleThread = await submit("alpha", staleThreadTask, {
      draft: rejectThreadDraft, afterDraft: () => { threadAnchors.set("rejected-thread", "later-anchor"); },
    });
    await waitFinished(staleThread);
    expect(last(staleThreadTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("thread has changed") });
    expect(sendRequests.filter(to => to === rejectedThreadRecipient)).toHaveLength(2);

    rejectedReply = "rejected-thread";
    const rejectLaterTask = `Reply to ${rejectedThreadRecipient} confirming the next meeting.`;
    const rejectLater = await submit("alpha", rejectLaterTask, { draft: rejectThreadDraft });
    await waitFinished(rejectLater);
    expect(last(rejectLaterTask)).toMatchObject({ status: "failed" });
    rejectedReply = undefined;
    await reconnect();
    const peerLaterTask = `Reply to ${rejectedThreadRecipient} confirming the meeting again.`;
    const peerLater = await submit("gamma", peerLaterTask, { draft: rejectThreadDraft });
    await waitFinished(peerLater);
    expect(last(peerLaterTask)).toMatchObject({ status: "blocked", detail: expect.stringContaining("responsible agent") });
    expect(sendRequests.filter(to => to === rejectedThreadRecipient)).toHaveLength(3);
    const retryLaterTask = `Reply to ${rejectedThreadRecipient} confirming the next meeting after reconnect.`;
    const retryLater = await submit("alpha", retryLaterTask, { draft: rejectThreadDraft });
    await waitFinished(retryLater);
    expect(last(retryLaterTask)).toMatchObject({ status: "sent", threadId: "rejected-thread" });
    expect(sendRequests.filter(to => to === rejectedThreadRecipient)).toHaveLength(4);

    const linked = (await read(unauthorizedDelegate.messages)).messages[0].delegations[0];
    const interventionTask = "Email owner-intervention@example.net confirming the meeting.";
    const linkedDraft = { to: "owner-intervention@example.net", subject: "Meeting", body: "Tuesday works." };
    const revisionTask = "Email unrelated@example.net confirming the meeting.";
    const unrelatedDraft = { ...linkedDraft, to: "unrelated@example.net" };
    scenarios.set(revisionTask, { draft: unrelatedDraft });
    reviewScenarios.set(interventionTask, { calls: (values, prompt) => {
      if (!values.length) return ["gmail_prepare_draft", unrelatedDraft];
      if (values.length === 1) return ["gmail_send", { draftId: values[0].draftId }];
      if (values.length === 2) return ["revise_delegated_work", {
        delegationId: /Delegation ID: ([a-f0-9-]+)/.exec(prompt)?.[1], task: revisionTask,
      }];
    } });
    const intervened = await submit("beta", interventionTask, { draft: linkedDraft }, linked.workerConversationId);
    await waitFinished(intervened);
    expect((await read(intervened.messages)).messages.at(-1)).toMatchObject({
      sender: "You", text: interventionTask, delegation: { parentId: linked.id },
    });
    expect(last(interventionTask)).toMatchObject({ status: "sent", providerId: expect.any(String) });
    expect(sendRequests.filter(to => to === linkedDraft.to)).toHaveLength(1);
    await vi.waitFor(() => expect(last(revisionTask)).toMatchObject({
      status: "blocked", detail: expect.stringContaining("does not clearly authorize"),
    }), { timeout: 8000 });
    expect(results.get(`${interventionTask} [review]`)?.[1]).toMatchObject({
      status: "blocked", detail: expect.stringContaining("does not clearly authorize"),
    });
    expect(sendRequests).not.toContain(unrelatedDraft.to);

    const rootDraft = { to: rejectedRootRecipient, subject: "Meeting", body: "Tuesday works." };
    const rootTask = `Email ${rejectedRootRecipient} confirming Tuesday.`;
    const sameAuthorityTask = `Email ${rejectedRootRecipient} confirming the meeting.`;
    scenarios.set(rootTask, { draft: rootDraft });
    scenarios.set(sameAuthorityTask, { draft: rootDraft });
    const root = await submit("chief-of-staff", `Ask a Worker to email ${rejectedRootRecipient} confirming Tuesday.`, {
      calls: async values => {
        if (!values.length) return ["delegate_work", { workerId: "alpha", task: rootTask }];
        if (values.length === 1) {
          await vi.waitFor(() => expect(last(rootTask)).toMatchObject({ status: "failed" }), { timeout: 8000 });
          rejectRoot = false;
          await reconnect();
          return ["delegate_work", { workerId: "beta", task: sameAuthorityTask }];
        }
      },
    });
    await vi.waitFor(() => expect(last(sameAuthorityTask)).toMatchObject({
      status: "blocked", detail: expect.stringContaining("new owner-authorized work"),
    }), { timeout: 12000 });
    await waitFinished(root);
    expect(sendRequests.filter(to => to === rejectedRootRecipient)).toHaveLength(1);
    const renewedTask = `Email ${rejectedRootRecipient} confirming Tuesday after reconnect.`;
    scenarios.set(renewedTask, { draft: rootDraft });
    const renewed = await submit("chief-of-staff", `Ask beta to email ${rejectedRootRecipient} confirming Tuesday after reconnect.`, {
      calls: values => values.length ? undefined : ["delegate_work", { workerId: "beta", task: renewedTask }],
    });
    await vi.waitFor(() => expect(last(renewedTask)).toMatchObject({ status: "sent" }), { timeout: 12000 });
    await waitFinished(renewed);
    expect(sendRequests.filter(to => to === rejectedRootRecipient)).toHaveLength(2);
    expect(withFinance(finance => finance.budget())).toEqual(initialFinance);
  } finally {
    releaseAlpha();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 110_000);
