import { salesActions } from "../sales-actions.js";
import { suppressed } from "../sales-permission.js";
import { fleetDirectory, agentDirectory } from "../fleet-paths.js";
import { connectivity } from "../state/connectivity.js";
import { loadAgent, canRunUnattended } from "../local-config.js";
import { withSalesLock, type SalesLease } from "../dispatch-lock.js";
import { fleetPaused } from "../state/fleet-state.js";
import { acceptedAgreement, agreementHistory, AgreementReview, orderCancellation, pendingRenewal, renewAgreement } from "../sales-agreement.js";
import { readSales, salesDraftContext } from "../sales-store.js";
import { verifyReportMail } from "../sales-orders.js";
import { setDraftPaymentDueDate } from "../sales.js";
import { salesOpportunities } from "../sales-opportunities.js";
import { supplierAuditOffer } from "../supplier-audit-offer.js";
import { previewRetention, removeSalesRecords } from "../sales-retention.js";
import { cancelSalesOrder, repeatBusinessSummary } from "../sales-repeat-business.js";
import {
  addSalesLead, approvedSalesOrder, claimSalesMail, closeSalesLead, defaultSalesDraft, discoverSalesLeads, draftSalesDelivery,
  finishSalesMail, releaseUndispatchedMail, markSalesInvoiced, noteSalesThreadCheck, qualifySalesLead, queueSalesReview, recordSalesReply, salesLeads,
  salesSearchStatus, salesThreads, salesText, saveSalesSearch, salesOffer, salesMessageOrder, unconfirmedSalesMail, salesAttention,
  recordBusinessInbound, salesMailAccount, salesMailThread, restartSalesDemandTest, queueIncomingReview,
  salesLead, salesDeliveryOrder, salesOfferTerms, salesOffers, repeatSalesDraft, replaceSalesDraft, staleOffer, recordDemandEvidence,
  salesDemandHistory, salesDemandAttribution, salesOutcomes, salesTaxEvidence, salesInvoiceDueDate,
  salesInvoiceDraft, setSalesCardInvoice, draftSalesCorrection, salesMessageKind,
  auditVersion, auditOfferVersions,
  salesSummary, salesOrderHistory, sharedBraveConnection, groupServiceBuyers,
} from "../sales.js";
import { beginMailSignIn, confirmSentMail, mailStatus, readSalesThread, sendSalesMail, sharedMailConnection } from "../sales-mail.js";
import {
  acknowledgeBusinessCost, matchBusinessCost, businessInboxHealth, businessSalesStatus, connectBusinessSales, checkBusinessMail, configureBusinessSales, confirmBusinessMail,
  provisionBusinessInbox, recoverBusinessInbox, reconcileInboxCost, renewBusinessInbox, requireBusinessSendBudget, sendBusinessMail, readBusinessThread,
} from "../integrations/business-sales.js";
import { compareOrderExports, supplierFiles } from "../skills/supplier-export.js";
import { catalogCurrency, supplierContract } from "../skills/catalog-report.js";
import { orderOperations } from "../order-operations.js";
import { customerRecords } from "../customer-records.js";
import { readFinancePayments, withFinance, withFinanceDatabase } from "../manual-finance.js";
import { MandateError, requireChiefDispatch } from "../operating-mandate.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthSnapshot, recordGrowthReview } from "../commerce/growth-service.js";
import { hasPriorityWork, planExperimentReview } from "../commerce/objectives.js";
import { salesExperimentComparison } from "../sales-experiment-comparison.js";
import { createLinkedCheckout, linkedCheckoutStatus } from "./onlinepay.js";

const chiefId = "chief-of-staff";
const reports = orderOperations(chiefId);
const records = customerRecords({ kind: "agent", agentId: chiefId });

export function salesDecisions(limit = 20) {
  const business = businessSalesStatus();
  const pending = salesAttention(limit);
  const reason = business.pending || business.mailboxPending ? "Review business tool operation"
    : business.email && !business.mailboxActive ? "Renew or reconnect business inbox"
    : business.pollError ? "Check the business inbox"
    : business.enabled && business.allowanceMills - business.reservedMills < business.costs.search ? "Review business tool allowance" : null;
  if (reason) pending.unshift({ id: "business-tools", organization: "Business tools", reason });
  const search = salesSearchStatus();
  const demandTest = search.demandTest;
  if (demandTest?.blocker) pending.unshift({ id: "demand-test", organization: "Demand test", reason: demandTest.blocker });
  return { pending, configured: search.enabled && (business.connected ? business.mailboxActive : mailStatus().connected) };
}

function chooseMailbox(account: string | null) {
  const business = businessSalesStatus();
  const gmail = mailStatus();
  if (business.mailboxActive && business.email && (!account || account === business.email)) return { kind: "mcp", email: business.email } as const;
  if (gmail.connected && gmail.email && (account === gmail.email || !account && !business.connected)) return { kind: "gmail", email: gmail.email } as const;
  throw new Error("Connect the original business mailbox before sending.");
}

function verifiedMailbox(account: string | null) {
  const mailbox = chooseMailbox(account);
  if (mailbox.kind === "gmail" ? sharedMailConnection().state !== "connected" : businessInboxHealth()?.state !== "verified") {
    throw new Error("Verify the sender mailbox before recording permission.");
  }
  return mailbox;
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Choose a sales action.");
  return Object.fromEntries(Object.entries(value));
}

async function checkReplies(lease: SalesLease, force = false) {
  const business = businessSalesStatus();
  if (business.mailboxActive && business.email) {
    const account = business.email;
    await checkBusinessMail(lease, force, message => recordBusinessInbound(account, message));
  }
  const mailbox = mailStatus();
  if (!mailbox.connected || !mailbox.email) return 0;
  let added = 0;
  for (const thread of salesThreads(mailbox.email)) {
    try {
      const replies = await readSalesThread(thread.threadId, mailbox.email);
      for (const reply of replies) {
        if (reply.receivedAt < thread.sentAt) continue;
        if (recordSalesReply(thread.leadId, reply, { account: mailbox.email, threadId: thread.threadId, mode: "all" })) {
          added++;
          queueIncomingReview("reply", reply.id, thread.leadId);
        }
      }
    } catch {
      // One unavailable thread must not discard replies already saved.
    } finally {
      noteSalesThreadCheck(thread.threadId);
    }
  }
  return added;
}

async function checkSentDraft(input: Record<string, unknown>, lease: SalesLease) {
  const id = salesText(input.id, "message ID", 80);
  const account = chooseMailbox(salesMailAccount(id));
  const draft = unconfirmedSalesMail(id, account.email);
  if (draft.orderId && draft.kind !== "quote") await records.order({ leadId: draft.leadId, orderId: draft.orderId });
  const outgoing = { to: draft.to, subject: draft.subject, body: draft.body, messageId: `${id}@archipelago.local`, threadId: salesMailThread(id) ?? undefined };
  if (draft.providerId) throw new Error("Review the failed message in the original mailbox.");
  const receipt = await (account.kind === "mcp"
    ? confirmBusinessMail(lease, outgoing, message => recordBusinessInbound(account.email, message))
    : confirmSentMail({ ...outgoing, sender: account.email }));
  if (!receipt) throw new Error("The mailbox has not confirmed the exact sent message. It will not be resent automatically.");
  finishSalesMail(id, receipt);
  if (draft.kind === "delivery" && draft.orderId) await reports.recordDelivery(draft.orderId, receipt.id);
  return receipt;
}

async function linkCardCheckout(input: Record<string, unknown>) {
  const id = salesText(input.id, "invoice draft ID", 80);
  const draft = salesInvoiceDraft(id);
  const order = await records.order(draft);
  if (order.state !== "awaiting_payment") throw new Error("Choose an unpaid verified report order.");
  const checkout = await createLinkedCheckout({ id: order.orderId, invoiceId: order.invoiceId, amountCents: order.amountCents }, id, input.approved);
  if (checkout.state !== "awaiting" || !checkout.url) throw new Error("Card checkout needs review in Billing before sending the invoice.");
  return setSalesCardInvoice(id, { reference: checkout.reference, url: checkout.url, amountCents: checkout.amountCents });
}

async function prepareReportMail(messageId: string, kind: "delivery" | "correction") {
  const link = salesMessageOrder(messageId);
  if (!link?.orderId) throw new Error(`The ${kind} order is missing.`);
  const order = await records.order(link);
  if (kind === "delivery") {
    const prepared = await reports.prepareDelivery(link.orderId);
    if (prepared.recipient !== link.email) throw new Error("The report recipient no longer matches this order.");
  } else if (order.state !== "delivered") {
    throw new Error("The original report payment is no longer active.");
  }
  return { agent: chiefId, reference: order.invoiceId, amountCents: order.amountCents };
}

async function sendApprovedDraft(input: Record<string, unknown>, lease: SalesLease) {
  const messageId = salesText(input.id, "message ID", 80);
  if (input.approved !== true) throw new Error("Approve the exact message and recipient before sending.");
  const kind = salesMessageKind(messageId);
  if (!kind || kind === "unknown") throw new Error("Review the saved message before sending.");
  if (kind === "invoice") {
    const draft = salesInvoiceDraft(messageId);
    const order = await records.order(draft);
    const reference = order.invoiceId;
    const route = withFinance(finance => finance.cardRoute(reference));
    if (route) {
      const checkout = linkedCheckoutStatus(route.merchantReference);
      if (!checkout || checkout.state !== "awaiting" || !checkout.url ||
          draft.paymentRoute !== "card" || draft.cardReference !== checkout.reference || draft.checkoutUrl !== checkout.url ||
          !draft.body.includes(checkout.url) ||
          draft.body.includes("Bank: Westpac")) throw new Error("Review the linked card checkout before sending the invoice.");
    } else if (draft.paymentRoute !== "bank") throw new Error("Review the invoice payment route before sending.");
  }
  const original = salesMailAccount(messageId);
  const account = input.request === undefined ? chooseMailbox(original) : verifiedMailbox(original);
  const participants = new Map<string, string>();
  if (account.kind === "mcp") {
    requireBusinessSendBudget();
    const current = await checkBusinessMail(lease, true, message => recordBusinessInbound(account.email, message), messageId);
    if (!current) throw new Error("Finish checking the business inbox for withdrawals before sending.");
    const thread = salesMailThread(messageId);
    if (thread) await readBusinessThread(lease, thread, message => {
      recordBusinessInbound(account.email, message);
      if (!message.notice) participants.set(message.id, message.from);
    });
  }
  const payment = kind === "delivery" || kind === "correction" ? await prepareReportMail(messageId, kind) : null;
  const draft = claimSalesMail(messageId, account.email, input.approved === true, input.qualifiedQuote === true,
    catalogCurrency(input.currency), input.request === undefined ? undefined : fields(input.request));
  const replyAnchored = !draft.orderId && (draft.kind === "quote" || draft.kind === "repeat");
  let receipt;
  let dispatched = false;
  try {
    if (account.kind === "mcp" && replyAnchored && draft.threadId) {
      if (!draft.latestReplyId || participants.get(draft.latestReplyId) !== draft.to ||
          draft.replyId && participants.get(draft.replyId) !== draft.to) {
        throw new Error("The original buyer could not be verified in the business thread.");
      }
      if (draft.latestReplyId !== draft.remoteReplyId) {
        throw new Error("A newer buyer reply arrived. Refresh the draft and approve its replacement before sending.");
      }
    }
    const outgoing = {
      to: draft.to, sender: account.email, subject: draft.subject, body: draft.body,
      beforeSend() {
        try { draft.beforeSend(); }
        catch (error) {
          if (error instanceof AgreementReview) throw new MandateError(error.message);
          throw error;
        }
        if (payment && !readFinancePayments(finance => finance.exactPayment(payment))) {
          throw new MandateError("Check the report payment and any card verification before sending.");
        }
        dispatched = true;
      },
      messageId: `${draft.id}@archipelago.local`, threadId: draft.threadId,
    };
    const threadId = draft.threadId;
    const replyId = draft.remoteReplyId;
    const verifyBusinessReply = account.kind === "mcp" && replyAnchored && threadId && replyId ? async () => {
      const currentParticipants = new Map<string, string>();
      await readBusinessThread(lease, threadId, message => {
        recordBusinessInbound(account.email, message);
        if (!message.notice) currentParticipants.set(message.id, message.from);
      });
      const newerBuyerReply = Array.from(currentParticipants).some(([id, from]) => from === draft.to && !participants.has(id));
      if (currentParticipants.get(replyId) !== draft.to || newerBuyerReply) {
        throw new MandateError("A newer buyer reply arrived. Refresh the draft and approve its replacement before sending.");
      }
    } : undefined;
    receipt = await (account.kind === "mcp" ? sendBusinessMail(lease, { ...outgoing, replyId: draft.remoteReplyId,
      verifyBeforeSend: verifyBusinessReply }) :
      sendSalesMail({ ...outgoing, inspect(replies) {
        if (draft.threadId) for (const reply of replies) {
          recordSalesReply(draft.leadId, reply, { account: account.email, threadId: draft.threadId, mode: "withdrawals" });
        }
      } }));
  } catch (error) {
    if (!dispatched) {
      releaseUndispatchedMail(messageId);
      throw error;
    }
    finishSalesMail(messageId);
    throw new Error("Message delivery is unconfirmed. Check the original mailbox before trying another message. Archipelago will not resend it.");
  }
  finishSalesMail(messageId, receipt);
  if (draft.kind === "delivery" && draft.orderId) {
    try {
      await reports.recordDelivery(draft.orderId, receipt.id);
    } catch {
      throw new Error("The email was sent, but the delivery record needs review in Finance.");
    }
  }
  return receipt;
}

async function draftCorrection(id: string, input: Record<string, unknown>) {
  if (input.approved !== true || input.approvedFiles !== true) {
    throw new Error("Confirm the buyer's correction and both approved exports.");
  }
  const orderId = salesText(input.orderId, "order ID", 64);
  const order = await records.order({ leadId: id, orderId });
  if (!order.version || order.state !== "delivered") {
    throw new Error("Choose an actively paid and delivered order.");
  }
  const { currency, contract } = order;
  const files = supplierFiles(input);
  const { fingerprint, artifact, before, after } = compareOrderExports(files, currency, contract);
  return draftSalesCorrection({ leadId: id, orderId, inputFingerprint: fingerprint, artifact, before, after, sourceDigest: files.sourceDigest,
    evidence: salesText(input.evidence, "buyer correction evidence", 1200), contract });
}

async function issueAcceptedInvoice(id: string, input: Record<string, unknown>) {
  const replyId = salesText(input.replyId, "buyer reply ID", 200);
  const terms = salesOfferTerms(input.offer, input.period);
  const currency = catalogCurrency(input.currency);
  const contract = supplierContract(input.contract);
  const version = auditVersion(input.offerVersion);
  if (version !== "standard" && (!contract || contract.rowLimit > auditOfferVersions[version].rowLimit)) {
    throw new Error("Confirm the smaller audit's exact supplier, unit and row limit.");
  }
  if (contract && contract.currency !== currency) throw new Error("The approved contract and invoice currency must match.");
  if (input.approved !== true) throw new Error("Confirm that the buyer accepted the exact scope, price and terms.");
  if (!withFinance(finance => finance.invoiceTaxEvidence())) throw new Error("Confirm your business identity and GST treatment with current signed register and adviser evidence in Billing first.");
  if (input.approvedFiles !== true) throw new Error(`Confirm both exports match the agreed supplier, ${currency} currency and unit.`);
  const files = supplierFiles(input);
  const { before, after, fingerprint } = compareOrderExports(files, currency, contract);
  const history = salesLead(id).orderHistory;
  if (!contract && !history.some(order => order.replyId === replyId && !order.contractJson)) {
    throw new Error("Identify the agreed supplier, price unit and currency for both exports before invoicing.");
  }
  const priorFingerprints = new Map<string, string>();
  for (const prior of history) {
    if (prior.issuedAt !== null && prior.inputFingerprint === null) {
      const order = await reports.show(prior.orderId);
      if (!order.catalog) {
        throw new Error("The previous order's approved files could not be verified.");
      }
      priorFingerprints.set(prior.orderId, order.catalog.inputFingerprint);
    }
  }
  const { lead, acceptance } = approvedSalesOrder({ id, replyId, approved: true, terms, inputFingerprint: fingerprint,
    sourceDigest: files.sourceDigest, priorFingerprints, currency, contract, version, dueDate: input.dueDate });
  if (!lead.email) throw new Error("The customer email is missing.");
  const order = await reports.issue({
    id: acceptance.orderId, recipient: lead.email, optedIn: true, amountAud: (acceptance.amountCents / 100).toFixed(2),
    prompt: terms.offer === "audit" ? `Prepare the verified supplier price-change report from the two customer-approved ${currency === "AUD" ? "AUD " : ""}exports.`
      : `Prepare the one prepaid supplier comparison for monitoring month ${terms.period} (UTC) from the two customer-approved ${currency === "AUD" ? "AUD " : ""}exports.`,
    catalog: { before, after, maxDirectCostAud: "10.00", currency, contract, sourceDigest: files.sourceDigest },
  });
  markSalesInvoiced(acceptance, order);
  const updatedLead = salesLead(id);
  const invoiceDraft = updatedLead.messages.find(message =>
    message.orderId === acceptance.orderId && message.kind === "invoice");
  const taxEvidence = salesTaxEvidence().find(evidence => evidence.orderId === acceptance.orderId);
  return {
    ...order,
    currency: "AUD" as const,
    gstCents: taxEvidence?.gstCents ?? null,
    dueDate: salesInvoiceDueDate(acceptance.orderId),
    paymentRoute: invoiceDraft?.paymentRoute ?? null,
  };
}

export async function salesTick() {
  if (fleetPaused()) return;
  try { requireChiefDispatch(); } catch { return; }
  const snapshot = growthSnapshot();
  const reviewedCommitment = recordGrowthReview(snapshot);
  planExperimentReview(snapshot.demand);
  if (connectivity() || process.env.ARCHIPELAGO_FIXTURE_URL) return;
  await withSalesLock(fleetDirectory(), async lease => {
    try { requireChiefDispatch(); } catch { return; }
    await checkReplies(lease).catch(() => {});
    if (reviewedCommitment || hasPriorityWork()) return;
    await discoverSalesLeads(lease).catch(() => {});
  });
}

export async function salesService(payload?: unknown, origin?: string, query?: URLSearchParams) {
  if (payload === undefined) {
    if (query?.has("retention")) return repeatBusinessSummary(await reports.list());
    if (query?.has("offer")) {
      if (query.get("offer") !== "audit") throw new Error("Choose the Supplier audit offer.");
      return supplierAuditOffer(catalogCurrency(query.get("currency") ?? undefined));
    }
    if (query?.has("history")) return records.history(salesText(query.get("history"), "lead ID", 80));
    const offset = Number(query?.get("offset") ?? "0");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("Choose a valid sales page.");
    const page = salesLeads(offset, query?.get("lead") ?? undefined);
    const leads = readSales(db => page.map(lead => {
      const { latest, reply } = salesDraftContext(db, lead.id);
      return {
        ...lead,
        messages: lead.messages.map(message => {
          const correction = message.kind === "correction" && message.orderId
            ? readSales(db => db.prepare<[string], { revision: string; deadline: string; agreementEvidence: string }>(`
              SELECT h.revision,h.deadline,h.agreementEvidence FROM sales_correction_sources s
              JOIN sales_correction_history h ON h.revision=s.revision WHERE s.messageId=?`).get(message.id))
            : undefined;
          const withCorrection = correction ? { ...message, correctionVersion: correction.revision,
            correctionDeadline: correction.deadline, agreementEvidence: correction.agreementEvidence } : message;
          if (message.state !== "draft") return withCorrection;
          const stale = staleOffer(message);
          const staleReplyAnchor = message.id === latest?.id && message.replyId !== reply?.id &&
            Boolean(reply && !message.orderId && (message.kind === "quote" || message.kind === "repeat"));
          if (message.kind !== "delivery" && message.kind !== "correction") {
            return stale || staleReplyAnchor
              ? { ...withCorrection, ...(stale ? { staleOffer: true } : {}), ...(staleReplyAnchor ? { staleReplyAnchor: true } : {}) }
              : withCorrection;
          }
          const order = lead.orderHistory.find(row => row.orderId === message.orderId);
          if (!order || !order.issuedAt) return { ...withCorrection, reportNeedsReview: true };
          try {
            verifyReportMail(db, order, lead.email, message);
            return withCorrection;
          } catch {
            return { ...withCorrection, reportNeedsReview: true };
          }
        }),
        orderHistory: lead.orderHistory.map(order => {
          const history = agreementHistory(db, order);
          const cancellation = orderCancellation(db, order.orderId);
          const pending = history.activeTerms || cancellation ? null : pendingRenewal(db, order, history.renewals.at(-1));
          const manualCorrections = db.prepare<[string], { revision: string; evidence: string }>(`
            SELECT revision,evidence FROM sales_corrections WHERE orderId=? AND revision IS NOT NULL ORDER BY createdAt,rowid`).all(order.orderId);
          const correctionHistory = db.prepare<[string], { revision: string; predecessorRevision: string | null;
            agreementText: string | null; deadline: string | null; agreementEvidence: string | null; createdAt: number }>(`
            SELECT revision,predecessorRevision,agreementText,deadline,agreementEvidence,createdAt
            FROM sales_correction_history WHERE orderId=? ORDER BY createdAt,rowid`).all(order.orderId);
          return { ...order, ...history, cancellation, manualCorrections, correctionHistory, agreementStatus: acceptedAgreement(order).status,
            renewalQuoteId: pending?.quote?.id, renewalReplyId: pending?.reply?.id };
        }),
      };
    })) ?? [];
    const history = new Map(salesOrderHistory().map(order => [order.orderId, order.leadId]));
    const orders = history.size ? (await reports.list()).flatMap(order => {
      const leadId = history.get(order.id);
      return leadId ? [{ ...order, leadId }] : [];
    }) : [];
    let chiefConfigured = false;
    let automatic = false;
    try {
      const config = loadAgent(agentDirectory(chiefId));
      chiefConfigured = true;
      requireChiefDispatch();
      automatic = canRunUnattended(config);
    } catch {}
    const business = businessSalesStatus();
    const gmail = mailStatus();
    const mailbox = business.connected ? { connected: business.mailboxActive, email: business.email } : gmail;
    const accepted = groupServiceBuyers(withFinanceDatabase(db => growthAccounting(db).accepted()), orders);
    const acceptedReferences = new Set(accepted.map(sale => sale.reference));
    const attribution = salesDemandAttribution();
    const acceptedOrders = new Set(orders.filter(order => order.state === "delivered" &&
      acceptedReferences.has(order.invoiceId)).map(order => order.id));
    const experiments = salesDemandHistory().map(test => ({
      ...test,
      deadlineAt: test.startedAt + 14 * 86_400_000,
      paidCustomers: new Set(attribution.filter(link => link.experimentId === test.id &&
        acceptedOrders.has(link.orderId)).map(link => link.organizationId)).size,
    }));
    const outcomes = salesOutcomes();
    const cardCheckoutEnabled = process.env.ARCHIPELAGO_ONLINEPAY_LIVE === "1";
    return {
      leads: leads.map(lead => {
        const account = lead.messages.find(message => message.account)?.account ?? lead.enquiry?.account;
        const connected = account ? [mailbox.connected ? mailbox.email : null, gmail.connected ? gmail.email : null].includes(account) : mailbox.connected;
        const isSuppressed = Boolean(lead.email && readSales(db => suppressed(db, lead.email!)));
        return { ...lead, available: salesActions(lead, {
          orders: new Map(orders.map(order => [order.id, order])), outcomes,
          connected, suppressed: isSuppressed, cardCheckoutEnabled, demandEnabled: Boolean(experiments[0] && !experiments[0].blocker),
        }) };
      }), summary: salesSummary(), retention: repeatBusinessSummary(orders), offset, search: salesSearchStatus(), brave: sharedBraveConnection(), mailbox, gmail,
      gmailConnection: sharedMailConnection(), business, offer: salesOffer, offers: salesOffers, chiefConfigured, automatic,
      experiments, experimentComparison: salesExperimentComparison, auditOfferVersions,
      customers: new Set(accepted.filter(sale => sale.kind !== "product").map(sale => sale.customerId)).size,
      outcomes, opportunities: salesOpportunities(),
      cardCheckoutEnabled,
      businessIdentityConfigured: Boolean(withFinance(finance => finance.invoiceTaxEvidence())),
      orders: withFinance(finance => orders.map(order => {
        const route = finance.cardRoute(order.invoiceId);
        return { id: order.id, state: order.state, amountCents: order.amountCents,
          cardReference: route?.merchantReference ?? null };
      })),
    };
  }
  const input = fields(payload);
  const result = await withSalesLock(fleetDirectory(), async lease => {
    if (input.action === "connect-business") {
      return connectBusinessSales(lease, salesText(input.key, "Composio project API key", 512));
    }
    if (input.action === "configure-business") return configureBusinessSales(lease, {
      market: input.market, enabled: input.enabled, allowance: input.allowance, approved: input.approved,
    });
    if (input.action === "provision-business-inbox") return provisionBusinessInbox(lease, input.approved);
    if (input.action === "recover-business-inbox") return recoverBusinessInbox(lease);
    if (input.action === "match-business-cost") return matchBusinessCost(lease, input);
    if (input.action === "reconcile-inbox-cost") {
      if (!Object.hasOwn(input, "reference")) return reconcileInboxCost(lease);
      if (typeof input.reference !== "string") throw new Error("Select an outstanding inbox charge.");
      return reconcileInboxCost(lease, input.reference);
    }
    if (input.action === "renew-business-inbox") return renewBusinessInbox(lease, input.approved);
    if (input.action === "acknowledge-business-cost") {
      acknowledgeBusinessCost(lease, input.approved);
      return businessSalesStatus();
    }
    if (input.action === "connect-mail") {
      if (!origin) throw new Error("Open Sales on this computer.");
      return { url: beginMailSignIn(origin, salesText(input.clientId, "Google OAuth client ID", 512),
        salesText(input.clientSecret, "Google OAuth client secret", 512)) };
    }
    if (input.action === "save-search") return saveSalesSearch({ key: input.key, market: input.market, enabled: input.enabled });
    if (input.action === "discover") return discoverSalesLeads(lease);
    if (input.action === "restart-demand-test") return restartSalesDemandTest(input);
    if (["record-demand-evidence", "record-demand-time", "close-demand-test", "link-demand-organization"].includes(String(input.action))) {
      return recordDemandEvidence(input);
    }
    if (input.action === "check-replies") return { added: await checkReplies(lease, true) };
    if (input.action === "add-lead") {
      const added = addSalesLead({ organization: input.organization, sourceUrl: input.sourceUrl, evidence: input.evidence, buyerRequest: input.buyerRequest === true });
      return added;
    }
    if (input.action === "check-sent") return checkSentDraft(input, lease);
    if (input.action === "card-checkout") return linkCardCheckout(input);
    if (input.action === "send") return sendApprovedDraft(input, lease);
    const id = salesText(input.id, "lead ID", 80);
    if (input.action === "export-report") {
      const { format } = input;
      if (format !== "printable" && format !== "csv" && format !== "json") throw new Error("Choose a report format.");
      const orderId = salesText(input.orderId, "order ID", 64);
      const inputFingerprint = salesText(input.inputFingerprint, "approved inputs", 64);
      const revision = input.revision === undefined ? undefined : salesText(input.revision, "correction revision", 32);
      return { content: await records.exportReport({ leadId: id, orderId, inputFingerprint, revision }, format) };
    }
    if (input.action === "preview-retention") return previewRetention(id);
    if (input.action === "remove-records") return removeSalesRecords(lease, id, input);
    if (input.action === "qualify") {
      if (input.approved !== true) throw new Error("Confirm the recipient gave permission to receive this offer.");
      const contact = salesLead(id);
      const mailbox = verifiedMailbox(contact.enquiry?.account ?? contact.consentSender);
      const lead = qualifySalesLead(id, input.email, input.consent, input, mailbox.email);
      queueSalesReview(`qualified-${lead.id}`, "A qualified sales contact is ready. Prepare a specific draft for owner review using the approved supplier audit offer and recorded evidence.", undefined, lead.id);
      return lead;
    }
    if (input.action === "decline") return closeSalesLead(id);
    if (input.action === "record-opportunity") return records.recordOpportunity(id, input);
    if (input.action === "cancel-order") return cancelSalesOrder(id, salesText(input.orderId, "order ID", 64), input);
    if (input.action === "draft") return defaultSalesDraft(id, catalogCurrency(input.currency), typeof input.dueDate === "string" ? input.dueDate : null);
    if (input.action === "set-quote-due-date") return setDraftPaymentDueDate(id, salesText(input.draftId, "draft ID", 80), input.dueDate);
    if (input.action === "replace-draft") {
      const draftId = salesText(input.draftId, "draft ID", 80);
      const sender = salesMessageKind(draftId) === "repeat" ? verifiedMailbox(salesMailAccount(draftId)).email : null;
      return replaceSalesDraft(id, draftId, sender);
    }
    if (input.action === "draft-renewal" || input.action === "renew-agreement") {
      const orderId = salesText(input.orderId, "order ID", 64);
      if (input.action === "draft-renewal") return renewAgreement(id, orderId);
      if (input.approved !== true) throw new Error("Confirm the buyer agreed to the updated terms.");
      return renewAgreement(id, orderId, salesText(input.replyId, "buyer reply ID", 200));
    }
    if (input.action === "draft-repeat") {
      if (input.approved !== true) throw new Error("Confirm the buyer requested another offer.");
      return repeatSalesDraft(id, salesOfferTerms(input.offer, input.period), catalogCurrency(input.currency), typeof input.dueDate === "string" ? input.dueDate : null);
    }
    if (input.action === "draft-delivery") {
      const orderId = salesDeliveryOrder(id, input.orderId);
      const order = await records.order({ leadId: id, orderId });
      if (input.restoreFiles === true) {
        const accepted = salesLead(id).orderHistory.find(entry => entry.orderId === orderId);
        if (!accepted || !["queued", "delivering"].includes(order.state)) throw new Error("Choose an active paid report.");
        await issueAcceptedInvoice(id, { ...input, replyId: order.acceptance.id, offer: accepted.offer,
          period: accepted.period, offerVersion: order.version, currency: order.currency, contract: order.contract });
      }
      const report = await reports.prepareDelivery(orderId);
      if (!report.audit) throw new Error("Review the original approved exports before drafting the report.");
      return draftSalesDelivery(id, orderId, report.recipient, report.audit, report.artifact);
    }
    if (input.action === "record-outcome") {
      const orderId = salesText(input.orderId, "order ID", 64);
      if (input.followUpPermission) verifiedMailbox(salesLead(id).consentSender);
      return records.recordOutcome({ leadId: id, orderId }, input);
    }
    if (input.action === "draft-correction") return draftCorrection(id, input);
    if (input.action === "invoice") return issueAcceptedInvoice(id, input);
    throw new Error("Choose a sales action.");
  });
  if (result === undefined) throw new Error("A sales action is running. Try again shortly.");
  return result;
}
