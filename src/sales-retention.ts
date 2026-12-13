import { lstatSync } from "node:fs";
import type Database from "better-sqlite3";
import { assertSalesLease, withWorkerLock, type SalesLease } from "./dispatch-lock.js";
import { agentDirectory } from "./fleet-paths.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { demandStore } from "./sales-demand.js";
import { digest, incomingReview, requireLead, withSales, type Reply } from "./sales-store.js";

export function commercialMailAddressKey(email: string) {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain) return email.toLowerCase();
  return domain === "gmail.com" || domain === "googlemail.com"
    ? `${local.split("+")[0].replace(/\./g, "")}@gmail.com` : `${local}@${domain}`;
}

export function webEnquiryId(email: string) {
  return `web-${digest(commercialMailAddressKey(email))}`;
}

export function threadHash(account: string, thread: string) {
  return digest(JSON.stringify([account.toLowerCase(), thread]));
}

// Only receipts written before message and evidence fingerprints counted search sources.
const legacyReceipt = "json_type(counts, '$.sources') IS NOT NULL";

export function removedEvidence(db: Database.Database, url: string, evidence: string) {
  return db.prepare(`SELECT 1 FROM sales_removed_evidence WHERE fingerprint=?
    UNION ALL SELECT 1 FROM sales_removals WHERE sourceHash=? AND ${legacyReceipt} LIMIT 1`)
    .get(digest(JSON.stringify([url, evidence])), digest(url));
}

function legacyAddressHash(email: string) {
  return digest(commercialMailAddressKey(email).replace(/\+[^@]*@/, "@"));
}

export function removedMessage(db: Database.Database, message: Pick<Reply, "id" | "from" | "receivedAt">, thread: string | null = null) {
  const email = message.from.trim().toLowerCase();
  return db.prepare(`SELECT 1 FROM sales_removed_messages WHERE messageHash=@message
    UNION ALL SELECT 1 FROM sales_removals WHERE ${legacyReceipt}
      AND (sourceHash=@source OR (leadId NOT LIKE 'enquiry-%' AND addressHash=@address))
      AND (removedAt>=@received OR EXISTS (SELECT 1 FROM sales_removed_threads WHERE threadHash=@thread))
    LIMIT 1`).get({
      message: digest(message.id), source: digest(`mailto:${email}`), address: legacyAddressHash(email),
      received: message.receivedAt, thread,
    });
}

export function hasRemovedContactAddresses(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_removals'").get() &&
    db.prepare("SELECT 1 FROM sales_removals WHERE addressHash IS NOT NULL LIMIT 1").get());
}

const maxLocal = 64;
const blockStart = /^[ \t]*(?:$|#{1,6}[ \t]|[-+*][ \t]|\d+[.)][ \t]|`{3}|~{3})/;

function tableCells(row: string) {
  return row.replace(/^\||\|$/g, "").split("|");
}

function startsTable(line: string, next: string) {
  const header = line.trim().replace(/\\[\\|]/g, "\\");
  const delimiter = next.trim();
  if (!header.includes("|") && !delimiter.includes("|")) return false;
  const cells = tableCells(delimiter);
  if (cells.every(cell => /^:?-+:?$/.test(cell.trim()))) {
    return tableCells(header).length === cells.length;
  }
  return /^\|.*\|$/.test(header);
}

function* mailBlocks(content: string) {
  const lines = content.split(/\r?\n/);
  let start = 0;
  for (let i = 1; i < lines.length; i++) {
    if (blockStart.test(lines[i]) || startsTable(lines[i], lines[i + 1] ?? "")) {
      yield lines.slice(start, i).join("\n");
      start = i;
    }
  }
  yield lines.slice(start).join("\n");
}

function* mailAddresses(content: string) {
  const markers = [...content.matchAll(/[*_`~]+/g)];
  const closing = new Map<string, number>();
  const addresses = content.matchAll(/(?<![a-z0-9.!#$%&'*+/=?^_`{|}~-])((?:\\\||[a-z0-9.!#$%&'*+/=?^_`{|}~-])+)(@[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi);
  let marker = markers.pop();
  for (const token of [...addresses].reverse()) {
    const [address, local, domain] = token;
    const end = token.index + address.length;
    // Reading backwards keeps only the nearest matching run. A new opening cancels a later close.
    while (marker && marker.index >= end) {
      const opening = [...marker[0]].reverse().join("");
      const before = content[marker.index - 1];
      const after = content[marker.index + marker[0].length] ?? "";
      const intraword = opening.startsWith("_") && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
      if (/\s/.test(before)) closing.delete(opening);
      else if (!intraword) closing.set(opening, marker.index);
      marker = markers.pop();
    }
    const table = local.startsWith("|") || /^[*_`~]*\|/.test(content.slice(end));
    const cells = table ? local.split(/(?<!\\)\|/) : [local];
    let candidate = "";
    for (let i = cells.length - 1; i >= 0; i--) {
      candidate = cells[i].replaceAll("\\|", "|") + candidate;
      if (candidate.length <= maxLocal) yield candidate + domain;
      const prefix = candidate.slice(0, maxLocal).match(/^[*_`~]+/)?.[0] ?? "";
      let nearest = Infinity;
      let width = 0;
      for (let n = 1; n <= prefix.length; n++) {
        const position = closing.get(prefix.slice(0, n));
        if (position !== undefined && position < nearest) {
          nearest = position;
          width = n;
        }
      }
      if (width && candidate.length - width <= maxLocal) yield candidate.slice(width) + domain;
      if (candidate.length >= maxLocal) break;
      candidate = "|" + candidate;
    }
  }
}

export function removedAddress(db: Database.Database, email: string, content = "") {
  const match = db.prepare(`SELECT 1 FROM sales_removals WHERE addressHash=? OR (addressHash=? AND ${legacyReceipt})`);
  const known = (address: string) => match.get(digest(commercialMailAddressKey(address)), legacyAddressHash(address));
  if (known(email)) return true;
  if (!content.includes("@")) return false;
  for (const block of mailBlocks(content)) {
    if (!block.includes("@")) continue;
    for (const address of mailAddresses(block)) if (known(address)) return true;
  }
  return false;
}

const chief = "chief-of-staff";
function chiefExists() {
  const info = lstatSync(agentDirectory(chief), { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("Check Chief storage before removal.");
  return Boolean(info);
}

function hasChiefCopies(id: string) {
  return chiefExists() && readAgentSnapshot(chief, db => Boolean(db.prepare(`
    SELECT 1 FROM tool_calls WHERE (name IN ('sales_list','sales_opportunities') AND instr(result,?)>0)
      OR (name='draft_sales_message' AND instr(arguments,?)>0)
    UNION ALL SELECT 1 FROM agent_jobs WHERE trigger='message' AND prompt=? AND attempts>0 LIMIT 1
  `).get(id, id, incomingReview + id)));
}

function inventory(db: Database.Database, id: string) {
  const receipt = db.prepare<[string], { revision: string; removedAt: number; counts: string }>(
    "SELECT revision, removedAt, counts FROM sales_removals WHERE leadId=?").get(id);
  if (receipt) {
    const counts: Record<string, number> = JSON.parse(receipt.counts);
    return { status: "removed", ...receipt, counts } as const;
  }
  const lead = requireLead(db, id);
  if (lead.orderId || lead.acceptedReplyId || db.prepare("SELECT 1 FROM sales_orders WHERE leadId=?").get(id)) {
    return { status: "blocked", reason: "order" } as const;
  }
  if (lead.stage !== "declined") return { status: "blocked", reason: "active" } as const;
  if (db.prepare("SELECT 1 FROM sales_messages WHERE leadId=? AND (state!='draft' OR kind IS NOT 'quote' OR orderId IS NOT NULL)").get(id)) {
    return { status: "blocked", reason: "mail" } as const;
  }
  demandStore(db);
  if (hasChiefCopies(id) || db.prepare("SELECT 1 FROM demand_job_links WHERE leadId=?").get(id) ||
      db.prepare("SELECT 1 FROM demand_organizations WHERE leadId=? OR organizationId=?").get(id, id)) {
    return { status: "blocked", reason: "linked-records" } as const;
  }
  if (db.prepare(`SELECT 1 FROM demand_observations WHERE leadId IS NULL AND sourceUrl=?
    UNION ALL SELECT 1 FROM sales_search_sources WHERE url=? LIMIT 1`).get(lead.sourceUrl, lead.sourceUrl)) {
    return { status: "blocked", reason: "ambiguous-source" } as const;
  }
  const copies = selectors.map(([name, selector]) =>
    [name, db.prepare(`SELECT * FROM ${selector} ORDER BY id`).all(id)] as const);
  const counts = Object.fromEntries(copies.map(([name, rows]) => [name, rows.length]));
  return { status: "eligible", revision: digest(JSON.stringify(copies)), counts } as const;
}

const selectors = Object.entries({
  messages: "sales_messages WHERE leadId=?",
  replies: "sales_replies WHERE leadId=?",
  notices: "sales_mail_notices WHERE leadId=?",
  enquiries: "sales_inbound WHERE leadId=?",
  observations: "demand_observations WHERE leadId=?",
  opportunities: "sales_opportunities WHERE leadId=?",
  leads: "sales_leads WHERE id=?",
});

export function previewRetention(id: string) {
  return withSales(db => db.transaction(() => inventory(db, id)).immediate());
}

export async function removeSalesRecords(lease: SalesLease, id: string, input: Record<string, unknown>) {
  assertSalesLease(lease);
  if (input.approved !== true) throw new Error("Confirm permanent removal of the previewed records.");
  if (!chiefExists()) return removeConfirmed(id, input.revision);
  const result = await withWorkerLock(agentDirectory(chief), async () => removeConfirmed(id, input.revision));
  if (!result) throw new Error("The Chief is working. Retry removal after the Job finishes.");
  return result;
}

function removeConfirmed(id: string, revision: unknown) {
  return withSales(db => {
    if (db.pragma("secure_delete = ON", { simple: true }) !== 1 || db.pragma("journal_mode", { simple: true }) !== "delete") {
      throw new Error("Check private Sales storage before removal.");
    }
    return db.transaction(() => {
      const plan = inventory(db, id);
      if (plan.status === "blocked" || revision !== plan.revision) throw new Error("Review a current eligible retention preview.");
      if (plan.status === "removed") return plan;
      const lead = requireLead(db, id);
      const sources = db.prepare<[string], { sourceUrl: string; evidence: string }>(
        "SELECT sourceUrl,evidence FROM demand_observations WHERE leadId=? AND sourceUrl IS NOT NULL").all(id);
      const rememberEvidence = db.prepare("INSERT OR IGNORE INTO sales_removed_evidence VALUES (?)");
      for (const { sourceUrl, evidence } of [lead, ...sources]) {
        rememberEvidence.run(digest(JSON.stringify([sourceUrl, evidence])));
      }
      const threads = db.prepare<[string], { account: string; threadId: string; from: string }>(
        `SELECT account, threadId, "from" FROM sales_inbound WHERE leadId=?`).all(id);
      const email = lead.email ?? threads[0]?.from;
      const remember = db.prepare("INSERT OR IGNORE INTO sales_removed_threads VALUES (?)");
      for (const thread of threads) remember.run(threadHash(thread.account, thread.threadId));
      const messages = db.prepare<[string, string, string], { id: string }>(
        `SELECT id FROM sales_inbound WHERE leadId=? UNION SELECT id FROM sales_replies WHERE leadId=?
         UNION SELECT id FROM sales_mail_notices WHERE leadId=?`).all(id, id, id);
      const rememberMessage = db.prepare("INSERT OR IGNORE INTO sales_removed_messages VALUES (?)");
      for (const message of messages) rememberMessage.run(digest(message.id));
      for (const [name, selector] of selectors) {
        const removed = db.prepare(`DELETE FROM ${selector}`).run(id).changes;
        if (removed !== plan.counts[name] || db.prepare(`SELECT 1 FROM ${selector}`).get(id)) {
          throw new Error("Could not verify removal. No records were removed.");
        }
      }
      db.prepare(`INSERT INTO sales_removals (leadId, revision, removedAt, counts, sourceHash, addressHash)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, plan.revision, Date.now(), JSON.stringify(plan.counts), digest(lead.sourceUrl),
          email ? digest(commercialMailAddressKey(email)) : null);
      return inventory(db, id);
    }).immediate();
  });
}
