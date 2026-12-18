import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { digest } from "./host-authority.js";
import { acquireIdleBrowser, withIdleBrowser } from "./browser/capacity.js";
import { agentVault } from "./integrations/agent-vault.js";

const browser = "browser/records.db";
const inbox = "agent-mail.db";
type InboxIdentity = { endpoint: string; domain: string; tokenHash: string };
type Connection = { endpoint: string; domain: string; scopedVault?: boolean };

function regular(root: string, name: string) {
  const file = path.join(root, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || name !== browser && (stat.mode & 0o077))) {
    throw new Error("Private transfer state is not a private regular file.");
  }
  return stat ? file : undefined;
}
function inboxConnection(root: string): Connection | undefined {
  const file = regular(root, inbox);
  if (!file) return;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare<[], { config: string }>("SELECT config FROM mail_connection WHERE id=1").get();
    return row ? JSON.parse(row.config) as Connection : undefined;
  } finally { db.close(); }
}
function vaultKey(root: string, config: Connection) {
  return config.scopedVault ? "gateway-token:" + digest(path.join(root, inbox) + "\0" + config.endpoint) : "gateway-token";
}
function inspectBrowserRecords(root: string) {
  const dir = path.join(root, "browser");
  if (fs.readdirSync(dir).some(name => !["records.db", "records.db-wal", "records.db-shm", "capacity.sqlite", "capacity.sqlite-journal"].includes(name)))
    throw new Error("Browser is active or contains unsupported state.");
  const file = regular(root, browser);
  if (!file) throw new Error("Browser records are missing.");
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if ((db.pragma("quick_check", { simple: true }) as unknown) !== "ok" ||
          ![4, 5].includes(Number(db.pragma("user_version", { simple: true }))) ||
          db.prepare("SELECT 1 FROM grants WHERE state IN ('submitted','uncertain') LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM teaching WHERE state='recording' LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM browser_queue LIMIT 1").get()) throw new Error("Unreconciled browser activity.");
    } finally { db.close(); }
  } catch { throw new Error("Browser records require review before handover."); }
}
export function inspectPrivateState(root: string): { files: string[]; inboxIdentity: InboxIdentity | null } {
  const files: string[] = [];
  const dir = path.join(root, "browser");
  if (fs.existsSync(dir)) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error("Browser directory is not private.");
    withIdleBrowser(root, () => {
      inspectBrowserRecords(root);
      files.push(browser);
    });
  }
  const file = regular(root, inbox);
  let inboxIdentity: InboxIdentity | null = null;
  if (file) {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if ((db.pragma("quick_check", { simple: true }) as unknown) !== "ok" ||
          db.prepare("SELECT 1 FROM agent_drafts WHERE state='pending' LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM registrations LIMIT 1").get()) {
        throw new Error("Agent inbox has pending sends or registration secrets requiring separate recovery.");
      }
    } finally { db.close(); }
    const config = inboxConnection(root);
    if (config) {
      const token = agentVault.get(vaultKey(root, config));
      if (!token) throw new Error("Reconnect the source Agent inbox credential before handover.");
      inboxIdentity = { endpoint: config.endpoint, domain: config.domain, tokenHash: digest(token) };
    }
    files.push(inbox);
  }
  return { files, inboxIdentity };
}
export async function snapshotPrivateFile(root: string, name: string, destination: string) {
  const release = name === browser ? acquireIdleBrowser(root) : () => {};
  try {
    if (name === browser) inspectBrowserRecords(root);
    const file = regular(root, name);
    if (!file) throw new Error("Private state disappeared.");
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try { await db.backup(destination); } finally { db.close(); }
    const copy = new Database(destination, { fileMustExist: true });
    try { copy.pragma("journal_mode = DELETE"); if ((copy.pragma("quick_check", { simple: true }) as unknown) !== "ok") throw new Error("Invalid private snapshot."); }
    finally { copy.close(); fs.chmodSync(destination, 0o600); }
  } finally { release(); }
}
export function restorePrivateState(identity: unknown, root: string) {
  if (identity === null) return;
  const value = identity as InboxIdentity;
  if (!value || typeof value.endpoint !== "string" || typeof value.domain !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.tokenHash)) throw new Error("Invalid Agent inbox identity.");
  fs.writeFileSync(path.join(root, "agent-inbox-host-identity.json"), JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
}
export function expectedInboxIdentity(root: string): InboxIdentity | undefined {
  const file = regular(root, "agent-inbox-host-identity.json");
  if (file) return JSON.parse(fs.readFileSync(file, "utf8")) as InboxIdentity;
}
export function saveVerifiedInboxToken(root: string, token: string) {
  const expected = expectedInboxIdentity(root), config = inboxConnection(root);
  if (!expected || !config || expected.endpoint !== config.endpoint || expected.domain !== config.domain || digest(token) !== expected.tokenHash)
    throw new Error("Reconnect the original Agent inbox credential.");
  agentVault.put(vaultKey(root, config), token);
  fs.writeFileSync(path.join(root, "health-agent-inboxes.json"), JSON.stringify({ tokenHash: expected.tokenHash, verifiedAt: Date.now() }),
    { mode: 0o600, flush: true });
}
export function verifyInboxIdentity(root: string) {
  const expected = expectedInboxIdentity(root);
  if (!expected) throw new Error("Agent inbox identity is missing.");
  const config = inboxConnection(root);
  const token = config && agentVault.get(vaultKey(root, config));
  const marker = regular(root, "health-agent-inboxes.json");
  const proof = marker && JSON.parse(fs.readFileSync(marker, "utf8")) as { tokenHash?: string; verifiedAt?: number } | undefined;
  if (!config || config.endpoint !== expected.endpoint || config.domain !== expected.domain || !token || digest(token) !== expected.tokenHash ||
      !proof || proof.tokenHash !== expected.tokenHash || !Number.isSafeInteger(proof.verifiedAt)) {
    throw new Error("Reconnect and verify the original Agent inbox.");
  }
}
