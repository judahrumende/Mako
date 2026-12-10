# First paid report

- [x] Read poteto-mode principles.
- [x] Frame the audit. Inspect setup, funds, customer intake, payment, fulfillment and cost evidence. Capture the test baseline.
- [x] Design the workflow. Compare native USDC, hosted card checkout and x402 against a single customer pilot. Compare automated-only fulfillment with an operator path.
- [x] Run the loop.
  - [x] Restore the documented dashboard command. Check the actual loopback home and fleet API.
  - [x] Exercise the CLI with a local Base RPC and inference fixture. Prove it fails at the missing invoice command before implementing the pilot.
  - [x] Ship the customer invoice view and explicit manual payment verification alongside the existing supervisor path.
  - [x] Pin manual and automated fulfillment mutually exclusively, keep the reviewed report stable and make receipt recording retry-safe.
  - [x] Document funding, offer, delivery and actual margin checks. Run the fixture end to end and regressions.
  - [x] Repair dependencies and the creator CLI imports that a clean Node 22 install exposed.
  - [x] Address review findings for manual-mode enforcement, retry serialization, and durable enqueue recovery.
- [x] Keep the audit trail in `first-paid-report.tsv`.
- [x] Verify and hand back.
- skip: Explicit cross-model reviewer selection is unavailable without a user-specified model. An independent reviewer ran with the inherited model.
- skip: Account creation, live funds, customer contact and deployment require the owner's accounts and approval. They are outside the local proof.
