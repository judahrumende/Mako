# Formal verification skill for report-order payment gate

- [x] Read the Principles section of poteto-mode and the verification-skill instructions.
- [x] Frame target, falsifiable property, scope, rigor, and blockers.
- [x] Run and record the current report-order test baseline.
- [x] Add a deterministic bounded trace check against the real TypeScript order store.
- [x] Prove the check catches a broken payment gate on a disposable source copy.
- [x] Write the cold-start project skill with coverage, run command, bounds, and sync record.
- [x] Run the new skill from its written instructions and confirm the original code passes.
- [x] Record findings and remaining verification limits.

## Results

- Existing baseline: `src/__tests__/orders.test.ts`, 5 tests passed.
- New check: 256 four-action traces passed against the real order and finance stores.
- Mutation check: removing the payment guard in a temporary copy caused the new check to fail; the unchanged repository source passed after the temporary copy was deleted.
- Build: `PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm build` passed.
- Graph: `graphify update .` completed. Community labels need a refresh.
- No formal model checker ran because Java and TLC are unavailable.
- No product code changed. The source files covered by the skill are untracked in this checkout, so the current Git HEAD is not a valid sync commit.

## Framing

Target: `createOrderStore` payment-to-queue boundary, with the bank receipt authority in `financeStore`.

Property: every report job enqueue observes an exact, active payment for that invoice. No report work is queued for an unpaid, short-paid, or reversed invoice.

Harm: an unpaid or reversed customer request can consume provider budget and delivery effort.

Scope: five source functions across `src/orders.ts` and `src/manual-finance.ts`, one test harness, one project-local skill. Estimate: one small Vitest file, one skill page, and one disposable mutation check.

Rigor: high at the payment boundary. No customer messages, real bank records, or live provider calls are used.

Blocker: Java/TLC is not installed. Use exhaustive bounded action sequences against the real TypeScript order store, not a hand-written model. This is a bounded executable check, not an unbounded proof.

Definition of done: `pnpm exec vitest run src/__tests__/report-order-pay-gate.test.ts` passes on the current code; it fails when the unpaid-payment guard in a disposable copy of `src/orders.ts` is removed; it passes again against the untouched repository source; and `.claude/skills/report-order-pay-gate/SKILL.md` accurately states its coverage and limitations.
