# Fulfill a paid report

Launch a disposable dashboard using the [verify skill](../SKILL.md). Use fixture account details and a fixture statement ID. Do not submit a real payment.

1. Open an agent’s **Money** section. Enter fixture details in **Westpac deposit details**, then create a AUD 25.00 invoice for a fixture buyer.
2. Open the invoice. Check that the amount and Westpac details match. Check that the payment reference appears in both the invoice number and payment instructions.
3. Try to confirm AUD 24.99. Check that the confirmation fails and the invoice still awaits payment.
4. Confirm AUD 25.00 with the fixture statement ID. Check the new **Paid · Work queued** state. Reload the page and use `cli revenue --agent ID` to check that one receipt is present.

For recovery and delivery checks, run `verify_env node scripts/verify-standalone.mjs --reports`. Require exit zero. The script confirms a fixture deposit, retries order queuing, checks a pinned manual delivery, and runs a worker that proposes a purchase. Run it again with `--catalog-reports` to check that a pinned catalog comparison completes without a model call.
