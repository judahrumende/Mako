import { lstatSync } from "node:fs";
import type Database from "better-sqlite3";
import { assertSalesLease, withWorkerLock, type SalesLease } from "./dispatch-lock.js";
import { agentDirectory } from "./fleet-paths.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { demandStore } from "./sales-demand.js";
import { digest, requireLead, withSales } from "./sales-store.js";

export function commercialMailAddressKey(email: string) {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain) return email.toLowerCase();
  const untagged = local.split("+")[0];
  return domain === "gmail.com" || domain === "googlemail.com"
    ? `${untagged.replace(/\./g, "")}@gmail.com` : `${untagged}@${domain}`;
}

export function threadHash(account: string, thread: string) {
  return digest(JSON.stringify([account.toLowerCase(), thread]));
}

export function hasRemovedMail(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_removals'").get() &&
    db.prepare("SELECT 1 FROM sales_removals WHERE addressHash IS NOT NULL LIMIT 1").get());
}

export function removedAddress(db: Database.Database, email: string, content = "") {
  const match = db.prepare("SELECT 1 FROM sales_removals WHERE addressHash=?");
  const addresses = content.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];
  return [email, ...addresses].some(address => match.get(digest(commercialMailAddressKey(address))));
}

const chief = "chief-of-staff";
function chiefExists() {
  const info = lstatSync(agentDirectory(chief), { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("Check Chief storage before removal.");
  return Boolean(info);
}

function hasChiefCopies(id: string) {
  return chiefExists() && readAgentSnapshot(chief, db => Boolean(db.prepare(`
    SELECT 1 FROM tool_calls WHERE (name='sales_list' AND instr(result,?)>0)
      OR (name='draft_sales_message' AND instr(arguments,?)>0) LIMIT 1
  `).get(id, id)));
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
  const copies = {
    messages: db.prepare("SELECT * FROM sales_messages WHERE leadId=? ORDER BY id").all(id),
    replies: db.prepare("SELECT * FROM sales_replies WHERE leadId=? ORDER BY id").all(id),
    enquiries: db.prepare("SELECT * FROM sales_inbound WHERE leadId=? ORDER BY id").all(id),
    observations: db.prepare(`SELECT * FROM demand_observations
      WHERE leadId=? OR (leadId IS NULL AND sourceUrl=?) ORDER BY id`).all(id, lead.sourceUrl),
    sources: db.prepare("SELECT * FROM sales_search_sources WHERE url=? ORDER BY day").all(lead.sourceUrl),
  };
  const counts = { leads: 1, ...Object.fromEntries(Object.entries(copies).map(([name, rows]) => [name, rows.length])) };
  return { status: "eligible", revision: digest(JSON.stringify([lead, copies])), counts } as const;
}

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
      const threads = db.prepare<[string], { account: string; threadId: string; from: string }>(
        `SELECT account, threadId, "from" FROM sales_inbound WHERE leadId=?`).all(id);
      const email = lead.email ?? threads[0]?.from;
      const remember = db.prepare("INSERT OR IGNORE INTO sales_removed_threads VALUES (?)");
      for (const thread of threads) remember.run(threadHash(thread.account, thread.threadId));
      const removed: Record<string, number> = {
        messages: db.prepare("DELETE FROM sales_messages WHERE leadId=?").run(id).changes,
        replies: db.prepare("DELETE FROM sales_replies WHERE leadId=?").run(id).changes,
        enquiries: db.prepare("DELETE FROM sales_inbound WHERE leadId=?").run(id).changes,
        observations: db.prepare(`DELETE FROM demand_observations
          WHERE leadId=? OR (leadId IS NULL AND sourceUrl=?)`).run(id, lead.sourceUrl).changes,
        sources: db.prepare("DELETE FROM sales_search_sources WHERE url=?").run(lead.sourceUrl).changes,
        leads: db.prepare("DELETE FROM sales_leads WHERE id=?").run(id).changes,
      };
      if (Object.entries(plan.counts).some(([name, count]) => removed[name] !== count)) {
        throw new Error("Could not verify removal. No records were removed.");
      }
      db.prepare(`INSERT INTO sales_removals (leadId, revision, removedAt, counts, sourceHash, addressHash)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, plan.revision, Date.now(), JSON.stringify(removed), digest(lead.sourceUrl),
          email ? digest(commercialMailAddressKey(email)) : null);
      return inventory(db, id);
    }).immediate();
  });
}
