# First paid report plan

## What blocks the first sale

| Area | Evidence | Decision |
| --- | --- | --- |
| Setup | `DOCUMENTATION.md` calls `pnpm demo:portfolio`. The command returns “not found”; `src/dashboard/server.ts` already binds to loopback. | Restore the package command. Verify the home and local fleet API over HTTP. |
| Operating funds | `src/agent/provider.ts` uses provider credentials. The existing revenue code verifies receipts and holds no signer. | Fund inference through provider billing. For an OpenRouter pilot, use one capped, non-resetting key and disable auto-refill. Receive Base USDC at an owner-controlled address. Use a separate receiving address per agent if useful for treasury reconciliation. Document the distinction and keep owner deposits out of reported sales. |
| Demand | `report-offer.json` configures a consenting buyer, but the code has no lead channel or evidence of willingness to pay. | Start with one buyer the owner can reach and one fixed-scope report. Offer a sample with approved data. Set a price and acceptance criteria before coding checkout, and judge demand on paid orders and repeat purchases. |
| Invoice and intake | `orders accept` prints private order data, including the prompt and recipient. A submitted payment goes through the unattended supervisor. | Export a narrow customer invoice. Add explicit verification for the operator using the same chain ledger, transaction claims and once-only job key. Keep asynchronous intake for connector users. |
| Delivery | `order-operations.ts` needs a separately hosted idempotent connector. | Allow the operator to review and send a pinned artifact for one customer, then record a receipt. Preserve automatic delivery for existing deployments. |
| Margin and exceptions | `orders show` reports known and unknown inference costs. It does not include hosting, inputs, fees, owner review time or refunds. | Keep contribution margin provisional until costs are reconciled. Agree on a delivery deadline and a refund procedure before taking funds. Make no claim of profitability from fixture results. |

## Options researched

- [OpenRouter credit limits](https://openrouter.ai/docs/api/reference/limits) distinguish the account balance from each key's cap. A wallet balance cannot pay for inference in this runtime. An inference key with a lifetime cap is a simpler allocation mechanism than giving the model a wallet or billing credentials.
- [Circle's USDC contract list](https://developers.circle.com/stablecoins/usdc-contract-addresses) confirms the native Base contract and a different testnet contract. [Base finality](https://docs.base.org/specifications/transactions/transaction-finality) distinguishes inclusion from finality. Keep the existing Base-mainnet checks. A successful wallet UI alone does not authorize report work.
- [Stripe Payment Links](https://docs.stripe.com/payment-links) give card buyers a hosted payment page. For a named customer, Stripe Invoicing is another option. Either would need a new verified settlement path before it can unlock jobs in this app. Prefer it if buyer interviews show a card requirement.
- [x402](https://docs.x402.org/introduction) solves programmatic payment for HTTP resources. It is a possible fit for repeat machine purchasers. It does not find the first buyer and would require a public paid endpoint or another service.
- [SBA market research and break-even guidance](https://www.sba.gov/business-guide/plan-your-business/market-research-competitive-analysis) separates direct buyer validation from secondary research and lists alternative pricing and costs as inputs. Test whether a buyer pays for a specific report. Estimate contribution from the paid price minus variable costs, then compare it with fixed costs.

## Implementation shape

One option was to ship a delivery service and require unattended inference for every order. That would introduce hosting, credentials, retries and email delivery before there is a paying customer. The chosen option adds explicit operator commands to the existing CLI. The existing `ReportOrder` and revenue schemas stay authoritative.

The public invoice contains order and invoice IDs, payer, payee, amount, and network and token identifiers. It is available only after issuance. Manual payment calls the same `settle` operation as automatic intake. It requires unattended work to be off and does not start a worker. Serialize retries with the report tick so a finished check cannot overwrite a reset. For manual delivery, reserve a connector ID outside the automatic connector's namespace. `prepare-delivery` returns the recipient and stored artifact only after a successful job. `record-delivery` requires that reservation and keeps the first receipt. The supervisor excludes reserved manual orders. Reopening the database preserves both the artifact and the delivery choice.

Acceptance gates: the documented dashboard serves the local UI; fixture invoices exclude private data; unfinalized payment queues nothing; one finalized payment creates one job; the worker produces a report; manual delivery preserves and records the artifact; retries do not create another job or overwrite the receipt. Check automatic delivery regression and run the full suite. A fixture can prove the path before spend; one real customer paying and accepting a report is the commercial gate.
