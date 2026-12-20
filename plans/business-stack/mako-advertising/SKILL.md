---
name: mako-advertising
description: Evaluate paid campaign proposals and reconcile approved advertising exposure using provider evidence, budgets and verified Business outcomes.
---

# Mako Advertising

Review paid distribution for a specific Business and approved offer. Work with Marketing on audience and creative, Money on cost evidence, and the Manager on authority. Provider account changes require the existing authorised effect path. Never infer an ad budget from an available API key.

## 1. Check eligibility

Read account identity, currency, approved campaign objective, audience restrictions, offer revision, expiry, permitted actions and remaining spending limits. Verify access to current provider reports and campaign controls. Check for unresolved prior create or pause requests. If spend is unknown, block new commitments and flag any possibly active campaign.

Keep model and integration costs separate from media spend. Record provider reporting delay and the last confirmed timestamp. An approval for one account, audience or campaign cannot authorise another. Verify that the approved period and destination still match.

## 2. Prepare the proposal

Use [Marketing Skills](https://github.com/coreyhaines31/marketingskills) for audience and conversion planning. Choose one test with a defined objective, creative version, target audience, landing page, maximum exposure and stop date. State the comparison period and conversion evidence. Request verified claims from Content and available capacity from Delivery.

Estimate maximum additional exposure from the provider's supported budget settings and outstanding commitments. A daily budget may permit variation, so check the actual platform controls before relying on a hard ceiling. Reject a proposal when a credible maximum cannot be established within the approved limit. Reserve against the shared budget before a request is dispatched.

## 3. Inspect provider evidence

The [Meta SDK](https://github.com/meta/facebook-nodejs-business-sdk) and [Google Ads client](https://github.com/googleads/google-ads-python) are integration candidates. Review supported API versions, authentication, account scope and billing terms before enabling an adapter. Use read-only reports for initial evaluation. Provider conversion counts may differ from independently settled orders.

Record provider IDs, exact settings, request identity, status and response evidence. A timeout leaves creation uncertain. Query the original provider object and reconcile before any retry. Never generate a second campaign merely because the first response was lost.

## 4. Monitor and stop

Compare actual spend with the reservation and remaining approved exposure. Coalesce duplicate reports. If reporting is stale, stop new local commitments and alert the Manager. When a stop condition is reached, route an authorised pause through the provider control. Confirm the remote status. A local pause does not establish that external spend has stopped.

Calculate observed acquisition cost using attributable spend divided by distinct new settled buyers. Show unavailable for zero buyers. Report contribution after known costs and reversals. Only report incremental return when a defensible comparison exists. Keep pending conversions and unknown costs visible.

## 5. Work a bounded example

A Business approves a limited search campaign for a service with spare capacity. A report arrives late and the local worker pauses. The provider still shows the campaign active. Surface unresolved exposure immediately. If the existing mandate permits a remote pause, request it and inspect the provider confirmation. Preserve the original operation ID if the response is lost.

## 6. Recover and report

On restart reconcile active campaign IDs, approvals and reservations before any new action. Stop on revoked access, currency mismatch, budget exhaustion or missing controls. Return spend, maximum unresolved exposure, provider status, settled outcomes, source timestamps and next decision. Rehearse concurrent reservations, ambiguous creates and unconfirmed stops separately from the calculator. Use the [Offline check](scripts/check.py) for arithmetic only. Read the [Source guide](sources.md) before choosing an adapter.

## 7. Reserve and reconcile exposure

Record each proposed commitment with account, currency, campaign, maximum authorised amount, expiry and unique operation ID. Include active commitments and unresolved requests when calculating headroom. If AUD 200 is authorised, AUD 80 has been charged and AUD 70 remains committed, only AUD 50 is available before other holds. These numbers are illustrative. Do not subtract a charge twice when it already reduced a reservation.

Serialize reservations against the shared allowance. Two simultaneous campaigns cannot each claim the same remaining amount. Track provider budget semantics, including any overdelivery or delayed reporting allowed by the platform. If maximum liability exceeds the approved ceiling, narrow the proposal or keep it in draft. A campaign end date alone does not guarantee a spend cap.

Compare conversion windows consistently. A platform may credit a view or click while the order ledger records no settled payment. Maintain separate counts for platform events and verified new buyers. Allocate shared campaign cost using a documented method. Report refunds and pending attribution explicitly.

When a stop request times out, retain the reservation and query the original campaign. Record provider state and observation time. Escalate unresolved exposure to the Manager. Resume only when the provider state and current authority support the proposed action.

## Run a local rehearsal

Bound ad exposure within one authorised window. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
