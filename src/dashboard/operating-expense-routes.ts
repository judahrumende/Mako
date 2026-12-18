import { operatingExpensePosition, decideOperatingExpense, settleOperatingExpense, reverseOperatingExpense, recordOwnerPayout, reverseOwnerPayout, approveRecurringExpense, cancelExpenseRenewal, cancelExpenseReservation, awaitExpenseStatement } from "../operating-expense-service.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

export const operatingExpenseRoutes: RouteHandler = async ({ request, response, pathname }) => {
  if (pathname !== "/api/operating-expenses") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  if (request.method === "GET") {
    try { return sendJson(response, 200, operatingExpensePosition() ?? { configured: false, expenses: [] }); }
    catch { return sendJson(response, 503, { error: "Operating funds could not be verified." }); }
  }
  if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });
  try {
    const body = await readJsonBody(request);
    if (!body || typeof body !== "object") throw new Error("Invalid request.");
    const input = body as Record<string, unknown>;
    if (input.confirm !== true) throw new Error("Confirm the recorded decision first.");
    if (input.action === "await-statement" && typeof input.id === "string" && input.initiated === true) {
      return sendJson(response, 200, awaitExpenseStatement(input.id));
    }
    if (input.action === "decide" && typeof input.id === "string" && (input.decision === "approved" || input.decision === "declined")) {
      return sendJson(response, 200, decideOperatingExpense(input.id, input.decision));
    }
    if (input.action === "recurring" && typeof input.id === "string" && (input.cadence === "monthly" || input.cadence === "yearly")) {
      return sendJson(response, 200, approveRecurringExpense(input.id, input.cadence));
    }
    if (input.action === "cancel-renewal" && typeof input.id === "string") {
      return sendJson(response, 200, cancelExpenseRenewal(input.id));
    }
    if (input.action === "release" && typeof input.id === "string" && input.noPaymentInitiated === true) {
      return sendJson(response, 200, cancelExpenseReservation(input.id, true));
    }
    if (input.action === "settle" && typeof input.id === "string" && typeof input.evidence === "string" && input.verified === true) {
      return sendJson(response, 200, settleOperatingExpense(input.id, input.evidence));
    }
    if (input.action === "reverse-expense" && typeof input.id === "string" && typeof input.amountCents === "number" &&
        (input.currency === "AUD" || input.currency === "USD") && typeof input.at === "number" &&
        typeof input.evidence === "string" && input.verified === true) {
      return sendJson(response, 200, reverseOperatingExpense({ id: input.id, amountCents: input.amountCents,
        currency: input.currency, at: input.at, evidence: input.evidence, verified: true }));
    }
    if (input.action === "payout" && typeof input.id === "string" && typeof input.amountCents === "number" &&
        typeof input.at === "number" && typeof input.evidence === "string" && input.verified === true) {
      return sendJson(response, 200, recordOwnerPayout({ id: input.id, amountCents: input.amountCents,
        at: input.at, evidence: input.evidence, verified: true }));
    }
    if (input.action === "reverse-payout" && typeof input.id === "string" && typeof input.evidence === "string" && input.verified === true) {
      return sendJson(response, 200, reverseOwnerPayout(input.id, input.evidence));
    }
    throw new Error("Invalid expense action.");
  } catch (error) {
    return sendJson(response, 400, { error: error instanceof Error ? error.message : "Could not save the decision." });
  }
};
