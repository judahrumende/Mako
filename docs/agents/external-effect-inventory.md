# External-effect inventory and evidence contract

Baseline inventory reviewed: public `main` commit `03fc6333f6fe9a7ff995f38163a1071772909229`.
The service-contract addendum below was cross-checked against public `main`
commit `44c16a8fc14c5cbc40dd5afb3109cb554ca205cf`; other rows retain the
baseline snapshot date until separately reviewed.
This is source and fixture evidence only. No live providers, credentials, external
effects, or customer records were accessed. Provider behavior below is called
verified only where code and fixture assertions establish the local contract;
that does not establish live provider behavior.

## Evidence contract

For each effect, retain evidence in its owning domain rather than introducing a
cross-domain ledger. The minimum evidence tuple is:

1. **Intent identity** — stable operation/attempt ID and owner record (Job,
   order, message, Business, or approved Worker proposal).
2. **Exact binding** — provider, mode/account, target/recipient, immutable
   payload or fingerprint, version/revision, and the parameters that were
   reviewed. Do not infer equivalence from a matching name alone.
3. **Authority** — permission/consent and expiry, owner approval, current
   mandate/offer revision, pause/lockdown and eligibility checks at the last
   safe point before dispatch.
4. **Reservation** — amount/capacity and reference recorded atomically with
   intent where the domain supports it; identify cross-store transactions where
   that is not atomic.
5. **Dispatch and receipt** — distinguish not dispatched, provider-rejected,
   acknowledged, and unknown. Persist provider request/resource IDs and
   observed time when returned. A missing response is unknown, never proof of
   absence.
6. **Completion/reconciliation** — exact read-back or independent evidence,
   correction/reversal history, the actor and time of manual resolution, and
   whether completion authorizes the next effect. Keep test, fixture, local,
   and live observations separate.

Before/after-crash tests should assert durable state and externally observable
effect count at each boundary: before intent, after intent/before request,
provider commit/before response, response/before local receipt, and receipt
before downstream completion. Replay only when the provider documents a
matching idempotency scope/window or the owner domain proves safe absence.

## Traceability matrix

| Effect | Owner and binding | Reservation / authority | Receipt and recovery | Evidence / limits |
| --- | --- | --- | --- | --- |
| OpenAI Responses API and OpenRouter model calls | `provider_usage.attempt_id`; provider/model, purpose, Job and token/cost evidence. OpenAI also records provider response ID and returned usage. | OpenAI token count and local monthly/per-request budget checks precede dispatch; provider usage row and managed budget reservation are committed first. `provider-usage.ts` refuses unrelated pending/unresolved attempts. | Definitive error statuses reject the attempt. Transport/stream/usage ambiguity becomes `unresolved`, blocks future inference, and requires operator reconciliation by attempt ID; no automatic repeat. | `chatgpt.ts:139-215`, `openrouter.ts:135-195`, `state/provider-usage.ts:139-172,256-307`. Tests: `provider-usage.test.ts`, `openrouter.test.ts`, `parallel-execution.test.ts`. Provider-side idempotency or a provider API to resolve unknown requests is not asserted. Actual charges are unverified. |
| Paid search, inbox provisioning/renewal, and AgentMail send through Business MCP | Business private state has operation kind, exact inbox/search/message identity, allowance, and pending operation. `business-mcp.ts` pins allowed tool names and validates schemas/result envelope; this code calls MCP `client.callTool`. | `business-sales.ts:159-170` reserves published-rate mills and persists pending before dispatch; one unresolved paid operation blocks further spending. Mail send binds a stable local message ID, mailbox, recipient, subject/body and optional original reply ID/thread. | Provision/renew recovery lists provider inboxes and requires exact matching identity/expiry; no second creation is made if absent/ambiguous. Sent mail is reconciled by exact label, sender, recipient, subject, body and thread. Composio documents no retry/no backend dedupe for its `tools.execute`/`tools.proxy`/session SDK methods, but that contract does not establish behavior for this Mako MCP `client.callTool` path. | `integrations/business-sales.ts:159-179,244-327,396-413`, `business-mcp.ts:101-115,210-257`. Tests: `business-sales-state.test.ts`, `delegated-business-acceptance.test.ts`. AgentMail direct API documents idempotent inbox create with `client_id` and reply `Idempotency-Key` replay for 24h, but this Mako MCP call supplies neither; send/reply uses a custom label/header then exact read-back. No AgentMail or Composio live call was made. MCP retry/dedup behavior, Composio execution-log lookup applicability/consistency and current provider billing timing remain unverified. Search has a pending cost reservation but no provider request ID exposed by the local contract. |
| Brave discovery and paid search pages | Sales lead/discovery record and search-run owner; business searches also use the Business MCP paid operation above. | Owner enablement, bounded query cadence/allowance, and current Sales/Business scope. | Persist returned lead evidence; later qualification/consent is separate and cannot be inferred from a result. | `sales.ts`, `sales-demand.ts`, `integrations/business-sales.ts:296-305`; tests `sales-demand.test.ts`, `sales-parallel-leads.test.ts`, `business-sales-state.test.ts`. Provider-specific billable page identity, exact charge evidence and replay contract are not established for all legacy Brave paths. |
| Gmail ordinary mail, sales proposals, introductions and replies | Ordinary mail has durable draft/send intent, `send-${attempt}`, mailbox, exact recipient/subject/body, thread anchor and provider ID. Sales has message row, approved message and account; scoped introductions additionally bind Business, offer, permission evidence/expiry, mandate revision and stable buyer slot. | Ordinary mail calls `requireOrdinaryMailAuthority`; Sales rechecks contact permission, opt-out, seller binding, offer/channel revision, budget, pause and exact message at dispatch. Sales proposal is claimed as `sending` before dispatch. | Gmail send is a POST with deterministic RFC Message-ID, not a documented idempotency key. Ambiguity becomes `unconfirmed`; search Sent in the original mailbox and match exact Message-ID/payload/thread. No replacement while unknown. Denied pre-dispatch claims may return to draft; uncertain sends remain locked. | `agent/ordinary-mail-send.ts:20-73`, `state/ordinary-mail.ts:146-216`, `sales-mail.ts:416-448,620-648`, `commerce/proposal-delivery.ts:32-99`, `sales.ts:313-329`. Tests: `ordinary-mail-send.test.ts`, `scoped-introduction.test.ts`, `service-proposals.test.ts`, `sales-draft-lifecycle.test.ts`. Fixtures prove local flow only. Gmail API documents send behavior, not idempotent replay; read-back can be eventually incomplete and is not proof of no delivery. |
| Invoices and customer checkout: Stripe | Accepted-order reference, binding hash, exact seller account/ABN, buyer, amount, currency, mode, terms and session/payment IDs. | Owner approves exact order and test/live mode. Durable order binding precedes request; one provider per order. | Creation uses `mako-customer-${bindingHash}` and same parameters; application stops retrying at 23 hours because Stripe may prune idempotency keys after 24 hours. Reconciliation reads session, PaymentIntent, charge, dispute and balance transaction. Recent provider evidence is invalidated on error. | `commerce/customer-checkout.ts:174-231,233-345`; `docs/customer-checkout.md`. Tests: `customer-checkout.test.ts`, `customer-onlinepay.test.ts`. Stripe API behavior is documented by the repo as an external source reference, but no live account or live idempotency result was observed. Provider balance availability is not a bank deposit. |
| Invoices and customer checkout: PayPal | Same accepted-order binding plus merchant account and PayPal order/capture/refund IDs. | Exact order/account/currency/buyer checks. Creation has stable request ID from binding hash; capture has a separate stable request ID. | Reads authenticated order, capture, refunds and balance-affecting transaction report. Capture alone stays held; missing or mismatched report suspends release. Current app refuses new creation after five hours and requires review. | `commerce/customer-paypal.ts:55-129`, `docs/paypal-customer-checkout.md`. Tests: `customer-checkout.test.ts` (PayPal fixture cases). PayPal request-ID retention varies by endpoint; the code’s five-hour creation cutoff and capture replay behavior need to be matched against the exact endpoint/account contract. No live result established. |
| Invoices and customer checkout: Westpac OnlinePay | Accepted order owns the reference, seller ABN/entity, exact amount/currency/mode, checkout UUID and payment transaction UUID. | Explicit exact-order owner approval and live gate. A local creation claim prevents concurrent POST. | If ID is not saved, lookup by entity + merchant reference must return exactly one; 0 or multiple stays unconfirmed, no repeat POST. Reconcile transaction and related history; owner must match an existing exact bank receipt before release. | `commerce/customer-checkout.ts:174-199,397-455`, `dashboard/onlinepay.ts:101-120,317-377`, `docs/onlinepay-customer-settlement.md`. Tests: `customer-onlinepay.test.ts`, `onlinepay.test.ts`. POST has no idempotency header in source. Lookup uniqueness/consistency under provider outage and cross-store repair are unverified; fee allocation and multi-order bank batches are unsupported. |
| Bank receipts, refunds, chargebacks and customer settlement | Finance receipt/statement identity remains the bank authority; provider payment ID and exact order binding are separate evidence. | No provider capture creates a bank receipt. Exact owner match and currency/amount/reference are required; reversal/dispute suspends downstream delivery. | Provider revisions and corrections retain history; bank match links existing evidence. Refresh polls settled sessions too for later refund/dispute. | `commerce/customer-payment-ledger.ts`, `commerce/marketplace-reconciliation.ts`, `docs/customer-checkout.md`, `docs/onlinepay-customer-settlement.md`. Tests: `customer-checkout.test.ts`, `marketplace-reconciliation.test.ts`. Actual bank/provider statements and settlement were not observed. |
| Paid delivery and transmission | Order/accepted proposal plus payment, verified artifact, transmission and buyer acceptance are separate records. Exact output hash and recipient/message bind delivery; acceptance belongs to Finance. | Recheck active settlement at dispatch; do not release on checkout redirect or capture alone. | Existing delivery evidence distinguishes sent from accepted; mail uncertainty uses the same Gmail reconciliation path. | `commerce/service-delivery-evidence.ts`, `dashboard/service-delivery.ts`, `commerce/commercial-delivery-learning.ts`, `docs/commercial-operation.md`. Tests: `commercial-delivery-learning.test.ts`, `customer-checkout.test.ts`, `scoped-introduction.test.ts`. Any external transmission still depends on the Gmail contract above. |
| Accepted service contract, fulfilment and Buyer release (addendum at `44c16a8`) | `service_orders.reference` owns the accepted reply, experiment, sent quote/message, service, saved input/fingerprint and invoice; `contractHash` pins the accepted proposal terms, including revision and exact acceptance line. Without an accepted proposal it pins only that absence (a fixed digest), and the accepted-terms comparison is skipped. A fixed edition is bound through the accepted quote/message and its input. | Acceptance requires a qualified, consented lead and the exact matching reply to the current sent quote. The order is written with Sales and Finance locks. Single-deliverable automatic fulfilment runs only for paid, unready orders; milestone jobs use their per-stage payment and release path. Both paths check the accepted contract, approved service, input and active payment. | For single deliverables, the output JSON and checksum are saved only after deterministic verification. Verification failure or an edition change puts that order in review; only those two errors quarantine new offers/releases for the service, and Buyer access stays blocked. Owner resume of a single deliverable requires explicit approval/evidence, current settlement, the original input/edition and another successful verification. Buyer transmission is recorded after transport completion; this does not prove receipt or acceptance. | `commerce/service-orders.ts:102-193,282-355,394-430,441-477`; `commerce/service-quarantine.ts:4-14`; routes in `src/dashboard/service-delivery.ts` and `src/dashboard/service-routes.ts` (~123-138). Tests: `service-journey.test.ts`, `service-orders.test.ts`, `service-settlement-release.test.ts`, `service-proposals.test.ts`, `service-milestones.test.ts`. Local fixture and route coverage only. The exact bounded correction path for a Buyer issue, complete claim/attempt lineage and a process crash between local generation and durable output/checksum save were not established by this addendum; generation is local and involves no provider call. |
| Etsy publication and aggregate receipts | Campaign fingerprint binds seller identity, shop/user, mandate revision, exact listing, quantity, fee reserve, expected revenue and file hashes. | Owner review, fee approval/reservation, explicit opt-in, pause and revision rechecks; fleet lock serializes campaigns. | Persist `uncertain=phase` immediately before each write; after timeout/crash require shop review; never retry an uncertain write. GET status/receipts are rechecked, refunds/duplicates/excess excluded. | `commerce/etsy-publisher.ts:110-137,141-173,176-233`, `docs/adr/0010-marketplace-publication.md`. Tests: `etsy-publisher.test.ts`. The per-stage remote lookup/idempotency capability and live seller/fees/settlement are unverified; existing design chooses manual hold. |
| Doop canvas/frame generation | Assignment binds Business, account/slot, revision, provider canvas ID, fingerprint; frame intent binds revision/name/HTML/options/base fingerprint. | Local zero-cost creation/frame authority and slot checks; local intent written before provider write. | Canvas creation recovers by unique name + owner; frame read-back requires exactly one new matching frame and unchanged base. Uncertain results stay reserved and do not replay. | `commerce/doop-allocation.ts:215-255,270-333`, `commerce/doop-mcp.ts:18-19,45-52,97-100`. Tests: `doop-allocation.test.ts`, `doop-mcp.test.ts`. Adapter exposes create/read operations only; no publish, replace, delete or deployment contract exists. Remote uniqueness/read consistency is unverified. |
| Worker hire/publication and retirement | Worker approval binds originating Job/proposal, exact request/assignment, agent ID and funding reference. Worker files are the publication target. | Approval and growth reservation commit together before file creation; current authority/allocation is rechecked. Retirement requires publication absent and actual costs reconciled. | Startup reconciliation checks saved Worker identity and assignment after an interrupted write; confirmed file marks creation complete; unreadable/mismatched state requires owner review. Retirement is local record/accounting work, not a provider deprovision call. | `worker-approval.ts:202-247,250-317,320-338`. Tests: `business-playbook-approval.test.ts` covers interrupted/resumed creation and current authority; `automatic-delegation.test.ts` and `delegated-business-acceptance.test.ts` cover surrounding lifecycle. The full filesystem crash matrix remains a scoped evidence gap; no extra ledger is justified. |
| Investment, hosting, migration and supplier purchase | In this snapshot, money authorization, investment/budget allocation, migration and recovery are local Finance/database operations. Supplier checkout is owner-directed; no bank transfer integration or generic cloud hosting deploy client is exposed in the inspected effect owners. | Local receipts/approval and protected funds rules apply. An approved amount does not itself call a bank or supplier. | Existing local transaction receipts and explicit reconciliation; external supplier payment evidence must be separately entered/verified. Migration/restore is local state change and must retain the existing recovery/rollback procedure. | `manual-finance.ts`, `commerce/managed-budget.ts`, `worker-approval.ts`, `docs/commercial-operation.md`, `docs/marketplace-launch.md`. No external investment/hosting/migration effect was verified in this source scope. Review any future provider integration under its own adapter contract; supplier implementation belongs to #621. |

## Lifecycle entrypoint index

Each trace is bounded to the inspected owner functions; UI routes and callers
can add admission checks upstream. `Intent` names the durable owner record,
`Dispatch` the boundary call, `Receipt` the result saved or reconciled, and
`Completion` the gate that allows downstream work.

| Effect | Entry / intent | Dispatch | Receipt / completion |
| --- | --- | --- | --- |
| OpenAI and OpenRouter inference | `agent/execution-mode.ts` selects `createChatGpt`, `createOpenAi` or `createOpenRouter`; the provider implementation calls `ProviderUsageLedger.reserve` with Job/purpose/model/cost limits. | `inference/chatgpt.ts` calls Responses API; `inference/openrouter.ts` posts model request. | `ProviderUsageLedger.finish` records usage and provider response ID or error; unresolved blocks follow-up inference until reconciliation. |
| Paid Business MCP / AgentMail / Tavily | `provisionBusinessInbox`, `renewBusinessInbox`, `searchBusiness`, `sendBusinessMail` call the `paid` owner path, which persists the operation/reservation. | `businessMcpCall` validates tool schema and invokes MCP `client.callTool`. | `providerData` validates success and instant charge; paid owner clears reservation only after confirmed result. Inbox/mail can additionally read back provider identity; unknown stays pending. |
| Brave discovery | Sales search/demand functions create bounded discovery-run and lead state under current Sales scope. | `sales.ts`/`sales-demand.ts` tool adapter invokes configured Brave read/search. | Persist source evidence and lead identity; later owner permission and proposal approval are separate gates. |
| Ordinary Gmail / Sales proposal / scoped introduction | `sendOrdinaryDraft` or proposal effect resolution persists exact draft/message intent and authority/offer revision; `queueApprovedProposal` owns commercial delivery admission. | Gmail message send occurs after `requireOrdinaryMailAuthority` / Sales dispatch claim. | Provider message ID plus exact Sent match confirms send; proposal delivery continues only under verified settlement and recipient binding. |
| Stripe and PayPal checkout | `startCustomerCheckout` persists accepted binding and local creation claim. | Stripe request in `customer-checkout.ts`; `createPaypal` in `customer-paypal.ts`. | `reconcileCustomerCheckout` and `inspectPaypal` verify provider session/capture/refund/balance evidence; downstream settlement requires exact evidence, not redirect/capture alone. |
| OnlinePay checkout | `createLinkedCheckout` persists exact linked order binding and creation claim in OnlinePay path. | `customerOnlinePayRequest` makes provider POST. | `linkedCheckoutStatus`/refresh fetch provider status and history; exact-one reference match plus existing bank receipt gates release. |
| Bank receipts / settlement | Finance/manual receipt intake records the bank-owned receipt; provider checkout stays separate. | Provider refresh is a read, not a bank transfer/capture. | `customerCheckout` reconciliation links existing evidence; dispute/refund or mismatch suspends delivery. |
| Paid delivery | `queueApprovedProposal` and delivery effect resolver bind order, artifact and recipient; payment evidence is a separate prerequisite. | Delivery coordinator dispatches the existing mail transmission effect. | `serviceDeliveryAccepted` consumes acceptance evidence; sent and accepted are distinct states. |
| Etsy listing publication | `reviewEtsy` then `requestEtsy` saves approved campaign/fingerprint and fee reserve; `etsyTick` advances the persisted phase. | `etsyTick` uses Etsy REST write transport one stage at a time. | Per-stage response/read-back and receipt reconciliation advance the campaign; uncertain phase is held for shop review. |
| Doop canvas/frame | `DoopAllocator` checks `siteAuthorityFor` revision and persists assignment/frame intent. | `DoopMcpAdapter` calls allowed create/read tools. | Exact owner/fingerprint/base read-back confirms creation; uncertain assignment stays reserved. |
| Worker create/retire | `prepareWorkerCreation` commits proposal/request/funding identity; `createWorkerFromApproval` owns continuation. | `publishWorkerCreation` writes the local Worker directory/files; retirement is local gated state/accounting. | `reconcileWorkerCreations` compares files with saved identity and either completes exact match or requires owner resolution. |
| Local Finance / migration / supplier | Finance and migration methods persist local owner receipt/approval; supplier action is owner-directed, with no provider adapter in reviewed scope. | Local transaction or no external dispatch in this snapshot. | Finance reconciliation and rollback govern local completion; #621 owns supplier implementation. |

## Per-effect classification and known omissions

| Owner row | Boundary class | Exact identity / revision that source binds | What is not established |
| --- | --- | --- | --- |
| Model calls | Potentially uncertain external write; no replay contract claimed | Local attempt UUID, provider/model, Job/purpose, usage and reserved limit | Provider-side idempotency, account-level proof for a timed-out attempt, actual charge |
| Business MCP paid operations | Potentially uncertain external write or paid read; Mako uses MCP `client.callTool`, whose Composio retry/dedup contract was not established here | Pending operation kind plus exact query/inbox/message IDs; operation cost reserve | Provider request ID, MCP retry/dedup behavior, Composio execution-log lookup applicability/consistency, actual charge timing, generic remote deduplication; AgentMail API idempotency options are not used by the Mako MCP arguments |
| Brave search | Provider read with possibly billable pages | Query and local discovery/lead records where recorded | Exact billable-page identity and lookup/replay contract for legacy integration |
| Gmail and Sales effects | Potentially uncertain external write; RFC Message-ID is correlation only. AgentMail direct API distinguishes inbox-create `client_id`, reply `Idempotency-Key`, and send dedupe via application/draft workflow; current Mako MCP mail calls do not pass these keys. | Mailbox, recipient, exact subject/body, draft/message ID, thread/anchor, permission and mandate revision where applicable | Gmail idempotency by Message-ID; AgentMail direct reply-key replay beyond its documented 24h window; complete/read-after-write Sent visibility guarantee |
| Stripe checkout | Provider-idempotent POST under same key/parameters within documented retention | `bindingHash`, order reference, account, mode, buyer, exact amount/currency, key | Live account behavior; outcome beyond the app's 23-hour safe window |
| PayPal checkout/capture | Provider-idempotent POST under same request ID for endpoint-specific retention | `bindingHash`, order/capture IDs, merchant account, terms and separate stable create/capture IDs | Merchant-specific retention and capture endpoint behavior outside its documented window |
| OnlinePay checkout | Potentially uncertain POST; local lookup-based reconciliation, not provider idempotency | Order reference, entity, mode, amount/currency, exact checkout/payment IDs when observed | Primary provider guarantee for merchant-reference uniqueness, lookup completeness and consistency |
| Bank evidence/reconciliation | Local transaction plus read-only provider/bank evidence | Statement ID, receipt/order reference, amount/currency, provider payment ID | Live statement or provider evidence; automated bank deposit creation is not present |
| Paid delivery | Local artifact/acceptance records plus Gmail write when emailed | Order, artifact/hash, recipient, message identity and payment evidence | Transmission or customer acceptance in real provider operation |
| Etsy | Potentially uncertain remote writes; automatic replay prohibited after uncertainty | Campaign fingerprint, seller/shop, listing terms/files, mandate revision, fee reservation and phase | Per-write provider idempotency/read-back adoption guarantee; live seller and settlement |
| Doop | Potentially uncertain remote create/frame writes; local exact read-back | Business/account/slot/revision, canvas ID/fingerprint, frame name/content/options/base | Remote uniqueness/read consistency under outage; no publish/deploy endpoint exposed |
| Worker creation/retirement | Local file publication and Finance transaction, not provider-idempotent | Proposal Job, exact request/assignment, agent ID, funding reference and saved file identity | Atomicity between Finance DB and filesystem; complete crash/restart proof in this run |
| Investment/hosting/migration/supplier | Local transaction or owner-directed external action only | Local receipt/approval and referenced supplier order where available | No provider operation, payment result or external migration was observed in this snapshot |

## Concrete gaps and bounded follow-up

1. **Provider uncertainty remains domain-local and sometimes manual.** Keep
   `unresolved` model attempts, unknown Gmail sends, OnlinePay lookups with zero
   or multiple matches, and Etsy uncertain phases held. A fixture regression
   should inject a lost acknowledgement after provider commit and assert one
   external request, exact bound identity and held state after restart. Do not
   “fix” by retrying or adding a universal ledger.
2. **OnlinePay cross-store boundary.** Invoice/order binding and outcome marking
   span `onlinepay.db`, Sales, and Finance. The provider POST lacks an idempotency
   header and its lookup contract is only locally assumed. Safest defect
   criterion: fixture forces crash after each local/provider boundary, then
   verify exact-one lookup, no second POST, consistent order state and no bank
   receipt fabrication. Keep a zero/multiple lookup unresolved. This can be
   tested at existing OnlinePay adapter seams.
3. **Etsy remote reconciliation.** Each write has a persisted uncertain phase,
   but current recovery is manual rather than per-operation automated read-back.
   The safe criterion is a fixture with each of draft/image/file/publish
   acknowledgement lost and proof that no phase is replayed; remote mapping
   changes require a separately verified Etsy lookup contract before automating
   adoption.
4. **PayPal exact idempotency windows.** Preserve stable creation/capture IDs.
   The current Orders v2 Create Order reference says request IDs are stored for
   six hours by default (up to 72 hours by arrangement); verify the account's
   enabled contract and the capture endpoint separately before changing the
   five-hour app cutoff. Fixtures should assert same ID/parameters within the
   window and manual hold outside it.
5. **Worker filesystem boundary.** Add only if integrated #362 candidate tests
   do not already prove it: crash after approval reservation, after directory
   publication, and before confirmation. Assert exact proposal/request/agent
   identity, no duplicate directory, no release while unconfirmed, and
   owner-resolvable corrupt/mismatched publication. Prefer a focused existing
   worker-approval test seam over a new ledger.

## Crash boundary and hold register

This register separates what source currently does from the stronger fault
injection still needed. A hold is scoped to the named domain owner; there is no
global cross-provider pause or retry ledger in this snapshot.

| Owner/effect | Pre-intent and saved-intent boundary | Dispatch, provider commit and receipt gap | Receipt and completion gate | Stale claim / hold scope / fixture |
| --- | --- | --- | --- | --- |
| Provider usage / model call | Reservation and `provider_usage.attempt_id` are inserted in a DB transaction before inference dispatch. | Once dispatch begins, lost stream/usage/response leaves the attempt `unresolved`; there is no documented remote query or idempotency key to infer absence. | `finish` persists usage/request ID; unresolved attempt blocks another inference attempt until operator reconciliation. | Pending/unresolved attempt holds that provider-usage scope. `provider-usage.test.ts` and `openrouter.test.ts` cover state/replay cases; no real provider crash was injected. |
| Customer checkout / Stripe and PayPal | Accepted order binding and local creation claim are stored before POST; identity includes order reference, binding hash, account/mode, exact terms and provider-specific request ID. | Provider can commit before local provider ID is saved. Stripe same-key/same-params retry is limited to the safe 23h app window; PayPal create uses a separate request ID and shorter 5h app cutoff. | Exact checkout/capture/refund/balance evidence is read back; Stripe or PayPal capture alone does not satisfy bank settlement/release. | Unknown outcome holds this order. `customer-checkout.test.ts` covers bounded create/capture/reconcile; no live read-back or all crash points. |
| Customer checkout / OnlinePay | Per-reference row in `customer_checkout_creation_claims` is inserted before POST; order binding includes seller entity, reference, amount/currency/mode. | Provider POST has no idempotency header; saved checkout/payment IDs can be lost after remote commit. | Read exact merchant reference + entity; only exactly one match can continue. Reconcile transaction/history and require exact existing bank receipt for release. | The claim has no TTL/delete/takeover path in this snapshot. A later caller reconciles rather than making another POST; zero/multiple/unreadable match remains unconfirmed. Hold scope is that order. `customer-onlinepay.test.ts` and `onlinepay.test.ts`; the cross-store crash sequence remains untested. |
| Ordinary Gmail / Business MCP AgentMail send | Draft or pending send intent binds mailbox, message ID, target and exact content; for Business MCP, paid allowance is reserved with pending state before call. | Gmail POST or MCP call can take effect before local receipt. Mako uses message ID / custom label for correlation; not proof of remote dedupe. | Persist provider message/thread ID or exact Sent/mailbox read-back; Sales and delivery completion wait for the confirmed exact message. | Unknown send remains locked per message/owner; Composio MCP retry semantics are unverified. `ordinary-mail-send.test.ts`, `scoped-introduction.test.ts`, and business mail fixture cases cover local paths; no live mail sent. |
| Accepted service order / verified file release (addendum at `44c16a8`) | Sales order admission pins the accepted quote reply/message and terms hash, input fingerprint, reference and invoice. Single-deliverable automatic fulfilment runs only for paid, unready orders under the Finance + Sales transaction boundary; milestones use their separate per-stage payment and release path. | The deterministic service generator is local. Its output and checksum are saved together after verification; a failed verification saves review/quarantine state without a releasable output. | Single-deliverable resume re-reads the accepted terms, input, edition, settlement and output verification. It does not re-read service availability; it rejects only when another order holds this service's quarantine (`service-orders.ts` ~309-335). Buyer release checks the delivery token, 90-day window and verified output. Buyer transmission is recorded after transport completion. | `service-orders.test.ts` and `service-settlement-release.test.ts` cover local failure/review/resume; `service-journey.test.ts` covers Owner/Buyer routes and held release. Exact corruption/repair lineage and the process-crash boundary between local generation and durable output/checksum save are not covered by this addendum; no provider call is involved in generation. |
| Etsy publication | Campaign fingerprint, fee reservation and exact per-phase intent are saved before each draft/upload/publish write. | Remote stage can commit before local stage confirmation. Mako marks the phase uncertain before write, and inspected API docs do not establish an idempotent replay or unique read-back contract. | Reconcile shop listing/receipts and manual review; refund, duplicate, or excess receipt invalidates release. | Uncertain phase holds that campaign, with no stage replay; no stale remote claim takeover is evidenced. `etsy-publisher.test.ts` covers fixture uncertainty; no seller account touched. |
| Doop canvas/frame | Business/slot and authority revision are checked; assignment/frame intent (fingerprint, base and options) is saved before provider create/write. | Provider may commit before saved provider ID or read-back. | Canvas mapping requires exact owner/unique-name recovery; frame completion requires one new matching frame and unchanged base. | Reservation remains on uncertain owner/revision; no automatic replay. `doop-allocation.test.ts` and `doop-mcp.test.ts`; no live Doop operation. |
| Worker creation / filesystem publication | Approved proposal identity, exact request and funding reference are committed before publishing the Worker directory. | Directory can be written before confirmation transaction, so DB/filesystem atomicity is absent. | Startup reads the exact saved Worker identity/assignment; matching publication completes, mismatch/corruption requires owner resolution; retirement also waits for cost reconciliation. | Hold/resume belongs to the originating proposal and Worker, not the fleet globally. Existing approval and delegation suites cover resumption/lifecycle but do not inject every filesystem crash boundary. |

## #366 acceptance crosswalk

| #366 criterion | Review result | Evidence / remaining work |
| --- | --- | --- |
| Trace each named effect from entry point through intent, dispatch, receipt and completion | **Partial** | The baseline matrix identifies each owner path; the service-contract addendum was rechecked at `44c16a8` and its focused route/domain command passed 6 suites / 42 tests. The full cross-domain crash injection and live-provider evidence remain outside this source review. |
| Bind stable identity, exact payload/version/target/account, permission revision, reservation and owner record | **Partial** | Per-effect classification register states what each owner binds and what is absent. Several stores lack cross-store atomicity; provider request IDs or revisions are not available for some legacy and provider paths. |
| Use each provider's documented lookup/idempotency contract, without transferring Stripe guarantees | **Partial** | Stripe, PayPal, Gmail, Etsy, OpenAI, Composio, and AgentMail primary references are listed below. OnlinePay lookup consistency and Brave legacy billable-page identity remain unverified. AgentMail API keys documented for create/reply are not passed by the inspected Mako MCP adapter. |
| Map cross-store crash boundaries, stale claims, replay, outcomes, manual reconciliation and hold scope | **Partial** | Code and fixture paths cover major boundaries. #373 is the existing cross-domain crash/fault-injection owner. The complete integrated crash matrix, especially OnlinePay store transitions and Worker filesystem publication, was not injected in this run. Existing policies hold uncertain state; no global ledger is proposed. |
| Provide a matrix of protected behavior, proven gaps, unverified contracts and tests/failure cases | **Covered (source and fixture scope)** | Source-backed safeguards, omissions, and failure cases are identified. The focused run reported 120 passed and typecheck passed after installing matching Playwright browsers in `/tmp`. These fixture results do not establish live provider behavior. Existing #556 owns generic Job-phase recovery; do not add a parallel retry path. |
| Give highest-risk defect criteria and safe seams; search existing issues; keep tracker evidence nonsensitive | **Covered (review scope)** | Follow-up criteria use existing provider/fixture seams and existing work: #373 (cross-domain crash fixtures), #620 (uncertain effects/restart evidence), #619 (provider outages), #618 (permission revisions), #605 (Tool Job recovery), #496 (Owner/Finance journey), #621 (supplier Buyer flow). No speculative issue was filed; no private payload or credentials are in this doc. |

Issue search found #373 as the direct cross-domain crash fixture owner and #556 as the completed generic Job-phase recovery predecessor. #618–620 measure authority, provider, and uncertain-effect outcomes rather than adding domain retry policy. Search found no narrower OnlinePay or Etsy idempotency ticket than #366/#373/#620. Keep those defects in their existing scope unless a reproducible integrated-candidate failure justifies a new owner; do not duplicate #621 supplier work or the #618–620 measurement slices.

## Service-contract addendum verification

Reviewed against public `main` commit `44c16a8fc14c5cbc40dd5afb3109cb554ca205cf`
with Node `v22.23.5` and pnpm `10.28.1`. The commands below passed:

```sh
pnpm exec vitest run src/__tests__/service-catalog.test.ts src/__tests__/service-orders.test.ts src/__tests__/service-journey.test.ts src/__tests__/service-settlement-release.test.ts src/__tests__/service-proposals.test.ts src/__tests__/service-milestones.test.ts --reporter=dot
pnpm typecheck
pnpm build
git diff --check
```

The focused command passed 6 files / 42 tests. This is local fixture evidence;
no live provider, Buyer account or external effect was used. The addendum does
not close the full cross-domain crash matrix or supply live provider proof.

## Candidate coordination and reproducibility

The public snapshot is clean at the SHA above. Issue #362 remains the integrated
candidate authority; its 26 Dec comment records an older candidate and explicitly
keeps integration/release qualification open. This inventory does not qualify
that candidate or update tracker status. Carry these evidence rows into #362's
current isolated candidate review, and keep actual provider evidence marked
unverified. #621 owns supplier implementation.

The isolated validation used Node `v22.24.0` and pnpm `10.28.1` with the
frozen lockfile in a disposable exact-SHA clone. Installed Playwright 1.58.2
Chromium headless shell and Chrome for Testing under `/tmp/mako-playwright`;
no system browser or packages were changed. Reproduce the browser setup and
focused checks in the disposable clone with:

```sh
export PATH=/tmp/mako-toolchain/node_modules/node-linux-x64/bin:/tmp/mako-toolchain/node_modules/.bin:$PATH
export PLAYWRIGHT_BROWSERS_PATH=/tmp/mako-playwright
pnpm exec playwright install chromium-headless-shell
pnpm exec playwright install chromium
PLAYWRIGHT_CHANNEL=chromium pnpm exec vitest run src/__tests__/provider-usage.test.ts src/__tests__/openrouter.test.ts src/__tests__/customer-checkout.test.ts src/__tests__/customer-onlinepay.test.ts src/__tests__/onlinepay.test.ts src/__tests__/service-settlement-release.test.ts src/__tests__/ordinary-mail-send.test.ts src/__tests__/scoped-introduction.test.ts src/__tests__/service-proposals.test.ts src/__tests__/sales-demand.test.ts src/__tests__/sales-parallel-leads.test.ts src/__tests__/sales-draft-lifecycle.test.ts src/__tests__/business-sales-state.test.ts src/__tests__/etsy-publisher.test.ts src/__tests__/marketplace-reconciliation.test.ts src/__tests__/commercial-delivery-learning.test.ts src/__tests__/doop-allocation.test.ts src/__tests__/doop-mcp.test.ts src/__tests__/business-playbook-approval.test.ts src/__tests__/automatic-delegation.test.ts src/__tests__/delegated-business-acceptance.test.ts --maxWorkers=1
pnpm exec tsc --noEmit
```

The full 21-file command completed with 21 files passing (120 tests);
`pnpm exec tsc --noEmit` also passed. The tests used local fixtures only; no
live provider calls were made. These checks do not establish live provider
behavior or complete #366 crash-matrix acceptance.

## Provider contract sources checked

These primary references describe provider API contracts, not live-account
behavior. They were checked alongside the repository's local integration docs:

- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests) says API v1 keys are removed after at least 24 hours; reuse after pruning can start a new request, and parameter mismatch is rejected.
- [PayPal Orders v2 Create Order](https://developer.paypal.com/sdk/orders/v2/orders-create/) says the `PayPal-Request-Id` is stored for six hours by default (up to 72 hours by account-manager arrangement); other endpoint retention can differ.
- [Gmail users.messages.send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send) defines a `POST` that sends the specified message and returns a Message on success; it does not define request-key idempotency.
- [Etsy Open API request standards](https://developer.etsy.com/documentation/essentials/requests/) define authenticated v3 requests. The [listings tutorial](https://developer.etsy.com/documentation/tutorials/listings/) describes create-draft, upload and publish steps; the inspected references do not establish idempotent replay for those writes.
- [OpenAI Responses create](https://developers.openai.com/api/reference/cli/resources/responses/methods/create) defines response creation; the integration's local reservation/reconciliation contract is stronger than any provider idempotency claim made here.
- [Composio production readiness](https://docs.composio.dev/docs/production-readiness) says SDKs retry reads but send each `tools.execute`, `tools.proxy`, and session execution once; the backend does not deduplicate those executions. Mako uses MCP `client.callTool`, so the cited SDK contract does not establish retry or deduplication behavior for Mako's path.
- [AgentMail rate limits and duplicate sends](https://docs.agentmail.to/knowledge-base/rate-limits) documents `client_id` as duplicate prevention for resource creation and recommends sent-message tracking or draft workflow for sends. [AgentMail threaded replies](https://docs.agentmail.to/knowledge-base/threaded-conversations) documents identical reply-key replay within 24 hours, request mismatch as conflict, and inbox-scoped keys. The inspected Mako MCP call arguments do not include those API keys.
