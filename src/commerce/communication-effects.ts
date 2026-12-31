import { claimBuyerContact } from "./portfolio-buyers.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { withSales, readSales, salesEmail, salesText } from "../sales-store.js";
import {
  communicationEligibility, communicationMandate, type CommunicationClass, type CommunicationEvidence,
} from "./communication-mandate.js";

// The slot identifies one logical action, such as a reply to a particular
// incoming message. Replacing a queued draft invalidates its previous ID.
export type EffectSpec = {
  businessId: string; seller: string; offerId: string; recipient: string;
  messageClass: CommunicationClass; mailbox: string; threadId: string | null;
  replyId: string | null; slot: string; subject: string; body: string;
};
export type EffectEvidence = Omit<CommunicationEvidence, "recipientCount" | "windowCount">;
// This is a trusted server-side adapter. It must read current records using
// the supplied database and other authoritative stores. Never accept it from
// a request, a model, or a saved evidence snapshot.
export type ResolveEffect = (db: Database.Database, spec: EffectSpec, now?: number) => EffectEvidence;
export type EffectReceipt = { id: string; threadId: string };
type State = "queued" | "sending" | "unconfirmed" | "sent" | "superseded" | "blocked";
export type CommunicationEffect = {
  id: string; spec: EffectSpec; revision: number; evidence: CommunicationEvidence;
  state: State; createdAt: number; claimedAt: number | null; receipt: EffectReceipt | null;
  reasons: string[];
};
type Row = {
  id: string; spec: string; revision: number; evidence: string; state: State;
  createdAt: number; claimedAt: number | null; receipt: string | null; reasons: string;
};
const hasTable=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);

function schema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS communication_effects (
    id TEXT PRIMARY KEY, businessId TEXT NOT NULL, seller TEXT NOT NULL, recipient TEXT NOT NULL,
    slot TEXT NOT NULL, spec TEXT NOT NULL, revision INTEGER NOT NULL, evidence TEXT NOT NULL,
    state TEXT NOT NULL, createdAt INTEGER NOT NULL, claimedAt INTEGER, receipt TEXT, reasons TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS communication_slot ON communication_effects(businessId,seller,slot);
    CREATE INDEX IF NOT EXISTS communication_counts ON communication_effects(businessId,seller,claimedAt);`);
}
function view(row: Row): CommunicationEffect {
  return { id: row.id, spec: JSON.parse(row.spec), revision: row.revision, evidence: JSON.parse(row.evidence),
    state: row.state, createdAt: row.createdAt, claimedAt: row.claimedAt,
    receipt: row.receipt ? JSON.parse(row.receipt) : null, reasons: JSON.parse(row.reasons) };
}
function find(db: Database.Database, id: string) {
  const row = db.prepare<[string], Row>("SELECT * FROM communication_effects WHERE id=?").get(id);
  if (!row) throw Error("Unknown communication effect.");
  return view(row);
}
function checked(input: EffectSpec): EffectSpec {
  const key = (v: string) => {
    if (typeof v !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(v)) throw Error("Invalid effect scope.");
    return v;
  };
  const email = (v: string) => {
    if (salesEmail(v) !== v) throw Error("Use a lowercase email address.");
    return v;
  };
  if (!["introduction", "reply", "follow-up", "sample"].includes(input.messageClass)) throw Error("Invalid message class.");
  const subject = salesText(input.subject, "a subject", 150);
  if (/[\x00-\x1f\x7f]/.test(subject)) throw Error("Use a single-line subject.");
  const body = salesText(input.body, "a message", 8000);
  const opaque = (v: string | null) => v === null ? null : salesText(v, "a provider identity", 512);
  if (input.replyId && !input.threadId) throw Error("A reply requires its original thread.");
  return { businessId:key(input.businessId), seller:email(input.seller), offerId:key(input.offerId),
    recipient:email(input.recipient), messageClass:input.messageClass, mailbox:email(input.mailbox),
    threadId:opaque(input.threadId), replyId:opaque(input.replyId), slot:key(input.slot), subject, body };
}
function observe(db: Database.Database, spec: EffectSpec, resolve: ResolveEffect, now: number) {
  const raw = resolve(db, spec);
  if (raw.businessId !== spec.businessId || raw.seller !== spec.seller || raw.offerId !== spec.offerId ||
      raw.recipient !== spec.recipient || raw.channel !== "email" || raw.messageClass !== spec.messageClass)
    throw Error("Communication evidence does not match the effect.");
  const scope = communicationMandate().scopes.find(s => s.businessId === spec.businessId && s.seller === spec.seller)?.scope;
  const since = now - (scope?.windowHours ?? 0) * 3600000;
  const n = hasTable(db,"communication_effects")?db.prepare<[{businessId:string;seller:string;recipient:string;since:number}], { total: number; recipient: number }>(`
    SELECT COUNT(*) total, COALESCE(SUM(recipient=@recipient),0) recipient FROM communication_effects
    WHERE businessId=@businessId AND seller=@seller
      AND (state IN ('sending','unconfirmed') OR (state='sent' AND claimedAt>=@since))
  `).get({ businessId:spec.businessId, seller:spec.seller, recipient:spec.recipient, since })!:{total:0,recipient:0};
  // Older individually approved sends also consume the mailbox frequency
  // allowance. Where legacy records lack Business attribution, count them
  // conservatively for this seller. Uncertain sends never age out.
  const legacy = hasTable(db,"sales_messages")&&hasTable(db,"sales_leads")?db.prepare<[{seller:string;recipient:string;since:number;slot:string}], { total:number; recipient:number }>(`
    SELECT COUNT(*) total,COALESCE(SUM(lower(l.email)=@recipient),0) recipient
    FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
    WHERE lower(m.account)=@seller AND
      (m.state IN ('sending','unconfirmed') OR (m.state='sent' AND COALESCE(m.sentAt,m.createdAt)>=@since))
      ${hasTable(db,"communication_effects")?`AND NOT EXISTS(SELECT 1 FROM communication_effects e WHERE e.slot='proposal:'||m.id
        AND (e.state IN ('sending','unconfirmed','sent') OR e.slot=@slot))`:""}
  `).get({seller:spec.seller,recipient:spec.recipient,since,slot:spec.slot})!:{total:0,recipient:0};
  return { ...raw, recipientCount:n.recipient+legacy.recipient, windowCount:n.total+legacy.total };
}

/** Run the same current authority and frequency checks as queue admission without creating a draft. */
export function inspectCommunicationEffect(input:EffectSpec,resolve:ResolveEffect,now=Date.now()){
  const spec=checked(input);
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Choose a valid communication inspection time.");
  return withSales(db=>{
    const revision=communicationMandate().scopes.find(s=>s.businessId===spec.businessId&&s.seller===spec.seller)?.revision;
    if(!revision)return {allowed:false as const,revision:null,evidence:null,reasons:["No current communication authority."]};
    try{
      const evidence=observe(db,spec,(store,current)=>resolve(store,current,now),now);
      const decision=communicationEligibility(evidence,revision,now);
      return {allowed:decision.allowed,revision,evidence,reasons:decision.reasons};
    }catch(error){
      const message=error instanceof Error?error.message:"Current communication evidence is unavailable.";
      return {allowed:false as const,revision,evidence:null,reasons:[message]};
    }
  });
}

// Call this when a draft is edited or withdrawn, even if its replacement
// cannot be validated. A dispatched effect must instead be reconciled.
export function supersedeCommunicationEffect(businessId:string,seller:string,slot:string) {
  return withSales(db=>db.transaction(()=>{
    schema(db);
    const prior=db.prepare<[string,string,string],Row>(`SELECT * FROM communication_effects
      WHERE businessId=? AND seller=? AND slot=? ORDER BY rowid DESC LIMIT 1`).get(businessId,seller,slot);
    if (!prior) return;
    if (["sending","unconfirmed","sent"].includes(prior.state))
      throw Error("This action was already dispatched. Reconcile its original identity.");
    if (prior.state==="queued" || prior.state==="blocked")
      db.prepare("UPDATE communication_effects SET state='superseded',reasons=? WHERE id=?")
        .run(JSON.stringify(["The draft was replaced or withdrawn."]),prior.id);
  }).immediate());
}

export function queueCommunicationEffect(input: EffectSpec, resolve: ResolveEffect) {
  const spec = checked(input);
  const result=withSales(db => db.transaction(() => {
    schema(db);
    const now = Date.now();
    const revision = communicationMandate().scopes.find(s => s.businessId === spec.businessId && s.seller === spec.seller)?.revision;
    const prior = db.prepare<[string,string,string], Row>(`
      SELECT * FROM communication_effects WHERE businessId=? AND seller=? AND slot=?
      ORDER BY rowid DESC LIMIT 1
    `).get(spec.businessId, spec.seller, spec.slot);
    if (prior && ["sending","unconfirmed","sent"].includes(prior.state))
      throw Error("This action was already dispatched. Reconcile its original identity.");
    const serialized = JSON.stringify(spec);
    if (prior && (prior.spec !== serialized || prior.revision !== revision) &&
        ["queued","blocked"].includes(prior.state))
      db.prepare("UPDATE communication_effects SET state='superseded',reasons=? WHERE id=?")
        .run(JSON.stringify(["A replacement draft was saved."]), prior.id);
    // A rejected replacement still invalidates the previous executable draft.
    try {
      if (!revision) throw Error("No communication authority.");
      const evidence = observe(db, spec, resolve, now);
      const decision = communicationEligibility(evidence, revision, now);
      if (!decision.allowed) throw Error(decision.reasons.join(" "));
      if (prior && prior.state === "queued" && prior.spec === serialized && prior.revision === revision)
        return {effect:view(prior)} as const;
      const id = randomUUID();
      db.prepare(`INSERT INTO communication_effects
        (id,businessId,seller,recipient,slot,spec,revision,evidence,state,createdAt,reasons)
        VALUES(?,?,?,?,?,?,?,?,'queued',?,'[]')`)
        .run(id,spec.businessId,spec.seller,spec.recipient,spec.slot,serialized,revision,JSON.stringify(evidence),now);
      return {effect:find(db,id)} as const;
    } catch (error) {
      const reason=error instanceof Error ? error.message : "Current evidence is unavailable.";
      if (prior?.state==="queued" && prior.spec===serialized && prior.revision===revision)
        db.prepare("UPDATE communication_effects SET state='blocked',reasons=? WHERE id=?")
          .run(JSON.stringify([reason]),prior.id);
      return {denied:reason} as const;
    }
  }).immediate());
  if ("denied" in result) throw Error(result.denied);
  return result.effect;
}

export async function dispatchCommunicationEffect(
  lease: SalesLease, id: string, resolve: ResolveEffect,
  send: (spec: EffectSpec, effectId: string) => Promise<EffectReceipt>,
) {
  assertSalesLease(lease);
  const claim = withSales(db => db.transaction(() => {
    schema(db);
    const effect = find(db,id);
    if (effect.state !== "queued") throw Error("This effect cannot be dispatched. Check its recorded outcome.");
    const now = Date.now();
    let evidence: CommunicationEvidence;
    try { evidence = observe(db,effect.spec,resolve,now); }
    catch (error) {
      const reason = error instanceof Error ? error.message : "Current evidence is unavailable.";
      db.prepare("UPDATE communication_effects SET state='blocked',reasons=? WHERE id=?")
        .run(JSON.stringify([reason]),id);
      return { denied:reason } as const;
    }
    const decision = communicationEligibility(evidence,effect.revision,now);
    if (!decision.allowed) {
      db.prepare("UPDATE communication_effects SET state='blocked',evidence=?,reasons=? WHERE id=?")
        .run(JSON.stringify(evidence),JSON.stringify(decision.reasons),id);
      return { denied: decision.reasons.join(" ") } as const;
    }
    const ownership=claimBuyerContact(effect.spec.businessId,effect.spec.recipient);
    if(ownership!=="allowed"){
      const reason="Portfolio contact responsibility or withdrawal blocks this action.";
      db.prepare("UPDATE communication_effects SET state='blocked',reasons=? WHERE id=?")
        .run(JSON.stringify([reason]),id);
      return {denied:reason} as const;
    }
    db.prepare("UPDATE communication_effects SET state='sending',claimedAt=?,evidence=? WHERE id=?")
      .run(now,JSON.stringify(evidence),id);
    return { effect:find(db,id) } as const;
  }).immediate());
  if ("denied" in claim) throw Error(claim.denied);
  const effect = claim.effect;
  try {
    assertSalesLease(lease);
    const receipt = await send(effect.spec, id);
    validateReceipt(receipt,effect.spec);
    return finish(id,receipt);
  } catch (error) {
    // A crash after the durable claim has the same recovery path as a
    // provider timeout. Never resend an effect in either state.
    withSales(db => db.prepare("UPDATE communication_effects SET state='unconfirmed',reasons=? WHERE id=? AND state='sending'")
      .run(JSON.stringify(["Provider outcome is unconfirmed. Reconcile the original identity."]),id));
    throw error;
  }
}
function validateReceipt(receipt: EffectReceipt, spec: EffectSpec) {
  if (!receipt || typeof receipt.id !== "string" || !receipt.id || typeof receipt.threadId !== "string" ||
      !receipt.threadId || spec.threadId && receipt.threadId !== spec.threadId) throw Error("Provider receipt is unconfirmed.");
}
function finish(id: string, receipt: EffectReceipt) {
  return withSales(db => db.transaction(() => {
    const effect = find(db,id);
    if (!["sending","unconfirmed"].includes(effect.state)) throw Error("Effect is not awaiting reconciliation.");
    validateReceipt(receipt,effect.spec);
    db.prepare("UPDATE communication_effects SET state='sent',receipt=?,reasons='[]' WHERE id=?")
      .run(JSON.stringify(receipt),id);
    return find(db,id);
  }).immediate());
}

// The adapter must verify the original identity, exact recipient, content,
// sender and thread in the original mailbox. An absent match never permits
// another send.
export async function reconcileCommunicationEffect(
  lease: SalesLease, id: string,
  confirm: (spec: EffectSpec, effectId: string) => Promise<EffectReceipt | null>,
) {
  assertSalesLease(lease);
  const effect = withSales(db => find(db,id));
  if (!["sending","unconfirmed"].includes(effect.state)) throw Error("Effect is not awaiting reconciliation.");
  const receipt = await confirm(effect.spec,id);
  if (!receipt) return effect;
  return finish(id,receipt);
}

export function communicationEffects() {
  return readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='communication_effects'").get()) return [];
    return db.prepare<[],Row>("SELECT * FROM communication_effects ORDER BY rowid DESC").all().map(view);
  }) ?? [];
}
