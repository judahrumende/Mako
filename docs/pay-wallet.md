# Pay

Open /pay. Create a local budget card once per business. It has a generated four-digit identifier, no payment network and no spending power outside this workspace.

## Manual funding

Use Add money to record funds already set aside outside the business budget. Supply a unique bank reference. Review, tap or drag the card, then choose Record. Pay Chief moves recorded funds to the shared operating budget. It increases starting capital, preserves the spending policy and leaves purchase approvals in place. It does not change an AI provider cap, create customer revenue or send a bank payment. The wallet and receipt journal share the finance database. Check Receipts before repeating an interrupted operation.

## Stripe on a Mac

Stop the regular dashboard first. Double-click **Start with Stripe.command** for the main business. This uses the Swift compiler from Xcode Command Line Tools. The first launch prompts in Terminal for a hidden server key. Use a sandbox key from https://dashboard.stripe.com/test/apikeys. Prefer a restricted key with Customers and Checkout Sessions write access and read access to Payment Intents, Setup Intents and Payment Methods. The launcher stores the key in macOS Keychain under Archipelago Stripe, separately for test and live. To change a key, delete the corresponding item in Keychain Access and restart. The startup check reads one page of Checkout Sessions. It does not verify write permissions. A rejected key remains in Keychain until removed.

Use the same Stripe account for each mode. In Pay, create a budget card once and choose Add money → Save a card on Stripe. Complete setup on Stripe, return and check status. Use only Stripe test cards in test mode. Live mode requires the eligibility and explicit environment switch below. Additional businesses and the isolated demo do not inherit this connection.

For available funds choose Pay Chief → amount → Review. Tapping the card now confirms allocation. Dragging still opens a separate confirmation. A bank card top-up is a separate Stripe Checkout transaction and may need authentication.

## Optional hosted card setup

The default is manual. The supplied disposable preview deliberately blocks external connections. For a separate local dashboard, provide ARCHIPELAGO_PAY_STRIPE_SECRET via its server environment using a Stripe test secret. Keep it out of the repository, browser and chat. Restart the dashboard and use Pay → Add money → Save a card on Stripe. The hosted form collects the card details. On return select Check status to verify the saved card. Subsequent card funding starts with the saved card choice, amount and tap. Stripe handles final payment approval. Check status again after returning. A cancelled session can be reopened or expired. Test payments never credit capital.

A live secret is ignored unless ARCHIPELAGO_PAY_APPROVED_LIVE=1. This is a separate optional integration from Westpac customer invoicing. Do not enable it unless the processor explicitly permits the intended wallet funding, merchant and payer relationship. A self-payment to a personal merchant account must not be assumed eligible. Never use real cards in the preview. No live provider acceptance has been verified.

For live payments, the server checks its own session, mode, customer, currency, amount and capture. Wait for bank settlement and record the actual net funds once using a unique reference. Settlement is an owner attestation. Refunds, disputes, adjustments, bundled payouts and bank reconciliation require manual review. Neither provisioning nor a captured payment grants the Chief additional spending authority until funds are recorded and allocated.

## Local checks

Run pnpm build:workspace, pnpm typecheck and node --import tsx on scripts/verify-pay.mjs, scripts/verify-pay-hosted.mjs and scripts/verify-tab-navigation.mjs. Hosted checks use mock responses only.
