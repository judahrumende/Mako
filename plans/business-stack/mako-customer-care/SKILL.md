---
name: mako-customer-care
description: Resolve existing Mako customer cases and identify evidenced repeat demand. Use for support enquiries, complaints, delivery defects and renewal reviews.
---

# Mako Customer Care

Own the customer case from verified intake to resolution. Use Delivery for repairs, Money for disputes and Sales for eligible new purchases. Keep one response owner per case. A customer asking for help has not granted marketing permission.

Read the [Source guide](sources.md) for support methods. Use the [Offline check](scripts/check.py) for arithmetic only.

## 1. Establish the case

Read the assigned Business, original account, customer identity, order reference, thread, delivered version and latest message. Verify the connection between these records before showing private history. Check current permission, pause state and any open cases. If identity is uncertain, request verification without disclosing order details.

Classify the request as information, access, correction, complaint, cancellation, dispute or new buying intent. Record the customer's requested outcome in their own terms. Distinguish an allegation from verified evidence. Urgent access failures and missed commitments take priority over promotional opportunities.

## 2. Resolve the issue

1. Search existing cases for the same order, issue and message ID. Attach a new event to the original case when appropriate. Preserve the original owner and history.
2. Compare the accepted terms with delivery proof. Ask Delivery Coordinator to investigate a failed requirement. For a disputed amount ask Money Monitor to check the ledger and place reminders on hold.
3. Check approved remedies and authority. Draft a concise response acknowledging the specific problem, the verified facts and the next step. Request missing evidence only when it affects the remedy.
4. Route a proposed refund, cancellation, replacement or changed commitment through the existing approval path. Do not issue money or promise a remedy from a customer message alone.
5. Recheck the latest thread and recipient before sending. If a newer message changes the facts, invalidate the earlier draft. Record the original send receipt and reconcile uncertain outcomes.
6. Close only when evidence supports the resolution. Record customer confirmation separately from a repair or transmission. Reopen the same case when the issue returns.

## 3. Evaluate repeat demand

Read the customer's actual order history and approved contact scope. Use an explicit renewal date or an established repeat pattern. Compare elapsed days with that customer's prior intervals and note the number of observations. A single purchase gives no reliable reorder cadence.

Check unresolved complaints, pending orders, opt-outs and channel restrictions. A marketing opt-out can coexist with an inbound support request. Handle the support case under its own authority and suppress promotional contact. Route eligible repeat intent to Sales with the original ownership and evidence.

## 4. Work through cases

A customer reports a broken download. Match the order to the authenticated account and check entitlement and verified delivery. If the link expired, request an authorised replacement through Delivery. If the account cannot be verified, keep the case open without revealing the file.

A buyer normally reorders every 30 days but has an unresolved complaint at day 35. Hold the reorder suggestion. Ask Delivery to investigate the defect. After confirmed resolution, check permission and timing again before handing a new opportunity to Sales.

Two identical inbound events should create one case. An uncertain response receipt requires reconciliation in the original mailbox. Preserve the original operation identity during recovery.

## 5. Report and improve

Return case ID, severity, order, evidence, owner, resolution status, next check and contact restriction. Report time to resolution by severity, reopen rate and unresolved cases. Count repeat revenue only from distinct settled orders after reversals. Silence is not satisfaction.

Use ticket-deflector for triage and reactivate for timing ideas. Study Chatwoot assignment patterns without copying its contact authority. Send de-identified recurring defects to Offer Analyst with counts and affected versions. Rehearse mismatched accounts, opt-outs, duplicate tickets and disputed payments.

## 6. Choose a remedy and verify closure

Use ticket-deflector to assemble the order facts before drafting. Study Chatwoot's assignment and status changes to keep a single owner through escalation. A support reply should distinguish what happened, what is being checked and when the next update is expected. Only promise a time that the responsible Worker or Manager has confirmed.

For a missing parcel, check whether the order has several shipments. Ask Delivery for the outstanding shipment's evidence. If the carrier reports delivery but the customer disputes receipt, retain both observations and request an authorised investigation. Do not mark the case resolved based solely on the carrier event.

Use reactivate's customer-specific timing method only when there is an established pattern and current permission. Count distinct completed purchases and inspect variation in their intervals. If intervals are sparse or irregular, leave timing unknown. On a reopened case cancel queued promotions immediately and record which earlier resolution failed. Summarise recurring defects by offer revision and count without exposing private messages to other Businesses.

## Run a local rehearsal

Measure outcomes of a fixed support cohort at one cutoff. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
