import {assertSalesContact,salesContactRestriction} from "./commerce/buying-request-restrictions.js";
import {assertBusinessOfferReview} from "./commerce/commercial-offer-policy.js";
import {bindTrialSender} from "./commerce/business-sellers.js";
import type Database from "better-sqlite3";
import { brandForTrial } from "./commerce/business-copies.js";
import { serviceQuote, serviceQuoteSchema, checkServiceQuote, requestedEdition, quotedEdition, checkEditionOutput } from "./commerce/service-quotes.js";
import { approvedServiceIds } from "./commerce/service-mandate.js";
import { matchService } from "./commerce/service-discovery.js";
import { initializeProposal, latestProposal, checkProposal } from "./commerce/service-proposals.js";
import { leadDemand } from "./sales-lead-scope.js";
import { demandStore } from "./sales-demand.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import type { AuditVersion } from "./sales-demand.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";
import {
  withSales, readSales, requireLead, orderHistory, leadView, digest, repeatTermsEqual, salesText,
  insertSalesQuoteDraft, removeSalesDraft, rotateSalesDraft, claimSalesDraft,
  salesScope, salesOffers, auditOfferVersions, type Lead, type Message, type Reply, type Inbound,
  type OfferTerms, type SalesLead,
} from "./sales-store.js";

export function liveQuotePermission(lead: Lead, now = Date.now()) {
  return Boolean(lead.consentAt && (lead.consentExpiresAt ?? lead.consentAt + 30 * 86_400_000) > now);
}

export function draftSalesMail(id: string, subject: unknown, body: unknown, repeatOffer?: OfferTerms & { currency?: CatalogCurrency },
  quote?: { currency: CatalogCurrency; version: AuditVersion; expiresAt: number }) {
  return withSales(db => db.transaction(() => insertDraft(db, id, subject, body, repeatOffer, quote)).immediate());
}

function insertDraft(db: Database.Database, id: string, subject: unknown, body: unknown, repeatOffer?: OfferTerms & { currency?: CatalogCurrency },
  quote?: { currency: CatalogCurrency; version: AuditVersion; expiresAt: number }, fixedService?:string) {
  const title = salesText(subject, "a subject", 150);
  const content = salesText(body, "the message", 3000);
  if (/[\x00-\x1f\x7f]/.test(title)) throw new Error("Use a single-line subject.");
  const lead = requireLead(db, id);
  assertSalesContact(lead);
  if ((repeatOffer ? lead.stage !== "invoiced" : lead.stage !== "qualified") ||
      !lead.email || !lead.consentAt || db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(lead.email)) {
    throw new Error("Confirm the recipient's permission before drafting a message.");
  }
  if (!repeatOffer && !liveQuotePermission(lead)) throw new Error("Record current permission for this offer.");
  if (!repeatOffer) {
    const { demand, parallel } = leadDemand(db, id, true);
    const target=demand.current()?.serviceId;
    if(!target && !fixedService && !parallel && approvedServiceIds().length){
      const inbound=db.prepare<[string],Inbound>("SELECT * FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC,rowid DESC LIMIT 1").get(id);
      const request=inbound ? inbound.subject+" "+inbound.text : lead.evidence;
      if(matchService(request,approvedServiceIds()))throw Error("Wait for the matching service trial.");
    }
    if (target && target!==fixedService)
      throw Error("Use the exact service quote for this lead.");
    if (parallel && quote && quote.version !== demand.requireActive().offerVersion)
      throw new Error("The approved demand test changed. Refresh the draft.");
  }
  if (repeatOffer?.period && db.prepare("SELECT 1 FROM sales_orders WHERE leadId=? AND period=?").get(id, repeatOffer.period)) {
    throw new Error("This monitoring month already has an accepted offer.");
  }
  const latest = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1").get(id);
  const reply = db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE leadId = ? ORDER BY receivedAt DESC, rowid DESC LIMIT 1").get(id);
  const repeatTerms = repeatOffer ? JSON.stringify(repeatOffer) : null;
  if (repeatOffer) {
    if (latest?.state === "draft" && latest.repeatOffer && latest.replyId === reply?.id && repeatTermsEqual(latest.repeatOffer, repeatOffer, repeatOffer.currency ?? "USD")) return latest;
    const prior = orderHistory(db, id).at(-1);
    const priorReply = prior && db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE id=?").get(prior.replyId);
    if (!prior || prior.issuedAt === null || !priorReply || !reply || reply.receivedAt <= priorReply.receivedAt ||
        reply.receivedAt < prior.acceptedAt) {
      throw new Error("Wait for a fresh buyer request before drafting a repeat offer.");
    }
  }
  if (latest?.state === "draft") throw new Error("Review the existing draft first.");
  if (latest && (latest.state !== "sent" || !reply || reply.receivedAt < (latest.sentAt ?? Infinity) || reply.id === latest.replyId)) {
    throw new Error("Wait for a new reply before preparing a follow-up.");
  }
  const messageId = `mail-${digest(`${id}:${reply?.id ?? "introduction"}`)}`;
  const enquiry = db.prepare<[string], Inbound>("SELECT * FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC LIMIT 1").get(id);
  const priorSubject = latest?.subject ?? enquiry?.subject;
  const threadSubject = priorSubject ? priorSubject.startsWith("Re: ") ? priorSubject : `Re: ${priorSubject}` : title;
  insertSalesQuoteDraft(db, {
    id: messageId, leadId: id, subject: threadSubject, body: content, createdAt: Date.now(),
    replyId: reply?.id ?? enquiry?.id ?? null, repeatOffer: repeatTerms, kind: repeatOffer ? "repeat" : "quote",
    currency: quote?.currency ?? repeatOffer?.currency ?? null, version: quote?.version ?? null,
    expiresAt: quote?.expiresAt ?? null,
  });
  return { id: messageId, leadId: id, subject: threadSubject, body: content };
}

function staleReply(message: Message, reply?: Reply) {
  return Boolean(reply && message.replyId !== reply.id && (message.kind === "quote" || message.kind === "repeat"));
}

function staleOffer(message: Message, version: AuditVersion) {
  return message.kind === "quote" && (
    (message.quoteExpiresAt !== null && message.quoteExpiresAt <= Date.now()) ||
    (message.quoteVersion !== null && (message.quoteVersion !== version || message.quoteExpiresAt === null))
  );
}

function draftReview(db: Database.Database, lead: SalesLead) {
  const draft = lead.messages.at(-1);
  if (!draft || draft.state !== "draft" || (draft.kind !== "quote" && draft.kind !== "repeat")) return null;
  const { demand } = leadDemand(db, lead.id, false, true);
  const trial = demand.current();
  const reply = lead.replies.at(-1);
  const staleReplyAnchor = staleReply(draft, reply);
  const staleTerms = staleOffer(draft, trial?.offerVersion ?? "standard");
  const eligible = draft.kind === "repeat" ? lead.stage === "invoiced" :
    lead.stage === "qualified" && liveQuotePermission(lead) && !trial?.blocker;
  const blocked = !!salesContactRestriction(lead) || !eligible || !lead.email || !lead.consentAt || demand.organizationSuppressed(lead.id) ||
    draft.account !== null || draft.sentAt !== null || draft.providerId !== null || draft.threadId !== null ||
    lead.messages.some(message => message.state === "sending" || message.state === "unconfirmed");
  return { draft, trial, reply, staleReplyAnchor, staleTerms, blocked };
}

export function salesDraftReviews(leads: SalesLead[]) {
  return readSales(db => leads.map(lead => ({ lead, review: draftReview(db, lead) }))) ??
    leads.map(lead => ({ lead, review: null }));
}

export function replaceSalesDraft(id: string, draftId: string) {
  return withSales(db => db.transaction(() => {
    const lead = leadView(db, requireLead(db, id));
    const review = draftReview(db, lead);
    if (!review || review.draft.id !== draftId || review.blocked || !(review.staleTerms || review.staleReplyAnchor)) {
      throw new Error("Check the current draft and recipient permission before replacing it.");
    }
    const { draft, trial, reply } = review;
    if (draft.kind === "quote") leadDemand(db, id, true);
    const replacementId = `mail-${digest(draftId)}`;
    if (review.staleTerms) {
      if (trial?.serviceId) {
        const quote=db.prepare<[string],{experimentId:number;serviceId:string;priceCents:number}>(
          "SELECT * FROM service_quotes WHERE messageId=?").get(draftId);
        if (!quote || quote.experimentId!==trial.id || quote.serviceId!==trial.serviceId)
          throw new Error("Review the original service offer.");
        const edition=quotedEdition(db,draftId);
        const requested=requestedEdition(db,id,trial.serviceId);
        if (edition?.checksum!==requested?.checksum) throw new Error("Review the latest edition enquiry.");
        if (edition) checkEditionOutput(trial.serviceId,edition);
        const expiry=Date.parse(new Date(Date.now()+14*86400000).toISOString().slice(0,10))+86400000-1;
        const offer=serviceQuote(trial.serviceId,expiry,brandForTrial(db,trial.id,!edition),edition);
        if (!latestProposal(db,draftId) && offer.priceCents!==quote.priceCents) throw new Error("Review the original service price.");
        db.exec("PRAGMA defer_foreign_keys = ON");
        db.prepare("UPDATE service_edition_quotes SET messageId=? WHERE messageId=?").run(replacementId,draftId);
        db.prepare("UPDATE service_quotes SET messageId=?,expiresAt=?,priceCents=? WHERE messageId=?").run(replacementId,expiry,offer.priceCents,draftId);
        rotateSalesDraft(db,draftId,replacementId,reply?.id);
        db.prepare("UPDATE sales_messages SET subject=?,body=?,quoteExpiresAt=? WHERE id=?")
          .run(offer.subject,offer.body,expiry,replacementId);
        initializeProposal(db,replacementId,id,trial.id,trial.serviceId,expiry);
      } else {
        if (!draft.quoteCurrency) throw new Error("Review the original offer terms.");
        // Regenerate under the original drafting checks. Roll back the removal on any failure.
        removeSalesDraft(db, draftId);
        const fresh = insertDefaultDraft(db, id, draft.quoteCurrency);
        rotateSalesDraft(db, fresh.id, replacementId);
      }
    } else if (reply) {
      if (trial?.serviceId) {
        if(latestProposal(db,draftId))checkProposal(db,draftId,draft.body,trial.id,trial.serviceId);
        else checkServiceQuote(db, draft, trial.id, trial.serviceId);
        // Preserve the pinned service and edition while rotating the approval identity.
        db.exec("PRAGMA defer_foreign_keys = ON");
        db.prepare("UPDATE service_edition_quotes SET messageId=? WHERE messageId=?").run(replacementId, draftId);
        db.prepare("UPDATE service_quotes SET messageId=? WHERE messageId=?").run(replacementId, draftId);
      }
      rotateSalesDraft(db, draftId, replacementId, reply.id);
      if(trial?.serviceId)initializeProposal(db,replacementId,id,trial.id,trial.serviceId,draft.quoteExpiresAt??Date.now());
    }
    const updated = leadView(db, lead);
    const current = draftReview(db, updated);
    if (current?.draft.id !== replacementId) throw new Error("Check the updated offer before continuing.");
    return { lead: updated, review: current };
  }).immediate());
}

export function defaultSalesDraft(id: string, currency: CatalogCurrency = "USD") {
  return withSales(db => db.transaction(() => insertDefaultDraft(db, id, currency)).immediate());
}

export function insertDefaultDraft(db: Database.Database, id: string, currency: CatalogCurrency) {
  const lead = requireLead(db, id);
  const trial=leadDemand(db,id).demand.current();
  if(trial?.serviceId){
    const expiry=Date.parse(new Date(Date.now()+14*86400000).toISOString().slice(0,10))+86400000-1;
    const edition=requestedEdition(db,id,trial.serviceId);
    const offer=serviceQuote(trial.serviceId,expiry,brandForTrial(db,trial.id,!edition),edition);
    serviceQuoteSchema(db);
    const draft=insertDraft(db,id,offer.subject,offer.body,undefined,undefined,trial.serviceId);
    db.prepare("INSERT INTO service_quotes(messageId,experimentId,serviceId,priceCents,expiresAt) VALUES(?,?,?,?,?)")
      .run(draft.id,trial.id,trial.serviceId,offer.priceCents,expiry);
    if(edition)db.prepare("INSERT INTO service_edition_quotes(messageId,editionIndex,title,summary,input,checksum) VALUES(?,?,?,?,?,?)")
      .run(draft.id,edition.editionIndex,edition.title,edition.summary,edition.input,edition.checksum);
    db.prepare("UPDATE sales_messages SET quoteExpiresAt=? WHERE id=?").run(expiry,draft.id);
    initializeProposal(db,draft.id,id,trial.id,trial.serviceId,expiry);
    return draft;
  }
  const version = trial?.offerVersion ?? "standard";
  const expiresOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const brand=trial && brandForTrial(db,trial.id);
  return insertDraft(db, id, "Supplier price-change audit", `${brand?brand+"\n\n":""}Hello,\n\nThanks for your permission to get in touch with ${lead.organization}. We offer a fixed-scope supplier price-change audit for AUD $${auditOfferVersions[version].amountAud}. ${salesScope("audit", currency, version)}\nQuote valid until ${expiresOn} (UTC).\n\nWould you like to discuss whether this would be useful for your purchasing team? There is no obligation. If you prefer not to hear from us, please reply and we will stop.`, undefined,
    { currency, version, expiresAt: Date.parse(expiresOn) + 86_400_000 - 1 });
}

export function repeatSalesDraft(id: string, terms: OfferTerms, currency: CatalogCurrency = "USD") {
  const offer = salesOffers[terms.offer];
  const description = terms.offer === "audit" ? "another supplier price-change audit" : `one prepaid monitoring month (${terms.period}, UTC)`;
  return draftSalesMail(id, "Repeat supplier comparison", `Hello,\n\nThanks for your reply. We can offer ${description} for AUD $${offer.amountAud}. ${salesScope(terms.offer, currency)}\n\nPlease confirm the scope and price if you wish to proceed, and provide the fresh approved exports. There is no obligation. If you prefer not to hear from us, please reply and we will stop.`, currency === "AUD" ? { ...terms, currency } : terms);
}

export function claimSalesMail(id: string, account: string, approved: boolean, qualifiedQuote = false, currency: CatalogCurrency = "USD") {
  if (!approved) throw new Error("Approve the exact message and recipient before sending.");
  return withSales(db => db.transaction(() => {
    const message = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE id = ?").get(id);
    if (!message || message.state !== "draft" || message.kind === "unknown") throw new Error("The message was already sent, claimed or needs review.");
    const lead = requireLead(db, message.leadId);
    if(message.kind==="quote" || message.kind==="repeat")assertSalesContact(lead);
    const orderDraft = lead.stage === "invoiced" && (message.orderId !== null || message.repeatOffer !== null);
    if ((lead.stage !== "qualified" && !orderDraft) || !lead.email || !lead.consentAt) throw new Error("The recipient is no longer approved.");
    if (db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(lead.email)) throw new Error("This recipient has opted out.");
    const prior = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? AND state = 'sent' ORDER BY createdAt DESC LIMIT 1").get(lead.id);
    const enquiry = db.prepare<[string], Inbound>("SELECT * FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC LIMIT 1").get(lead.id);
    if (prior && prior.account !== account || enquiry && enquiry.account !== account) throw new Error("Use the original mailbox to continue this conversation.");
    const reply = db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE leadId=? ORDER BY receivedAt DESC, rowid DESC LIMIT 1").get(lead.id);
    if ((!message.orderId || message.repeatOffer) && demandStore(db).organizationSuppressed(lead.id)) {
      throw new Error("This organization has opted out.");
    }
    const review=draftReview(db,leadView(db,lead));
    if (review?.draft.id===id) {
      if (review.blocked) throw new Error("The recipient or draft is no longer approved.");
      if (review.staleTerms || review.staleReplyAnchor) throw new Error("Review and replace the outdated draft before sending.");
    }
    if (staleReply(message, reply)) throw new Error("Review the latest buyer reply and replace the draft before sending.");
    if (!message.orderId && !message.repeatOffer) {
      if (!liveQuotePermission(lead)) throw new Error("Record current permission for this offer.");
      const { demand, parallel } = leadDemand(db, lead.id, true);
      const test = demand.current();
      if (staleOffer(message, test?.offerVersion ?? "standard")) throw new Error("Review and replace the outdated draft before sending.");
      if (test?.blocker) throw new Error(test.blocker);
      const business = businessSalesStatus();
      // An approved digital quote may use the parent's single shared
      // allowance. Never create or multiply a per-trial budget.
      const parent=test?.serviceId && parallel ? demandStore(db).current() : null;
      const ceiling=parent && parent.id===test?.parentId && !parent.blocker
        ? parent.businessCeilingMills : test?.businessCeilingMills ?? 0;
      if (test && business.connected && account === business.email &&
          business.reservedMills + business.costs.send > ceiling) {
        throw new Error("The approved test's business tool allowance is exhausted.");
      }
      if (parallel && message.quoteVersion !== null && !qualifiedQuote)
        throw new Error("Confirm the exact qualified quote before sending.");
      if(test?.serviceId){
        if(!parallel)throw Error("Select an assigned service opportunity.");
        assertBusinessOfferReview(test.id);
        checkProposal(db,message.id,message.body,test.id,test.serviceId);
      }else if (qualifiedQuote) {
        const version = test?.offerVersion ?? "standard";
        const scope = salesScope("audit", currency, version);
        const offer = auditOfferVersions[version];
        if (!message.body.includes(scope) || !message.body.includes(`AUD $${offer.amountAud}`)) {
          throw new Error("The draft does not contain the exact approved experiment price and scope.");
        }
        const expiry = /Quote valid until (\d{4}-\d{2}-\d{2}) \(UTC\)\./.exec(message.body)?.[1];
        const expiresAt = expiry ? Date.parse(expiry) + 86_400_000 - 1 : NaN;
        if (message.quoteCurrency !== null && (message.quoteCurrency !== currency || message.quoteVersion !== version ||
            message.quoteExpiresAt !== expiresAt)) throw new Error("Review the original approved quote terms.");
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error("The approved quote needs a current validity date.");
        demand.quote(message.id, lead.id, offer.amountCents, scope, expiresAt);
        db.prepare("UPDATE sales_messages SET quoteCurrency=?,quoteVersion=?,quoteExpiresAt=? WHERE id=?")
          .run(currency, version, expiresAt, id);
      }
    }
    if (message.repeatOffer && demandStore(db).organizationSuppressed(lead.id)) throw new Error("This organization has opted out.");
    const assigned=leadDemand(db,lead.id,false,true);
    const trial=assigned.parallel ? assigned.demand.current() : null;
    if(trial)bindTrialSender(db,trial.id,account);
    claimSalesDraft(db, id, account);
    return { ...message, to: lead.email, threadId: prior?.threadId ?? enquiry?.threadId,
      remoteReplyId: message.replyId ?? prior?.providerId ?? enquiry?.id };
  }).immediate());
}
