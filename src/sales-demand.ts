import {ventureCapacity} from "./commerce/venture-capacity.js";
import type Database from "better-sqlite3";

export const demandChannels = ["introductions", "partners", "buyer-requests", "inbound"] as const;
export type DemandChannel = typeof demandChannels[number];
export const auditVersions = ["standard", "small", "focused"] as const;
export type AuditVersion = typeof auditVersions[number];
type Experiment = {
  id: number; hypothesis: string; market: string; channel: DemandChannel;
  startedAt: number; closedAt: number | null; closeReason: string | null; timeLimitMinutes: number;
  serviceId:string|null; automatic: number; automaticStop: number; parentId: number | null; opportunityKey: string | null;
  businessCeilingMills: number;
  offerVersion: AuditVersion;
  lossLimitCents: number; usdRateCents: number | null; fxEvidence: string | null;
};
type Observation = {
  id: string; experimentId: number; kind: "research" | "buyer-request" | "conversation" | "loss";
  leadId: string | null; sourceUrl: string | null; evidence: string; recordedAt: number;
  details: string | null;
};

export function demandStore(db: Database.Database, experimentId?: number, initialize = true) {
  if (experimentId !== undefined && (!Number.isSafeInteger(experimentId) || experimentId < 1)) {
    throw new Error("Invalid experiment scope.");
  }
  function initializeSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demand_experiments (
      id INTEGER PRIMARY KEY, hypothesis TEXT NOT NULL, market TEXT NOT NULL,
      channel TEXT NOT NULL, startedAt INTEGER NOT NULL, closedAt INTEGER,
      closeReason TEXT, timeLimitMinutes INTEGER NOT NULL, businessCeilingMills INTEGER NOT NULL DEFAULT 0,
      offerVersion TEXT NOT NULL DEFAULT 'standard'
    );
    CREATE TABLE IF NOT EXISTS demand_parallel_leads (
      leadId TEXT PRIMARY KEY REFERENCES sales_leads(id),
      experimentId INTEGER NOT NULL REFERENCES demand_experiments(id)
    );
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
  // Replace the fleet-wide singleton atomically. Older callers keep their
  // original manual scope, even when a newer automatic experiment is open.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='demand_manual_open'").get()) {
    db.transaction(() => {
      const columns = db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all();
      for (const [name, definition] of [
        ["automatic", "INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1))"],
        ["parentId", "INTEGER REFERENCES demand_experiments(id)"], ["opportunityKey", "TEXT"],
      ]) {
        if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE demand_experiments ADD COLUMN ${name} ${definition}`);
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS demand_manual_open ON demand_experiments((1)) WHERE closedAt IS NULL AND automatic=0;
        DROP INDEX IF EXISTS demand_one_active;
        CREATE UNIQUE INDEX IF NOT EXISTS demand_opportunity ON demand_experiments(opportunityKey);
        CREATE INDEX IF NOT EXISTS demand_open ON demand_experiments(closedAt);
        CREATE INDEX IF NOT EXISTS demand_manual ON demand_experiments(automatic,id);
        CREATE INDEX IF NOT EXISTS demand_quote_owner ON demand_quotes(experimentId);
        CREATE INDEX IF NOT EXISTS demand_observation_owner ON demand_observations(experimentId,recordedAt);
        CREATE INDEX IF NOT EXISTS demand_time_owner ON demand_time(experimentId);
        CREATE INDEX IF NOT EXISTS demand_lead_owner ON demand_parallel_leads(experimentId);
      `);
    }).immediate();
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all().some(column => column.name === "businessCeilingMills")) {
    db.exec("ALTER TABLE demand_experiments ADD COLUMN businessCeilingMills INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all().some(column => column.name === "offerVersion")) {
    db.exec("ALTER TABLE demand_experiments ADD COLUMN offerVersion TEXT NOT NULL DEFAULT 'standard'");
  }
  const experimentColumns = db.prepare<[], { name: string }>("PRAGMA table_info(demand_experiments)").all();
  for (const [name, definition] of [
    ["automaticStop", "INTEGER NOT NULL DEFAULT 0"], ["serviceId","TEXT"],
    ["lossLimitCents", "INTEGER NOT NULL DEFAULT 0"], ["usdRateCents", "INTEGER"], ["fxEvidence", "TEXT"],
  ]) {
    if (!experimentColumns.some(column => column.name === name)) db.exec(`ALTER TABLE demand_experiments ADD COLUMN ${name} ${definition}`);
  }
  // The manual service-only template carries permissions and never
  // occupies a business slot. Manual audit tests still count as ventures.
  const capacity=ventureCapacity();
  const capacityTrigger=db.prepare<[],{sql:string}>(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='demand_capacity_v3'").get();
  // Replace the old fixed limit and update the trigger if the configured
  // capacity changes. The count and insert remain protected by SQLite.
  if (!capacityTrigger?.sql.includes("'The "+capacity+" active demand test limit was reached.'")) {
    db.transaction(()=>db.exec(`
      DROP TRIGGER IF EXISTS demand_capacity;
      DROP TRIGGER IF EXISTS demand_capacity_v2;
      DROP TRIGGER IF EXISTS demand_capacity_v3;
      CREATE TRIGGER demand_capacity_v3 BEFORE INSERT ON demand_experiments
        WHEN NEW.closedAt IS NULL AND (NEW.automatic=1 OR NEW.serviceId IS NOT 'service-template')
        AND (SELECT COUNT(*) FROM demand_experiments WHERE closedAt IS NULL
          AND (automatic=1 OR serviceId IS NOT 'service-template'))>= ${capacity}
        BEGIN SELECT RAISE(ABORT,'The ${capacity} active demand test limit was reached.'); END;
    `)).immediate();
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

  }
  if (initialize) initializeSchema();
  else {
    const columns = new Set(db.prepare<[], {name:string}>("PRAGMA table_info(demand_experiments)").all().map(c=>c.name));
    if (!["automatic","automaticStop","parentId","serviceId","offerVersion","businessCeilingMills","lossLimitCents","fxEvidence"]
      .every(column=>columns.has(column)) ||
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_job_links'").get())
      throw new Error("Demand history needs a storage upgrade before it can be reviewed.");
  }
  const organization = (leadId: string) => db.prepare<[string], { organizationId: string }>(
    "SELECT organizationId FROM demand_organizations WHERE leadId=?").get(leadId)?.organizationId ?? leadId;
  // Automatic expiry, reach and effort limits stop that individual trial.
  // Only the latest manual template may supply new zero-budget scopes.
  // Older closed rows lack proof of an automatic stop and stay withdrawn.
  const template = db.prepare<[], Experiment>(
    "SELECT * FROM demand_experiments WHERE automatic=0 AND id>0 ORDER BY id DESC LIMIT 1");
  function parallelTemplate(now = Date.now()) {
    const parent = template.get();
    if (!parent || !Number.isSafeInteger(now) || parent.startedAt > now ||
        ((parent.closedAt !== null || parent.closeReason !== null) && !parent.automaticStop) ||
        !demandChannels.includes(parent.channel) || !auditVersions.includes(parent.offerVersion) ||
        parent.timeLimitMinutes < 1 || parent.timeLimitMinutes > 360) return undefined;
    return parent;
  }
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
    const conversations = db.prepare<[number], { count: number }>(`
      SELECT COUNT(DISTINCT COALESCE(a.organizationId,o.leadId)) AS count FROM demand_observations o
      LEFT JOIN demand_organizations a ON a.leadId=o.leadId WHERE o.experimentId=? AND o.kind='conversation'`).get(test.id)?.count ?? 0;
    const minutes = db.prepare<[number], { total: number }>(
      "SELECT COALESCE(SUM(minutes),0) AS total FROM demand_time WHERE experimentId=?").get(test.id)?.total ?? 0;
    const offers = counts?.offers ?? 0, accepted = counts?.accepted ?? 0;
    const blocker = test.closeReason ?? (test.automatic && parallelTemplate(now)?.id !== test.parentId
      ? "The parent experiment was withdrawn or superseded."
      : test.closedAt !== null ? "Demand test closed." : test.automatic && test.automaticStop ? "Public demand is no longer confirmed." : offers >= 10 && accepted === 0 ? "Ten qualified offers received no acceptance."
      : now >= test.startedAt + 14 * 86_400_000 ? "The 14-day discovery test ended."
      : minutes >= test.timeLimitMinutes ? "The approved acquisition time limit was reached." : null);
    return { ...test, offers, accepted, pending: counts?.pending ?? 0, expired: counts?.expired ?? 0, minutes, observations, blocker, conversations };
  };
  const current = (now = Date.now()) => {
    const test = experimentId === undefined
      ? db.prepare<[], Experiment>("SELECT * FROM demand_experiments WHERE automatic=0 ORDER BY id DESC LIMIT 1").get()
      : db.prepare<[number], Experiment>("SELECT * FROM demand_experiments WHERE id=?").get(experimentId);
    return test ? summary(test, now) : null;
  };
  function requireOwner(test: Experiment, leadId: string | null) {
    if (leadId === null) return;
    const assigned = db.prepare<[string], {experimentId:number}>(
      "SELECT experimentId FROM demand_parallel_leads WHERE leadId=?").get(leadId);
    if (assigned ? assigned.experimentId !== test.id : test.automatic) throw new Error("The lead belongs to another experiment.");
  }
  function requireActive() {
    const test = current();
    if (!test || test.blocker) throw new Error(test?.blocker ?? "Approve a demand test before starting acquisition.");
    return test;
  }
  function closeIfBlocked() {
    const test = current();
    if (test?.blocker && test.closedAt === null) {
      db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=?,automaticStop=1 WHERE id=? AND closedAt IS NULL")
        .run(Date.now(), test.blocker, test.id);
    }
  }
  function parallelStatements() {
    return {
      lookup: db.prepare<[string], Experiment>("SELECT * FROM demand_experiments WHERE opportunityKey=?"),
      insert: db.prepare(`INSERT INTO demand_experiments
        (automatic,parentId,opportunityKey,hypothesis,market,channel,offerVersion,startedAt,timeLimitMinutes,
          businessCeilingMills,lossLimitCents) VALUES (1,?,?,?,?,?,?,?,?,0,0)`),
    };
  }
  let statements: ReturnType<typeof parallelStatements> | undefined;
  function startParallel(input: { parentId:number; opportunityKey:string; hypothesis:string; market:string; now:number }):number {
    const { parentId, opportunityKey, hypothesis, market, now } = input;
    if (!Number.isSafeInteger(parentId) || parentId < 1 || !Number.isSafeInteger(now) || now <= 0 ||
        !opportunityKey.trim() || opportunityKey.length > 200 || !hypothesis.trim() || hypothesis.length > 500 ||
        !market.trim() || market.length > 80) throw new Error("Invalid parallel experiment.");
    const admit = () => {
      const { lookup, insert } = statements ??= parallelStatements();
      const existing = lookup.get(opportunityKey);
      if (existing) {
        if (existing.parentId !== parentId || existing.hypothesis !== hypothesis || existing.market !== market) {
          throw new Error("A different experiment already uses that opportunity key.");
        }
        return existing.id;
      }
      const parent = parallelTemplate(now);
      if (!parent || parent.id !== parentId) throw new Error("A valid approved parent scope is required.");
      const result = insert
        .run(parentId, opportunityKey, hypothesis, market, parent.channel, parent.offerVersion, now, parent.timeLimitMinutes);
      return Number(result.lastInsertRowid);
    };
    return db.inTransaction ? admit() : db.transaction(admit).immediate();
  }
  return {
    current, requireActive, organization, closeIfBlocked,
    history: (parallel = false) => db.prepare<[number|null, number, number|null], Experiment>(
      "SELECT * FROM demand_experiments WHERE (? IS NULL AND (automatic=0 OR ?)) OR id=? ORDER BY id DESC LIMIT 20")
      .all(experimentId ?? null, +parallel, experimentId ?? null)
      .map(test => summary(test, Date.now())),
    startParallel, parallelTemplate,
    start(input: { serviceOnly?:boolean; hypothesis: string; market: string; channel: DemandChannel; timeLimitMinutes: number; businessCeilingMills: number;
      offerVersion: AuditVersion; lossLimitCents: number; usdRateCents: number | null; fxEvidence: string | null }) {
      if (experimentId !== undefined) throw new Error("Start manual tests from the main sales scope.");
      const prior = current();
      if (prior && (!prior.blocker || prior.hypothesis === input.hypothesis && prior.channel === input.channel && prior.market === input.market &&
          prior.offerVersion === input.offerVersion)) {
        throw new Error("Close the current test and approve a changed hypothesis.");
      }
      if (prior && prior.closedAt === null) db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=? WHERE id=?")
        .run(Date.now(), prior.blocker, prior.id);
      db.prepare(`INSERT INTO demand_experiments
        (hypothesis,market,channel,startedAt,timeLimitMinutes,businessCeilingMills,offerVersion,lossLimitCents,usdRateCents,fxEvidence,serviceId)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(input.hypothesis, input.market, input.channel, Date.now(), input.timeLimitMinutes, input.businessCeilingMills,
          input.offerVersion, input.lossLimitCents, input.usdRateCents, input.fxEvidence, input.serviceOnly?"service-template":null);
      return current();
    },
    close(reason: string) {
      const test = current();
      if (!test || (test.closedAt !== null && !test.automaticStop)) throw new Error("There is no open demand test.");
      db.prepare("UPDATE demand_experiments SET closedAt=COALESCE(closedAt,?),closeReason=?,automaticStop=0 WHERE id=?")
        .run(Date.now(), reason, test.id);
      return current();
    },
    observe(input: Omit<Observation, "experimentId" | "recordedAt" | "details"> & { details?: string }) {
      const test = requireActive();
      requireOwner(test, input.leadId);
      if (db.prepare("SELECT 1 FROM demand_observations WHERE id=? AND experimentId<>?").get(input.id,test.id)) {
        throw new Error("Observation belongs to another experiment.");
      }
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
    organizationSuppressed(leadId: string) {
      return Boolean(db.prepare<[string]>(`SELECT 1 FROM sales_leads l
        LEFT JOIN demand_organizations a ON a.leadId=l.id JOIN sales_suppressed s ON s.email=l.email
        WHERE COALESCE(a.organizationId,l.id)=? LIMIT 1`).get(organization(leadId)));
    },
    quote(messageId: string, leadId: string, amountCents: number, scope: string, expiresAt: number) {
      const test = requireActive();
      requireOwner(test, leadId);
      if (!db.prepare("SELECT 1 FROM sales_messages WHERE id=? AND leadId=?").get(messageId,leadId)) {
        throw new Error("Message belongs to another lead.");
      }
      if (!db.prepare("SELECT 1 FROM demand_observations WHERE experimentId=? AND leadId=? AND kind='conversation'").get(test.id, leadId)) {
        throw new Error("Record the buyer's recent problem and purchase context before counting a qualified quote.");
      }
      const identity = organization(leadId);
      if (db.prepare("SELECT 1 FROM demand_quotes WHERE messageId=? AND experimentId<>?").get(messageId,test.id)) {
        throw new Error("Quote belongs to another experiment.");
      }
      db.prepare("INSERT OR IGNORE INTO demand_quotes (messageId,experimentId,organizationId,amountCents,scope,expiresAt) VALUES (?,?,?,?,?,?)")
        .run(messageId, test.id, identity, amountCents, scope, expiresAt);
    },
    linkOrder(orderId: string, leadId: string, receivedAt: number, terms: {
      amountCents: number; scope: string; currency: "AUD" | "USD"; version: AuditVersion;
    }) {
      const quote = db.prepare<[string, number, number|null, number|null], {
        messageId: string; amountCents: number; scope: string; expiresAt: number | null;
        quoteCurrency: string | null; quoteVersion: string | null;
      }>(`
        SELECT q.messageId,q.amountCents,q.scope,q.expiresAt,m.quoteCurrency,m.quoteVersion
        FROM demand_quotes q JOIN sales_messages m ON m.id=q.messageId
        WHERE m.leadId=? AND m.state='sent' AND m.sentAt<=?
        AND (? IS NULL OR q.experimentId=?)
        AND NOT EXISTS(SELECT 1 FROM demand_order_links l WHERE l.messageId=q.messageId)
        ORDER BY m.sentAt DESC LIMIT 1`).get(leadId, receivedAt, experimentId ?? null, experimentId ?? null);
      if (!quote) return false;
      if (quote.expiresAt !== null && receivedAt > quote.expiresAt) throw new Error("The quote expired before the buyer's reply. Approve a fresh offer.");
      const matches = quote.quoteCurrency !== null && quote.quoteVersion !== null
        ? quote.quoteCurrency === terms.currency && quote.quoteVersion === terms.version
        : quote.scope === terms.scope;
      if (quote.amountCents !== terms.amountCents || !matches) throw new Error("The accepted invoice must match the attributed quote.");
      db.prepare("INSERT INTO demand_order_links VALUES (?,?)").run(orderId, quote.messageId);
      return true;
    },
    orderAttribution: () => db.prepare<[number|null,number|null], { orderId: string; experimentId: number; organizationId: string }>(`
      SELECT l.orderId,q.experimentId,q.organizationId FROM demand_order_links l
      JOIN demand_quotes q ON q.messageId=l.messageId WHERE ? IS NULL OR q.experimentId=?`).all(experimentId ?? null, experimentId ?? null),
    linkJob(jobId: string, leadId: string | null) {
      const test = current();
      if (!test || test.blocker) return;
      requireOwner(test, leadId);
      db.prepare("INSERT OR IGNORE INTO demand_job_links VALUES (?,?,?)").run(jobId, test.id, leadId);
      if (!db.prepare("SELECT 1 FROM demand_job_links WHERE jobId=? AND experimentId=? AND leadId IS ?").get(jobId,test.id,leadId)) {
        throw new Error("Job already belongs to another experiment or lead.");
      }
    },
    jobAttribution: () => db.prepare<[number|null,number|null], { jobId: string; experimentId: number; leadId: string | null }>(
      "SELECT * FROM demand_job_links WHERE ? IS NULL OR experimentId=?").all(experimentId ?? null, experimentId ?? null),
  };
}
