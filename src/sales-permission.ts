import type Database from "better-sqlite3";
import { commercialMailAddressKey } from "./sales-retention.js";
import { requireLead, salesDate, withSales, type MailNotice } from "./sales-store.js";

export function mailNotice(from: string, subject: string, automatic: boolean): MailNotice["kind"] | undefined {
  if (/^(mailer-daemon|postmaster)@/i.test(from)) return "bounce";
  if (automatic || /^(?:no-?reply|do-?not-?reply)@/i.test(from) || /^(?:undeliverable:|mail delivery failed)/i.test(subject) ||
      /^(?:automatic reply|auto[- ]?reply|out of (?:the )?office|delivery status notification)\b/i.test(subject)) return "service";
}

export function threadOwner(db: Database.Database, account: string, threadId: string) {
  type Evidence = { leadId: string; email: string | null; receivedAt: number | null; sentAt: number | null };
  const rows = db.prepare<{ account: string; threadId: string }, Evidence>(`
    SELECT leadId, "from" AS email, MAX(receivedAt) AS receivedAt, NULL AS sentAt FROM sales_inbound
    WHERE lower(account)=lower(@account) AND threadId=@threadId GROUP BY leadId, "from"
    UNION ALL
    SELECT m.leadId, l.email, NULL, MIN(CASE WHEN m.state='sent' THEN m.sentAt END)
    FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
    WHERE lower(m.account)=lower(@account) AND m.threadId=@threadId GROUP BY m.leadId
    ORDER BY receivedAt DESC`).all({ account, threadId });
  if (!rows.length) return { kind: "unused" } as const;
  const first = rows[0];
  if (!first.email) return { kind: "ambiguous" } as const;
  const key = commercialMailAddressKey(first.email);
  if (rows.some(row => row.leadId !== first.leadId || !row.email || commercialMailAddressKey(row.email) !== key)) {
    return { kind: "ambiguous" } as const;
  }
  const sent = rows.find(row => row.sentAt !== null);
  return { kind: "owned", leadId: first.leadId, key, email: first.email, receivedAt: first.receivedAt, sent } as const;
}

export function recordNotice(db: Database.Database, notice: MailNotice & { from: string; failedRecipient?: string;
  failedDraftId?: string; gmailLeadId?: string; gmailFailure?: { originalId: string; account: string; recipient: string } }) {
  let owner = threadOwner(db, notice.account, notice.threadId);
  if (owner.kind === "ambiguous") return;
  if (notice.failedDraftId && notice.from === notice.account && notice.failedRecipient) {
    db.prepare(`UPDATE sales_messages SET providerId=@id,threadId=@threadId,state='unconfirmed'
      WHERE id=@failedDraftId AND account=@account AND state IN ('sending','unconfirmed')
        AND providerId IS NULL AND (threadId IS NULL OR threadId=@threadId)
        AND (@owner IS NULL OR leadId=@owner)
        AND leadId IN (SELECT id FROM sales_leads WHERE email=@failedRecipient)`)
      .run({ ...notice, owner: owner.kind === "owned" ? owner.leadId : null });
    owner = threadOwner(db, notice.account, notice.threadId);
  }
  if (owner.kind !== "owned") return;
  const recipient = requireLead(db, owner.leadId).email ?? owner.email;
  if (notice.failedRecipient) {
    if (notice.from !== notice.account || notice.failedRecipient !== recipient ||
        !db.prepare(`SELECT 1 FROM sales_messages WHERE account=@account AND threadId=@threadId
          AND providerId=@id AND leadId=@leadId`).get({ ...notice, leadId: owner.leadId })) return;
  } else if (notice.gmailLeadId && notice.kind === "bounce") {
    const failure = notice.gmailFailure;
    const domain = (email: string) => commercialMailAddressKey(email).split("@")[1];
    if (notice.gmailLeadId !== owner.leadId || !failure || failure.recipient !== recipient ||
        failure.account !== notice.account || !/^(mailer-daemon|postmaster)@/.test(notice.from) ||
        domain(notice.from) !== domain(notice.account) ||
        !db.prepare(`SELECT 1 FROM sales_messages WHERE account=@account AND threadId=@threadId
          AND id=@originalId AND leadId=@leadId AND state='sent' AND sentAt<=@receivedAt`)
          .get({ ...notice, originalId: failure.originalId, leadId: owner.leadId })) return;
  } else if (commercialMailAddressKey(notice.from) !== owner.key) return;
  const inserted = db.prepare(`INSERT OR IGNORE INTO sales_mail_notices VALUES (@id,@account,@threadId,@leadId,@receivedAt,@kind)`)
    .run({ ...notice, leadId: owner.leadId });
  if (inserted.changes && notice.kind === "complaint") suppressContact(db, recipient, notice.receivedAt);
}

export function withdrawn(text: string) {
  return /\b(?:unsubscribe|opt[ -]?out|stop (?:emailing|contacting|sending)|(?:do not|don['’]t) (?:contact|email|message)|not interested|remove me|no more emails)\b|^\s*(?:please\s+)?stop[.!\s]*$/im.test(text);
}

export function suppressed(db: Database.Database, email: string) {
  const key = commercialMailAddressKey(email);
  if (db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(key)) return true;
  return key.endsWith("@gmail.com") && db.prepare<[], { email: string }>(
    "SELECT email FROM sales_suppressed WHERE email LIKE '%@gmail.com' OR email LIKE '%@googlemail.com'"
  ).all().some(row => commercialMailAddressKey(row.email) === key);
}

export function recipientAddresses(db: Database.Database, email: string) {
  const key = commercialMailAddressKey(email);
  return db.prepare<[], { email: string }>(`SELECT email FROM sales_leads WHERE email IS NOT NULL
    UNION SELECT "from" AS email FROM sales_inbound`).all()
    .filter(row => commercialMailAddressKey(row.email) === key);
}

export function suppressContact(db: Database.Database, email: string, receivedAt: number) {
  const key = commercialMailAddressKey(email);
  const addresses = new Set([email, key]);
  if (key.endsWith("@gmail.com")) {
    for (const row of recipientAddresses(db, email)) addresses.add(row.email);
  }
  const suppress = db.prepare("INSERT OR IGNORE INTO sales_suppressed VALUES (?,?)");
  const decline = db.prepare("UPDATE sales_leads SET stage='declined' WHERE email=? OR sourceUrl=?");
  for (const address of addresses) {
    suppress.run(address, receivedAt);
    decline.run(address, `mailto:${address}`);
  }
}

export function withdrawPermission(contact: { leadId: string; email: string }) {
  withSales(db => db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM sales_leads WHERE id=? AND email=?").get(contact.leadId, contact.email)) {
      throw new Error("Record unavailable");
    }
    suppressContact(db, contact.email, Date.now());
  }).immediate());
}

export function permissionTiming(requestedAt: unknown, expiry?: unknown) {
  const now = Date.now();
  if (typeof requestedAt !== "number" || !Number.isSafeInteger(requestedAt) || requestedAt <= 0 || requestedAt > now) {
    throw new Error("Record when the buyer gave permission.");
  }
  let expiresAt = requestedAt + 30 * 86_400_000;
  if (expiry !== undefined && expiry !== "") {
    const value = salesDate(expiry, "permission expiry date");
    expiresAt = Math.min(expiresAt, Date.parse(value) + 86_400_000);
  }
  if (expiresAt <= now) throw new Error("The recipient's permission has expired.");
  return { requestedAt, expiresAt };
}
