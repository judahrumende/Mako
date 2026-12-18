import { createHash } from "node:crypto";
import type { ConversationExecutionContext, ConversationTool } from "./conversation-tools.js";
import { cancelExpenseRenewal, operatingExpensePosition, requestOperatingExpense } from "../operating-expense-service.js";

export function operatingExpenseTools(options: Pick<ConversationExecutionContext, "scope" | "jobId" | "active" | "beforeEffect">): ConversationTool[] {
  if (options.scope.agentId !== "chief-of-staff") return [];
  const guard = () => { options.active(); options.beforeEffect(); };
  return [{
    definition: { type: "function", function: {
      name: "operating_expense_status",
      description: "Read verified Owner allocations, funded operating capacity and recorded expense requests. Unknown funds cannot authorize spending.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    } }, advertised: true,
    run: () => JSON.stringify(operatingExpensePosition() ?? { configured: false }),
  }, {
    definition: { type: "function", function: {
      name: "request_operating_expense",
      description: "Record a bounded operating expense for Owner review. Give the exact service, purpose, scope, currency, amount and cap in cents, due date as Unix milliseconds or zero, and a free alternative if available. This never pays or creates a subscription.",
      parameters: { type: "object", additionalProperties: false,
        required: ["service", "purpose", "scope", "currency", "amountCents", "capCents", "dueAt", "alternative"],
        properties: { service: { type: "string" }, purpose: { type: "string" }, scope: { type: "string" },
          currency: { type: "string", enum: ["AUD", "USD"] }, amountCents: { type: "integer" }, capCents: { type: "integer" },
          dueAt: { type: "integer" }, alternative: { type: "string" } } },
    } }, advertised: true,
    run: raw => {
      if (raw.length > 4000) throw new Error("Expense request too large.");
      const input = JSON.parse(raw) as Record<string, unknown>;
      const id = createHash("sha256").update(JSON.stringify([options.scope.agentId, options.jobId, input.service, input.scope, input.dueAt])).digest("hex");
      guard();
      const row = requestOperatingExpense({ ...input, id, agent: options.scope.agentId,
        dueAt: input.dueAt === 0 ? null : input.dueAt, alternative: input.alternative === "" ? null : input.alternative });
      return JSON.stringify({ id: row.id, status: row.status, decision: row.decision, payment: "unverified" });
    },
  }, {
    definition: { type: "function", function: {
      name: "stop_operating_renewal",
      description: "Stop future Archipelago renewal requests for a recorded schedule. This does not cancel a provider subscription. Check the provider cancellation separately through an authorized route.",
      parameters: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } },
    } }, advertised: true,
    run: raw => {
      if (raw.length > 1000) throw new Error("Invalid renewal request.");
      const { id } = JSON.parse(raw) as { id?: unknown };
      if (typeof id !== "string" || id.length > 128) throw new Error("Invalid renewal identity.");
      guard();
      return JSON.stringify(cancelExpenseRenewal(id));
    },
  }];
}
