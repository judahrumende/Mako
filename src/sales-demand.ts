import type Database from "better-sqlite3";
import { replyAnchoredToQuote } from "./sales-agreement.js";

export const demandChannels = ["introductions", "partners", "buyer-requests", "inbound"] as const;
export type DemandChannel = typeof demandChannels[number];
export const auditVersions = ["standard", "small", "focused"] as const;
export type AuditVersion = typeof auditVersions[number];
type Experiment = {
  id: number; hypothesis: string; market: string; channel: DemandChannel;
  startedAt: number; closedAt: number | null; closeReason: string | null; timeLimitMinutes: number;
  businessCeilingMills: number; businessMode: "free" | "paid" | null;
  offerVersion: AuditVersion;
  lossLimitCents: number; usdRateCents: number | null; fxEvidence: string | null;
};
type Observation = {
  id: string; experimentId: number; kind: "research" | "buyer-request" | "conversation" | "loss";
  leadId: string | null; sourceUrl: string | null; evidence: string; recordedAt: number;
  details: string | null;
};

export function demandStore(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demand_experiments (
      id INTEGER PRIMARY KEY, hypothesis TEXT NOT NULL, market TEXT NOT NULL,
      channel TEXT NOT NULL, startedAt INTEGER NOT NULL, closedAt INTEGER,
      closeReason TEXT, timeLimitMinutes INTEGER NOT NULL, businessCeilingMills INTEGER NOT NULL DEFAULT 0,
      offerVersion TEXT NOT NULL DEFAULT 'standard', businessMode TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS demand_one_active ON demand_experiments((1)) WHERE closedAt IS NULL;
    CREATE TABLE IF NOT EXISTS demand_observations (
      id TEXT PRIMARY KEY, experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
      kind TEXT NOT NULL, leadId TEXT REFERENCES sales_leads(id), sourceUrl TEXT,
      evidence TEXT NOT NULL, recordedAt INTEGER NOT NULL, details TEXT
    );
    CREATE TABLE IF NOT EXISTS demand_quotes (
      messageId TEXT PRIMARY KEY REFERENCES sales_messages(id),
      experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
      organizationId TEXT NOT NULL, amountCents INTEGER NOT NULL, scope TEXT NOT NULL, expiresAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS demand_order_links (
      orderId TEXT PRIMARY KEY REFERENCES sales_orders(orderId),
      messageId TEXT NOT NULL REFERENCES demand_quotes(messageId)
    );
    CREATE TABLE IF NOT EXISTS demand_time (
      id TEXT PRIMARY KEY, experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
      minutes INTEGER NOT NULL, evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS demand_organizations (
      leadId TEXT PRIMARY KEY REFERENCES sales_leads(id),
      organizationId TEXT NOT NULL, evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS demand_job_links (
      jobId TEXT PRIMARY KEY, experimentId INTEGER NOT NULL REFERENCES demand_experiments(id), leadId TEXT REFERENCES sales_leads(id)
    );
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all().some(column => column.name === "businessCeilingMills")) {
    db.exec("ALTER TABLE demand_experiments ADD COLUMN businessCeilingMills INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all().some(column => column.name === "offerVersion")) {
    db.exec("ALTER TABLE demand_experiments ADD COLUMN offerVersion TEXT NOT NULL DEFAULT 'standard'");
  }
  const experimentColumns = db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all();
  if (!experimentColumns.some(column => column.name === "businessMode")) {
    db.exec("ALTER TABLE demand_experiments ADD COLUMN businessMode TEXT");
  }
  for (const [name, definition] of [
    ["lossLimitCents", "INTEGER NOT NULL DEFAULT 0"], ["usdRateCents", "INTEGER"], ["fxEvidence", "TEXT"],
  ]) {
    if (!experimentColumns.some(column => column.name === name)) db.exec(`ALTER TABLE demand_experiments ADD COLUMN ${name} ${definition}`);
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_observations)").all().some(column => column.name === "details")) {
    db.exec("ALTER TABLE demand_observations ADD COLUMN details TEXT");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_quotes)").all().some(column => column.name === "expiresAt")) {
    db.exec("ALTER TABLE demand_quotes ADD COLUMN expiresAt INTEGER");
  }
  const legacy = db.prepare<[], { startedAt: number; hypothesis: string }>(
    "SELECT startedAt,hypothesis FROM sales_demand_test WHERE id=1").get();
  if (legacy) db.prepare(`INSERT OR IGNORE INTO demand_experiments
    (id,hypothesis,market,channel,startedAt,closedAt,closeReason,timeLimitMinutes)
    VALUES (0,?,'Unknown','introductions',?,?,?,360)`)
    .run(legacy.hypothesis, legacy.startedAt, Date.now(), "Legacy test: quote attribution unavailable. Approve a new test.");

  return demandOperations(db);
}

export function demandReads(db: Database.Database) {
  const organization = (leadId: string) => db.prepare<[string], { organizationId: string }>(
    "SELECT organizationId FROM demand_organizations WHERE leadId=?").get(leadId)?.organizationId ?? leadId;
  const summary = (test: Experiment, now: number) => {
    const counts = db.prepare<[number, number, number], { offers: number; accepted: number; pending: number; expired: number }>(`
      SELECT COUNT(DISTINCT CASE WHEN m.state='sent' THEN q.organizationId END) AS offers,
        COUNT(DISTINCT CASE WHEN o.orderId IS NOT NULL THEN q.organizationId END) AS accepted,
        COUNT(DISTINCT CASE WHEN m.state='sent' AND o.orderId IS NULL AND (q.expiresAt IS NULL OR q.expiresAt>=?) THEN q.organizationId END) AS pending,
        COUNT(DISTINCT CASE WHEN m.state='sent' AND o.orderId IS NULL AND q.expiresAt<? THEN q.organizationId END) AS expired
      FROM demand_quotes q JOIN sales_messages m ON m.id=q.messageId
      LEFT JOIN demand_order_links l ON l.messageId=q.messageId
      LEFT JOIN sales_orders o ON o.orderId=l.orderId WHERE q.experimentId=?`).get(now, now, test.id);
    const observations = db.prepare<[number], Observation>(
      "SELECT * FROM demand_observations WHERE experimentId=? ORDER BY recordedAt DESC, rowid DESC LIMIT 100").all(test.id);
    const observationCounts = Object.fromEntries(db.prepare<[number], { kind: Observation["kind"]; count: number }>(
      "SELECT kind, COUNT(*) AS count FROM demand_observations WHERE experimentId=? GROUP BY kind").all(test.id)
      .map(row => [row.kind, row.count]));
    const funnel = db.prepare<[number, number, number, number, number], {
      discoveredOrganizations: number; permissionedOrganizations: number; respondedOrganizations: number;
    }>(`
      WITH cohort AS (
        SELECT DISTINCT d.leadId, COALESCE(a.organizationId,d.leadId) AS organizationId
        FROM demand_observations d
        LEFT JOIN demand_organizations a ON a.leadId=d.leadId
        WHERE d.experimentId=? AND d.leadId IS NOT NULL
      )
      SELECT
        (SELECT COUNT(DISTINCT c.organizationId) FROM cohort c JOIN demand_observations d ON d.leadId=c.leadId
          WHERE d.experimentId=? AND d.kind IN ('research','buyer-request')) AS discoveredOrganizations,
        (SELECT COUNT(DISTINCT c.organizationId) FROM cohort c JOIN sales_messages m ON m.leadId=c.leadId
          JOIN demand_quotes q ON q.messageId=m.id AND q.experimentId=?
          JOIN sales_response_permissions p ON p.messageId=m.id
          WHERE m.state='sent' AND m.kind='quote' AND m.orderId IS NULL AND p.purpose='quote'
            AND m.sentAt BETWEEN ? AND ? AND p.requestedAt<=m.sentAt AND p.expiresAt>m.sentAt)
          AS permissionedOrganizations,
        0 AS respondedOrganizations
    `).get(test.id, test.id, test.id, test.startedAt, now);
    const anchoredReplies = db.prepare<[number, number, number, number], { organizationId: string; replyId: string; quoteId: string }>(`
      WITH cohort AS (
        SELECT DISTINCT d.leadId, COALESCE(a.organizationId,d.leadId) AS organizationId
        FROM demand_observations d LEFT JOIN demand_organizations a ON a.leadId=d.leadId
        WHERE d.experimentId=? AND d.leadId IS NOT NULL
      )
      SELECT DISTINCT c.organizationId,r.id AS replyId,q.messageId AS quoteId FROM cohort c
      JOIN sales_replies r ON r.leadId=c.leadId
      JOIN sales_reply_quotes l ON l.replyId=r.id
      JOIN demand_quotes q ON q.messageId=l.quoteId AND q.experimentId=?
      JOIN sales_messages m ON m.id=q.messageId AND m.leadId=r.leadId
      JOIN sales_response_permissions p ON p.messageId=m.id
      WHERE m.kind='quote' AND m.orderId IS NULL AND m.state='sent' AND p.purpose='quote'
        AND lower(p.recipient)=lower(r."from") AND p.sender=m.account AND m.sentAt<=r.receivedAt
        AND r.receivedAt BETWEEN ? AND ?
    `).all(test.id, test.id, test.startedAt, now);
    const respondedOrganizations = new Set(anchoredReplies
      .filter(reply => replyAnchoredToQuote(db, reply.replyId, reply.quoteId))
      .map(reply => reply.organizationId)).size;
    const conversations = db.prepare<[number], { count: number }>(`
      SELECT COUNT(DISTINCT COALESCE(a.organizationId,o.leadId)) AS count FROM demand_observations o
      LEFT JOIN demand_organizations a ON a.leadId=o.leadId WHERE o.experimentId=? AND o.kind='conversation'`).get(test.id)?.count ?? 0;
    const minutes = db.prepare<[number], { total: number }>(
      "SELECT COALESCE(SUM(minutes),0) AS total FROM demand_time WHERE experimentId=?").get(test.id)?.total ?? 0;
    const offers = counts?.offers ?? 0, accepted = counts?.accepted ?? 0;
    const blocker = test.closeReason ?? (offers >= 10 && accepted === 0 ? "Ten qualified offers received no acceptance."
      : now >= test.startedAt + 14 * 86_400_000 ? "The 14-day discovery test ended."
      : minutes >= test.timeLimitMinutes ? "The approved acquisition time limit was reached." : null);
    return { ...test, offers, accepted, pending: counts?.pending ?? 0, expired: counts?.expired ?? 0, minutes,
      observations, observationCounts, funnel: { ...funnel, respondedOrganizations }, blocker, conversations };
  };
  const current = (now = Date.now()) => {
    const test = db.prepare<[], Experiment>("SELECT * FROM demand_experiments ORDER BY id DESC LIMIT 1").get();
    return test ? summary(test, now) : null;
  };
  function organizationSuppressed(leadId: string) {
    return Boolean(db.prepare<[string]>(`SELECT 1 FROM sales_leads l
      LEFT JOIN demand_organizations a ON a.leadId=l.id
      LEFT JOIN sales_inbound i ON i.leadId=l.id
      JOIN sales_suppressed s ON s.email=l.email OR s.email=i."from"
      WHERE COALESCE(a.organizationId,l.id)=? LIMIT 1`).get(organization(leadId)));
  }
  function hasConversation(experimentId: number, leadId: string) {
    return Boolean(db.prepare("SELECT 1 FROM demand_observations WHERE experimentId=? AND leadId=? AND kind='conversation'").get(experimentId, leadId));
  }
  function reviewAllowed(leadId: string | null) {
    return leadId === null || Boolean(db.prepare("SELECT 1 FROM sales_leads WHERE id=? AND stage!='declined'").get(leadId)) &&
      !organizationSuppressed(leadId);
  }
  function reviewEvidence(jobId: string, experimentId: number, observationId: string) {
    const link = db.prepare<[string, number], { leadId: string | null }>(
      "SELECT leadId FROM demand_job_links WHERE jobId=? AND experimentId=?").get(jobId, experimentId);
    if (!link || !reviewAllowed(link.leadId)) return;
    if (observationId === "acceptance" && link.leadId === null) return { kind: "acceptance", evidence: "", source: null };
    return db.prepare<[string, number, string | null], Pick<Observation, "kind" | "evidence"> & { source: string | null }>(
      "SELECT kind,evidence,COALESCE(leadId,sourceUrl) AS source FROM demand_observations WHERE id=? AND experimentId=? AND leadId IS ?")
      .get(observationId, experimentId, link.leadId);
  }
  return { current, organization, organizationSuppressed, summary, hasConversation, reviewAllowed, reviewEvidence };
}

function demandOperations(db: Database.Database) {
  const { current, organization, organizationSuppressed, summary, hasConversation } = demandReads(db);
  function requireActive() {
    const test = current();
    if (!test || test.blocker) throw new Error(test?.blocker ?? "Approve a demand test before starting acquisition.");
    return test;
  }
  function closeIfBlocked() {
    const test = current();
    if (test?.blocker && test.closedAt === null) {
      db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=? WHERE id=?")
        .run(Date.now(), test.blocker, test.id);
    }
  }
  return {
    current, requireActive, organization, closeIfBlocked,
    history: () => db.prepare<[], Experiment>("SELECT * FROM demand_experiments ORDER BY id DESC LIMIT 20").all()
      .map(test => summary(test, Date.now())),
    start(input: { hypothesis: string; market: string; channel: DemandChannel; timeLimitMinutes: number; businessCeilingMills: number;
      businessMode: "free" | "paid";
      offerVersion: AuditVersion; lossLimitCents: number; usdRateCents: number | null; fxEvidence: string | null }) {
      const prior = current();
      if (prior && (!prior.blocker || prior.hypothesis === input.hypothesis && prior.channel === input.channel && prior.market === input.market &&
          prior.offerVersion === input.offerVersion)) {
        throw new Error("Close the current test and approve a changed hypothesis.");
      }
      if (prior && prior.closedAt === null) db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=? WHERE id=?")
        .run(Date.now(), prior.blocker, prior.id);
      db.prepare(`INSERT INTO demand_experiments
        (hypothesis,market,channel,startedAt,timeLimitMinutes,businessCeilingMills,businessMode,offerVersion,lossLimitCents,usdRateCents,fxEvidence)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(input.hypothesis, input.market, input.channel, Date.now(), input.timeLimitMinutes, input.businessCeilingMills,
          input.businessMode, input.offerVersion, input.lossLimitCents, input.usdRateCents, input.fxEvidence);
      return current();
    },
    close(reason: string) {
      const test = current();
      if (!test || test.closedAt !== null) throw new Error("There is no open demand test.");
      db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=? WHERE id=?").run(Date.now(), test.blocker ?? reason, test.id);
      return current();
    },
    observe(input: Omit<Observation, "experimentId" | "recordedAt" | "details"> & { details?: string }) {
      const test = requireActive();
      db.prepare(`INSERT OR IGNORE INTO demand_observations (id,experimentId,kind,leadId,sourceUrl,evidence,recordedAt,details) VALUES (?,?,?,?,?,?,?,?)`)
        .run(input.id, test.id, input.kind, input.leadId, input.sourceUrl, input.evidence, Date.now(), input.details ?? null);
      return current();
    },
    recordTime(id: string, minutes: number, evidence: string) {
      const test = current();
      if (!test) throw new Error("Choose a demand test.");
      db.prepare("INSERT OR IGNORE INTO demand_time VALUES (?,?,?,?)").run(id, test.id, minutes, evidence);
      const saved = db.prepare<[string], { experimentId: number; minutes: number; evidence: string }>("SELECT * FROM demand_time WHERE id=?").get(id);
      if (!saved || saved.experimentId !== test.id || saved.minutes !== minutes || saved.evidence !== evidence) {
        throw new Error("This time record already has different evidence.");
      }
      closeIfBlocked();
      return current();
    },
    linkOrganization(leadId: string, organizationId: string, evidence: string) {
      const prior = organization(leadId);
      if (prior === organizationId) return;
      if (db.prepare("SELECT 1 FROM demand_quotes WHERE organizationId=?").get(prior)) {
        throw new Error("This lead already has an attributed quote. Review its original identity.");
      }
      db.prepare("UPDATE demand_organizations SET organizationId=? WHERE organizationId=?").run(organizationId, prior);
      db.prepare("INSERT INTO demand_organizations VALUES (?,?,?) ON CONFLICT(leadId) DO UPDATE SET organizationId=excluded.organizationId,evidence=excluded.evidence")
        .run(leadId, organizationId, evidence);
      if (prior !== leadId) db.prepare("INSERT OR IGNORE INTO demand_organizations VALUES (?,?,?)").run(prior, organizationId, evidence);
    },
    organizationSuppressed,
    quote(messageId: string, leadId: string, amountCents: number, scope: string, expiresAt: number) {
      const test = requireActive();
      if (!hasConversation(test.id, leadId)) {
        throw new Error("Record the buyer's recent problem and purchase context before counting a qualified quote.");
      }
      const identity = organization(leadId);
      db.prepare("INSERT OR IGNORE INTO demand_quotes (messageId,experimentId,organizationId,amountCents,scope,expiresAt) VALUES (?,?,?,?,?,?)")
        .run(messageId, test.id, identity, amountCents, scope, expiresAt);
    },
    linkOrder(orderId: string, leadId: string, receivedAt: number, terms: {
      quoteId: string; amountCents: number; scope: string; currency: "AUD" | "USD"; version: AuditVersion;
    }) {
      const quote = db.prepare<[string, number, string], {
        messageId: string; amountCents: number; scope: string; expiresAt: number | null;
        quoteCurrency: string | null; quoteVersion: string | null;
      }>(`
        SELECT q.messageId,q.amountCents,q.scope,q.expiresAt,m.quoteCurrency,m.quoteVersion
        FROM demand_quotes q JOIN sales_messages m ON m.id=q.messageId
        WHERE m.leadId=? AND m.state='sent' AND m.sentAt<=?
        AND q.messageId=?`).get(leadId, receivedAt, terms.quoteId);
      if (!quote) return false;
      if (quote.expiresAt !== null && receivedAt > quote.expiresAt) throw new Error("The quote expired before the buyer's reply. Approve a fresh offer.");
      const matches = quote.quoteCurrency !== null && quote.quoteVersion !== null
        ? quote.quoteCurrency === terms.currency && quote.quoteVersion === terms.version
        : quote.scope === terms.scope;
      if (quote.amountCents !== terms.amountCents || !matches) throw new Error("The accepted invoice must match the attributed quote.");
      db.prepare("INSERT INTO demand_order_links VALUES (?,?)").run(orderId, quote.messageId);
      return true;
    },
    orderAttribution: () => db.prepare<[], { orderId: string; experimentId: number; organizationId: string }>(`
      SELECT l.orderId,q.experimentId,q.organizationId FROM demand_order_links l
      JOIN demand_quotes q ON q.messageId=l.messageId`).all(),
    linkJob(jobId: string, leadId: string | null) {
      const test = current();
      if (test && !test.blocker) db.prepare("INSERT OR IGNORE INTO demand_job_links VALUES (?,?,?)").run(jobId, test.id, leadId);
    },
    jobAttribution: () => db.prepare<[], { jobId: string; experimentId: number; leadId: string | null }>("SELECT * FROM demand_job_links").all(),
  };
}
