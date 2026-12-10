import { agentDirectory, loadAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { issueDashboardOrder, runOrders } from "../order-operations.js";
import { salesInvoiceTexts } from "../sales.js";

export async function manualPayments(agent: string | null, payload?: unknown) {
  if (agent !== null) loadAgent(agentDirectory(agent));
  if (payload === undefined) {
    const overview = withFinance(finance => ({
      bank: finance.bank() ?? null,
      budget: finance.budget(),
      purchases: finance.purchases().filter(request => agent === null || request.agent === agent),
    }));
    const orders = agent === null ? [] : await runOrders(agent, ["list"]);
    if (agent === "chief-of-staff" && Array.isArray(orders)) {
      const texts = new Map(salesInvoiceTexts().map(row => [row.orderId, row.body]));
      return { ...overview, orders: orders.map(order => {
        const body = texts.get(order.id);
        return { ...order, invoiceText: order.cardReference && !body?.includes(order.cardReference) ? null : body ?? null };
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
        return runOrders(agent, ["confirm-payment", fields.id, fields.statementId, fields.amount, fields.date]);
      }
      break;
    case "prepare-delivery":
      if (agent !== null && typeof fields.id === "string") return runOrders(agent, ["prepare-delivery", fields.id]);
      break;
    case "retry":
      if (agent !== null && typeof fields.id === "string") return runOrders(agent, ["retry", fields.id]);
      break;
    case "reverse":
      if (agent !== null && typeof fields.id === "string" && typeof fields.reason === "string" && fields.confirmed === true) {
        return runOrders(agent, ["reverse-payment", fields.id, fields.reason]);
      }
      break;
    case "record-delivery":
      if (agent !== null && typeof fields.id === "string" && typeof fields.receipt === "string") {
        return runOrders(agent, ["record-delivery", fields.id, fields.receipt]);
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
