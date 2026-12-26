import type { ChiefModelSelection } from "../inference/chief-models.js";
import { readCommandFinance } from "./command-finance.js";
import { portfolioEnabled, readPortfolio } from "./command-portfolio.js";
import { resolveCommand, type CommandInput, type CommandSubject } from "./command-resolver.js";

type ReadRequest = CommandInput & {
  modelSelection: ChiefModelSelection | null;
  workMode: string;
  attachments?: unknown;
};
const financeSubjects = new Set<CommandSubject>(["earnings", "payments", "spendable", "payouts", "goals"]);

// Called with the authenticated scope after admission checks for an existing receipt.
// An unsupported read stays local. Never answer only part of an instruction.
export function answerCommandRead(
  request: ReadRequest, observedAt: number,
): ReturnType<typeof readCommandFinance> | ReturnType<typeof readPortfolio> {
  if (process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL !== "1" || request.modelSelection !== null ||
      request.workMode !== "text" || request.reference !== undefined || request.attachments !== undefined) return;
  const result = resolveCommand(request);
  if (result.status !== "resolved" || !result.operations.length) return;
  const { scope, operations } = result;
  if (scope.kind === "portfolio" && operations.every(op =>
    op.kind === "read" && !op.period && financeSubjects.has(op.subject))) {
    return readCommandFinance(scope, observedAt);
  }
  const [op] = operations;
  if (scope.kind !== "record" && operations.length === 1 && op.kind === "read" && !op.period &&
      (op.subject === "businesses" || op.subject === "portfolio") && portfolioEnabled()) {
    return readPortfolio(scope, observedAt);
  }
}
