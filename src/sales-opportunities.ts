import { demandStore } from "./sales-demand.js";
import { withSales, type Inbound } from "./sales-store.js";

const reviews = {
  inbound: {
    nextAction: "review-enquiry", estimatedReviewMinutes: 10,
    uncertainty: "Check what the sender requested and whether the files match the offer.",
  },
  "referral-signal": {
    nextAction: "check-opt-in", estimatedReviewMinutes: 15,
    uncertainty: "A referral mention is not direct buyer opt-in. Verify who requested a response.",
  },
  "buyer-request": {
    nextAction: "review-route", estimatedReviewMinutes: 10,
    uncertainty: "Confirm eligibility and current permission through the specified response route.",
  },
  "public-research": {
    nextAction: "verify-request", estimatedReviewMinutes: 20,
    uncertainty: "Unverified search evidence. Check the original request, scope and deadline.",
  },
} as const;

type Candidate = {
  kind: keyof typeof reviews;
  source: string;
  evidenceId: string;
  observedAt: number;
  leadId: string | null;
  fit: "supported" | "possible" | "unknown";
};

function priority(candidate: Candidate) {
  if (candidate.fit === "supported") return 0;
  if (candidate.fit === "possible") return 1;
  return candidate.kind === "public-research" ? 3 : 2;
}

function organizationKey(source: string) {
  if (!source.startsWith("mailto:")) return new URL(source).hostname.replace(/^www\./, "");
  const email = source.slice(7);
  const domain = email.split("@")[1];
  return /^(gmail|googlemail|outlook|yahoo|hotmail|icloud)\.com$/.test(domain) ? email : domain;
}

export function salesOpportunities() {
  return withSales(db => db.transaction(() => {
    const demand = demandStore(db);
    const test = demand.current();
    if (!test || test.blocker) return [];
    const candidates = test.channel !== "buyer-requests" ? [] : db.prepare<[number, string], Candidate>(`
      WITH sources AS (
        SELECT *, row_number() OVER (
          PARTITION BY sourceUrl ORDER BY kind='buyer-request' DESC, recordedAt DESC, rowid DESC
        ) AS position
        FROM demand_observations WHERE experimentId=? AND sourceUrl IS NOT NULL AND
          (kind='buyer-request' OR (kind='research' AND json_extract(details,'$.verified')=0))
      )
      SELECT CASE WHEN kind='research' THEN 'public-research' ELSE kind END AS kind,
        sources.id AS evidenceId, COALESCE(leadId,l.id) AS leadId, sources.sourceUrl AS source, recordedAt AS observedAt,
        CASE WHEN kind='buyer-request' THEN json_extract(details,'$.fit') ELSE 'unknown' END AS fit
      FROM sources LEFT JOIN sales_leads l ON l.sourceUrl=sources.sourceUrl
      WHERE position=1 AND (
        kind='research' OR (json_extract(details,'$.fit') IN ('supported','unknown')
          AND COALESCE(json_extract(details,'$.deadline'),'9999-12-31')>=?)
      )`).all(test.id, new Date().toISOString().slice(0, 10));
    const enquiries = test.channel === "buyer-requests" ? [] : db.prepare<[number], Inbound & { leadId: string }>(`
      WITH recent AS (
        SELECT i.*, row_number() OVER (PARTITION BY i.leadId ORDER BY i.receivedAt DESC, i.rowid DESC) AS position
        FROM sales_inbound i JOIN sales_leads l ON l.id=i.leadId
        WHERE l.stage='found' AND i.receivedAt>=?
      ) SELECT * FROM recent WHERE position=1`).all(test.startedAt);
    for (const enquiry of enquiries) {
      const text = `${enquiry.subject} ${enquiry.text}`;
      const referral = /\b(referral|referred|introducing)\b/i.test(text);
      if (test.channel !== "inbound" && !referral) continue;
      candidates.push({
        kind: referral ? "referral-signal" : "inbound",
        source: `mailto:${enquiry.from}`, observedAt: enquiry.receivedAt,
        evidenceId: enquiry.id, leadId: enquiry.leadId,
        fit: /\b(supplier audit|price lists?|supplier (?:prices?|exports?))\b/i.test(text) ? "possible" : "unknown",
      });
    }
    if (!candidates.length) return [];
    const contacts = db.prepare<[], { id: string; sourceUrl: string; root: string; email: string | null; closed: number }>(`
      SELECT l.id, l.sourceUrl, root.sourceUrl AS root, l.email,
        l.stage IN ('declined','invoiced') AS closed
      FROM sales_leads l LEFT JOIN demand_organizations a ON a.leadId=l.id
      JOIN sales_leads root ON root.id=COALESCE(a.organizationId,l.id)`).all();
    const aliases = new Map<string, string>();
    function organization(source: string) {
      let key = organizationKey(source);
      let next = aliases.get(key);
      while (next !== undefined) {
        key = next;
        next = aliases.get(key);
      }
      return key;
    }
    for (const contact of contacts) {
      if (contact.sourceUrl === contact.root) continue;
      const alias = organization(contact.sourceUrl);
      const root = organization(contact.root);
      if (alias !== root) aliases.set(alias, root);
    }
    const organizations = new Map<string, string>();
    const optOuts = db.prepare<[], { email: string }>("SELECT email FROM sales_suppressed").all();
    const optedOut = new Set(optOuts.map(({ email }) => organization(`mailto:${email}`)));
    const suppressed = new Set(optedOut);
    for (const contact of contacts) {
      const key = organization(contact.sourceUrl);
      if (!contact.closed) organizations.set(contact.id, key);
      if (contact.email && optedOut.has(organization(`mailto:${contact.email}`))) suppressed.add(key);
    }
    candidates.sort((a, b) => priority(a) - priority(b) || b.observedAt - a.observedAt ||
      a.evidenceId.localeCompare(b.evidenceId));
    const ranked = new Map<string, Candidate>();
    for (const candidate of candidates) {
      const key = candidate.leadId ? organizations.get(candidate.leadId) : organization(candidate.source);
      if (!key || suppressed.has(key)) continue;
      if (!ranked.has(key)) ranked.set(key, candidate);
      if (ranked.size === 100) break;
    }
    return Array.from(ranked, ([organization, candidate]) => ({
      ...candidate, organization, ...reviews[candidate.kind], contactAuthorized: false as const,
    }));
  })());
}
