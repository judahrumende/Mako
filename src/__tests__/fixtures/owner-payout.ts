import { withFinance } from "../../manual-finance.js";
import { reconcileOwnerPayout } from "../../operating-expense-service.js";
import type { PayoutStatement, PayoutStatements } from "../../owner-payout-evidence.js";

const credits = new Map<string, PayoutStatement>();

function provider(row: PayoutStatement): PayoutStatements {
  return {
    verifiedOwnerDestination: () => row.destination,
    businessStatement: () => row.kind === "debit" || row.kind === "recovered" ? row : null,
    ownerStatement: () => row.kind === "credit" || row.kind === "return" ? row : null,
  };
}

export function recordFixtureOwnerPayout(input: { id: string; amountCents: number; at: number; evidence: string; verified: boolean }) {
  const bank = withFinance(finance => finance.bank());
  if (!bank) throw new Error("Fixture receiving account missing.");
  const destination = bank.bsb + ":" + bank.accountNumber;
  const base = { transferId: input.id, amountCents: input.amountCents, at: input.at, currency: "AUD", destination };
  const debit = { ...base, kind: "debit", statementId: "out-" + input.id };
  const credit = { ...base, kind: "credit", statementId: "in-" + input.id };
  reconcileOwnerPayout(provider(debit), "business", debit.statementId);
  reconcileOwnerPayout(provider(credit), "owner", credit.statementId);
  credits.set(input.id, credit);
}

export function reverseFixtureOwnerPayout(id: string, _evidence: string) {
  const credit = credits.get(id);
  if (!credit) throw new Error("Fixture credit missing.");
  const row = { ...credit, kind: "return", statementId: "return-" + id, at: Date.now() };
  return reconcileOwnerPayout(provider(row), "owner", row.statementId);
}
