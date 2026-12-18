import { createHash, timingSafeEqual } from "node:crypto";
import { privateRead, privateWrite } from "./private-storage.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Service = "gmail" | "brave" | "business" | "chatgpt" | "openai";
export type HostServiceIdentities = Partial<Record<Service, string>>;
const file = "host-service-identities.json";
function fingerprint(service: Service, value: string) {
  return createHash("sha256").update(JSON.stringify([service, service === "gmail" ? value.trim().toLowerCase() : value])).digest("hex");
}
function parse(value: unknown): HostServiceIdentities {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid host service identities.");
  const result: HostServiceIdentities = {};
  for (const [key, hash] of Object.entries(value)) {
    if (!["gmail", "brave", "business", "chatgpt", "openai"].includes(key) || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error("Invalid host service identities.");
    }
    result[key as Service] = hash;
  }
  return result;
}
export function exportHostServiceIdentities(): HostServiceIdentities {
  const result: HostServiceIdentities = {};
  const mail = privateRead("sales-mail-session.json");
  const search = privateRead("sales-search.json");
  if (mail) {
    const { email } = JSON.parse(mail) as { email?: unknown };
    if (typeof email !== "string" || !email) throw new Error("Invalid saved Gmail identity.");
    result.gmail = fingerprint("gmail", email);
  }
  if (search) {
    const { key } = JSON.parse(search) as { key?: unknown };
    if (typeof key !== "string" || !key) throw new Error("Invalid saved Brave identity.");
    result.brave = fingerprint("brave", key);
  }
  const business = privateRead("business-mcp.json");
  if (business) {
    const { key } = JSON.parse(business) as { key?: unknown };
    if (typeof key !== "string" || !key) throw new Error("Invalid saved Business tools identity.");
    result.business = fingerprint("business", key);
  }
  const chat = privateRead("chatgpt-session.json");
  if (chat) {
    const { subject, clientId } = JSON.parse(chat) as { subject?: unknown; clientId?: unknown };
    if (typeof subject !== "string" || !subject || typeof clientId !== "string" || !clientId) throw new Error("Invalid saved ChatGPT identity.");
    result.chatgpt = fingerprint("chatgpt", JSON.stringify([subject, clientId]));
  }
  const api = privateRead("openai-connection.json");
  if (api) {
    const { key } = JSON.parse(api) as { key?: unknown };
    if (typeof key !== "string" || !key) throw new Error("Invalid saved OpenAI identity.");
    result.openai = fingerprint("openai", key);
  }
  return result;
}
export function saveHostServiceIdentities(identities: HostServiceIdentities) {
  privateWrite(file, JSON.stringify(parse(identities)));
}
export function restoreHostServiceIdentities(value: unknown, directory: string) {
  writeFileSync(join(directory, file), JSON.stringify(parse(value)), { flag: "wx", mode: 0o600, flush: true });
}
// Ordinary installations have no handover identity constraint.
export function requireHostServiceIdentity(service: Service, candidate: string) {
  const raw = privateRead(file);
  if (!raw) return;
  const expected = parse(JSON.parse(raw))[service];
  if (!expected || !timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(fingerprint(service, candidate), "hex"))) {
    throw new Error("Reconnect the original service identity from the source host.");
  }
}
export function verifyHostServiceIdentities() {
  const raw = privateRead(file);
  if (!raw) throw new Error("Transferred service identities are missing.");
  const expected = parse(JSON.parse(raw)), actual = exportHostServiceIdentities();
  if (Object.entries(expected).some(([key, hash]) => actual[key as Service] !== hash)) {
    throw new Error("Reconnect the original services before activation.");
  }
}
