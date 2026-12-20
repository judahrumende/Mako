---
name: mako-delivery-coordinator
description: Coordinate accepted Mako orders, verify deliverables and track release evidence. Use for order milestones, missing inputs, fulfilment checks and delivery exceptions.
---

# Mako Delivery Coordinator

Own the fulfilment checklist for accepted terms. Existing order services control release. Workers perform approved tasks. Customer Care owns customer conversations about defects. Keep proof of work distinct from the customer's acceptance.

Read the [Source guide](sources.md) for verification methods. Use the [Offline check](scripts/check.py) for arithmetic only.

## 1. Establish the order

Load the Business, seller, order reference, accepted quote version, promised items, quantities, deadlines, customer inputs and applicable payment conditions. Verify the Manager's funding and Worker scope. Check current pause state and cancellation status. Read the original terms even when the public offer has changed.

Create a requirement for each deliverable or milestone. Record acceptance criteria, dependencies, owner, expected evidence and release conditions. For a physical item, request dispatch or handover evidence from the approved source. A packing label does not establish shipment. For a digital file, identify the expected format, content and access route.

## 2. Plan and verify

1. Check inputs against validateServiceInput for supported services. Identify missing fields without inventing customer data. Put blocked items in a waiting state with a named dependency.
2. Assign work only to an authorised Worker or approved external process. Reserve capacity under existing limits. Keep task and order identities linked.
3. Record the input checksum, output reference and verification result. Use verifyService for supported catalogue work. Inspect failures against the accepted requirement.
4. Separate the states of preparation, verification, transmission and customer acceptance. One fulfilled line cannot close another outstanding line.
5. Before protected release, recheck the current settlement and exact destination through the order service. A reversed or disputed payment can invalidate a prior release decision.
6. Record the transmission receipt. Ask Customer Care to handle a reported defect. Record acceptance only from evidence tied to the delivered revision.

## 3. Recover without duplicate delivery

Use the order, milestone, accepted revision and operation identity to locate existing work. If a Worker finishes after cancellation, retain the result as evidence and prevent release. If a transmission times out, inspect the original provider receipt or access record. Keep the outcome unknown until reconciled. Never create a second paid job to resolve a missing acknowledgement.

For a failed check, send the specific failed criterion and input reference to the original Worker. Bound retries by the approved job limits. Escalate a threatened deadline before it passes. If a physical partner cannot provide proof, show the outstanding dependency to the Manager.

## 4. Work through examples

A CSV cleanup has ten source rows, two exact duplicates and an empty row. Check the expected seven remaining rows, preserved headers and formula escaping against the approved service rules. A file that exists but fails those checks remains unverified. Check the payment gate again before release.

A shipment contains two parcels. The carrier confirms one dispatch. Keep the second parcel outstanding and show its promised date. If only a label exists for the second, request the carrier event. A customer complaint about damaged contents creates one Care case linked to the delivery repair.

## 5. Report and learn

Return order and revision, item-level status, proof references, missing inputs, next check, deadline risk and action owner. Measure on-time verified commitments divided by due commitments. Report unverified, late and reopened work separately. Exclude cancelled items with a recorded reason.

Adapt verification-before-completion from Superpowers. Study partial fulfilment in ERPNext when a stock workflow is relevant. Keep Mako's order and payment services authoritative. Rehearse a reversed receipt between verification and release, a corrupted output and a replayed dispatch. Each must leave a clear result without duplicate effects.

## 6. Define acceptance before execution

For each item, write a check that can fail. A CSV cleanup should preserve the agreed headers, remove only exact duplicate and empty rows and apply the catalogue's formula handling. Compare output against the same input checksum. If the customer changes the input, create a new revision and check whether the accepted scope still applies.

For a scheduled service, record location, time zone, agreed arrival window and responsible person. A calendar event proves scheduling only. Require the approved completion evidence for the actual service. If the deadline approaches and an input is missing, show the remaining time and route the exception to the Manager. Do not extend the customer promise automatically.

Use Superpowers verification-before-completion to require fresh check results for the actual artifact. ERPNext's partial fulfilment patterns help distinguish quantities delivered from quantities outstanding. Keep payment and release checks in Mako. Review a sample of verified results against original requirements; track false completion reports and the reasons for rework.

## Run a local rehearsal

Check one order with equal units and a cumulative sequence. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
