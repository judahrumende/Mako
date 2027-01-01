import fs from "node:fs";
import path from "node:path";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withConversationAgent, persistConversationTurn } from "../conversations/conversation-records.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { beginMailOperation, finishMailOperation, initializeConversationMail } from "../state/conversation-mail.js";
import { ordinarySendEvidence } from "../state/ordinary-mail.js";

const homes: string[] = [];
const children = new Set<ChildProcess>();
const dashboards: ReturnType<typeof createDashboardServer>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
    }
  }
  children.clear();
  await Promise.all(dashboards.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

type Ledger = { sends: number; raw: string; lookups: number; reads: number; providerId: string; threadId: string };
function spawnRecovery(draftId: string, ledgerPath: string, messageId: string, first = false) {
  const child = fork(fileURLToPath(new URL("./fixtures/ordinary-mail-recovery-child.ts", import.meta.url)),
    [draftId, ledgerPath, first ? "first" : "later"], {
      execArgv: ["--import", "tsx"], silent: true,
      env: { ...process.env, ARCHIPELAGO_ALLOW_PAID: "0", ORDINARY_MESSAGE_ID: messageId },
    });
  child.stdout?.resume();
  child.stderr?.resume();
  children.add(child);
  return child;
}

function message(child: ChildProcess, expected: string, timeout = 15_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for child ${expected}.`)), timeout);
    child.on("message", (value: unknown) => {
      const result = value as Record<string, unknown>;
      if (result.type === "error") { clearTimeout(timer); reject(new Error(String(result.error))); }
      if (result.type === expected) { clearTimeout(timer); resolve(result); }
    });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", (code, signal) => {
      if (expected === "accepted" || expected === "result") { clearTimeout(timer); reject(new Error(`Child exited before ${expected}: ${code}/${signal}`)); }
    });
  });
}

it("reconciles the exact accepted Gmail send after SIGKILL and restart without reauthorizing or sending again", async () => {
  const home = fs.mkdtempSync(path.join(process.cwd(), ".scratch", "ordinary-process-recovery-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const mailbox = "owner@example.net";
  const recipient = "buyer@example.net";
  const draftId = randomUUID();
  const messageId = randomUUID();
  const conversationId = randomUUID();
  const jobId = `${conversationJobPrefix("chief-of-staff")}${messageId}`;
  const task = `Email ${recipient} confirming the delivery details.`;
  const draft = { id: draftId, to: recipient, subject: "Delivery details", body: "Your delivery is scheduled for Tuesday." };
  const ledgerPath = path.join(home, "provider-ledger.json");

  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Confirm routine delivery details.", openRouterKey: "fixture" });
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture",
    accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 86_400_000,
    email: mailbox, check: { state: "connected", at: Date.now() } }));
  const scope = withConversationAgent("chief-of-staff", db => {
    const now = Date.now();
    db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES(?,?,?)").run(conversationId, task, now);
    db.transaction(() => persistConversationTurn(db, "chief-of-staff", {
      id: messageId, conversationId, text: task, prompt: task, createdAt: now,
      requestRouting: JSON.stringify({ kind: "selected", conversationId }),
    }, { kind: "linked", workMode: "files" })).immediate();
    const claimAt = Date.now() + 1;
    expect(new JobStore(db).claim(claimAt, claimAt + 60_000, true, jobId)?.state).toBe("running");
    initializeConversationMail(db);
    const operation = beginMailOperation(db, jobId, {
      operation: "gmail_prepare_draft", mailbox, query: null, threadId: null,
    });
    finishMailOperation(db, operation, { status: "succeeded", mailbox,
      detail: "Prepared the exact authorized delivery message.", references: [], draft });
    return fileWorkScope(db, jobId);
  });
  expect(scope).toMatchObject({ agentId: "chief-of-staff", conversationId, jobId });

  const first = spawnRecovery(draftId, ledgerPath, messageId, true);
  await message(first, "accepted");
  expect(first.kill("SIGKILL")).toBe(true);
  const firstExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    first.once("exit", (code, signal) => resolve({ code, signal })));
  expect(firstExit.signal).toBe("SIGKILL");

  const pending = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Ledger;
  expect(pending.sends).toBe(1);
  expect(ordinarySendEvidence("chief-of-staff")).toMatchObject([
    { draftId, mailbox, status: "pending", references: [expect.stringMatching(/^ordinary-/)] },
  ]);

  // The Owner has withdrawn the task's sending instruction while the effect is
  // uncertain. Recovery may confirm the already accepted message, but must not
  // treat the changed task as permission for another outbound send.
  const withdrawnTask = `Do not send email to ${recipient}; sending is no longer authorised.`;
  withConversationAgent("chief-of-staff", db => {
    const changed = db.prepare("UPDATE chief_messages SET text=?,prompt=? WHERE id=?")
      .run(withdrawnTask, withdrawnTask, messageId);
    expect(changed.changes).toBe(1);
  });

  const restarted = spawnRecovery(draftId, ledgerPath, messageId);
  const recovered = await message(restarted, "result");
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    restarted.once("exit", (code, signal) => resolve({ code, signal })));
  expect(exit).toEqual({ code: 0, signal: null });
  expect(recovered.result).toMatchObject({ status: "sent", draftId, mailbox, providerId: pending.providerId,
    threadId: pending.threadId, messageId: expect.stringMatching(/^ordinary-/) });
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Ledger;
  expect(ledger).toMatchObject({ sends: 1, lookups: 1, reads: 1 });
  expect(ordinarySendEvidence("chief-of-staff")).toMatchObject([
    { draftId, mailbox, status: "succeeded", references: [expect.stringMatching(/^ordinary-/), pending.providerId] },
    { draftId, mailbox, status: "succeeded", references: [expect.stringMatching(/^ordinary-/), pending.providerId] },
  ]);

  const dashboard = createDashboardServer();
  dashboards.push(dashboard);
  await new Promise<void>((resolve, reject) => {
    dashboard.once("error", reject);
    dashboard.listen(0, "127.0.0.1", resolve);
  });
  const address = dashboard.address();
  if (!address || typeof address === "string") throw new Error("Expected local dashboard address.");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/jobs/chief-of-staff/${jobId}`);
  expect(response.status).toBe(200);
  const ownerJob = await response.json() as {
    id: string;
    evidenceAvailability: { mail: string };
    events: Array<{ label: string; status?: string; detail?: string; evidenceCategory?: string }>;
  };
  expect(ownerJob.id).toBe(jobId);
  expect(ownerJob.evidenceAvailability.mail).toBe("available");
  expect(ownerJob.events).toContainEqual(expect.objectContaining({
    label: "Send ordinary email", status: "Completed", evidenceCategory: "mail",
    detail: expect.stringContaining("Delivery details"),
  }));
});
