import { financeSubjects } from "./command-routing.js";
import type { ChiefModelSelection } from "../inference/chief-models.js";
import { operatingFunds } from "./command-funds.js";
import type { LocalCommandHandler } from "./command-records.js";
import { simulateOperatingFunds } from "./command-simulation.js";
import { readCommandFinance } from "./command-finance.js";
import { portfolioEnabled, readPortfolio } from "./command-portfolio.js";
import { resolveCommand, type CommandInput } from "./command-resolver.js";

type ReadRequest = CommandInput & {
  modelSelection: ChiefModelSelection | null;
  workMode: string;
  attachments?: unknown;
};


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

// Only new, authenticated requests reach this handler. A replay returns its frozen answer.
export const answerChiefCommand: LocalCommandHandler = (request, observedAt) => {
  if (request.scope.kind !== "portfolio" || request.workMode !== "text" || request.modelSelection !== null) return;
  const funds = operatingFunds(request, observedAt);
  if (funds) return funds;
  const result = resolveCommand(request);
  if (result.status !== "resolved") return;
  const [operation] = result.operations;
  if (result.operations.length === 1 && operation.kind === "simulation") {
    return simulateOperatingFunds(operation, observedAt);
  }
  return answerCommandRead(request, observedAt);
};
