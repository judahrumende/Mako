import { agentDirectory, loadAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { bankPayment, issueDashboardOrder, orderOperations } from "../order-operations.js";
import { salesInvoiceTexts } from "../sales.js";

export async function manualPayments(agent: string | null, payload?: unknown) {
  if (agent !== null) loadAgent(agentDirectory(agent));
  if (payload === undefined) {
    const overview = withFinance(finance => ({
      bank: finance.bank() ?? null,
      budget: finance.budget(),
      purchases: finance.purchases().filter(request => agent === null || request.agent === agent),
    }));
    const orders = agent === null ? [] : await orderOperations(agent).list();
    if (agent === "chief-of-staff") {
      const texts = new Map(salesInvoiceTexts().map(row => [row.orderId, row]));
      return { ...overview, orders: orders.map(order => {
        const invoice = texts.get(order.id);
        const matches = order.cardReference ? invoice?.paymentRoute === "card" && invoice.cardReference === order.cardReference
          : invoice?.paymentRoute === "bank";
        return { ...order, invoiceText: matches ? invoice?.body ?? null : null };
      }) };
    }
    return { ...overview, orders };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("action" in payload)) {
    throw new Error("Choose a finance action.");
  }
  const fields = Object.fromEntries(Object.entries(payload));
  switch (payload.action) {
    case "bank":
      return withFinance(finance => finance.saveBank(fields));
    case "budget":
      return withFinance(finance => finance.saveBudget(fields));
    case "issue":
      if (agent !== null) return issueDashboardOrder(agent, fields);
      break;
    case "confirm":
      if (agent !== null && typeof fields.id === "string" && typeof fields.statementId === "string" &&
          typeof fields.amount === "string" && typeof fields.date === "string" && fields.confirmed === true) {
        return orderOperations(agent).settle(fields.id, bankPayment(fields.statementId, fields.amount, fields.date));
      }
      break;
    case "prepare-delivery":
      if (agent !== null && typeof fields.id === "string") return orderOperations(agent).prepareDelivery(fields.id);
      break;
    case "retry":
      if (agent !== null && typeof fields.id === "string") return orderOperations(agent).retry(fields.id);
      break;
    case "reverse":
      if (agent !== null && typeof fields.id === "string" && typeof fields.reason === "string" && fields.confirmed === true) {
        return orderOperations(agent).reverse(fields.id, fields.reason);
      }
      break;
    case "record-delivery":
      if (agent !== null && typeof fields.id === "string" && typeof fields.receipt === "string") {
        return orderOperations(agent).recordDelivery(fields.id, fields.receipt);
      }
      break;
    case "approved":
    case "declined":
    case "paid": {
      const status = payload.action;
      if (typeof fields.id === "string") {
        const id: string = fields.id;
        return withFinance(finance => finance.decide(id, status, fields.actualCents));
      }
      break;
    }
  }
  throw new Error("Check the fields and explicitly confirm the action.");
}
