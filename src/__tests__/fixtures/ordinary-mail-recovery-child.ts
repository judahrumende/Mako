import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../../local-config.js";
import { sendOrdinaryDraft } from "../../agent/ordinary-mail-send.js";
import { fileWorkScope } from "../../state/conversation-files.js";
import { conversationJobPrefix } from "../../state/jobs.js";

type Ledger = { sends: number; raw: string; lookups: number; reads: number; providerId: string; threadId: string };
const [draftId, ledgerPath, first, lookupMode, agentId = "chief-of-staff"] = process.argv.slice(2);
const ledger = (): Ledger | undefined => {
  try { return JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Ledger; } catch { return; }
};
const save = (value: Ledger) => fs.writeFileSync(ledgerPath, JSON.stringify(value), { mode: 0o600 });
const header = (raw: string, name: string) => new RegExp(`^${name}: (.+)\\r$`, "m").exec(raw)?.[1] ?? "";
const encode = (value: string) => Buffer.from(value).toString("base64url");

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "gmail.googleapis.com") throw new Error(`Unexpected request to ${url.origin}.`);
  if (url.pathname.endsWith("/messages/send")) {
    const prior = ledger() ?? { sends: 0, raw: "", lookups: 0, reads: 0, providerId: "fixture-sent-1", threadId: "fixture-thread-1" };
    prior.sends += 1;
    prior.raw = Buffer.from(String(JSON.parse(String(init?.body)).raw), "base64url").toString("utf8");
    save(prior);
    if (first === "first") {
      process.send?.({ type: "accepted" });
      return await new Promise<Response>(() => {});
    }
    return Response.json({ id: prior.providerId, threadId: prior.threadId });
  }
  const prior = ledger();
  if (!prior) throw new Error("Provider ledger has no accepted send.");
  if (url.pathname.endsWith("/messages")) {
    prior.lookups += 1;
    save(prior);
    if (lookupMode === "incomplete") return Response.json({ messages: [], nextPageToken: "fixture-next-page" });
    const expected = header(prior.raw, "Message-ID").slice(1, -1);
    const query = url.searchParams.get("q") ?? "";
    return Response.json({ messages: query.includes(`rfc822msgid:${expected}`) ? [{ id: prior.providerId }] : [] });
  }
  if (url.pathname.endsWith(`/messages/${prior.providerId}`)) {
    prior.reads += 1;
    save(prior);
    const body = Buffer.from(prior.raw.split("\r\n\r\n")[1] ?? "", "base64").toString("utf8");
    return Response.json({ id: prior.providerId, threadId: prior.threadId, labelIds: ["SENT"], payload: {
      mimeType: "text/plain", headers: [
        { name: "From", value: header(prior.raw, "From") },
        { name: "To", value: header(prior.raw, "To") },
        { name: "Subject", value: header(prior.raw, "Subject") },
        { name: "Message-ID", value: header(prior.raw, "Message-ID") },
      ], body: { data: encode(body) },
    } });
  }
  throw new Error(`Unexpected Gmail request ${url.pathname}.`);
};

async function main() {
  const db = new Database(stateFile(agentDirectory(agentId)), { fileMustExist: true, timeout: 1000 });
  try {
    const scope = fileWorkScope(db, `${conversationJobPrefix(agentId)}${process.env.ORDINARY_MESSAGE_ID}`);
    if (!scope) throw new Error("Owner conversation work scope is missing.");
    const result = await sendOrdinaryDraft({ db, scope, beforeEffect() {}, raw: JSON.stringify({ draftId }) });
    process.send?.({ type: "result", result });
  } finally { db.close(); }
}

void main().catch(error => {
  process.send?.({ type: "error", error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
