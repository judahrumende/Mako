---
name: mako-inventory-manager
description: Review dated Mako Business stock movements, reservations and inbound orders to propose replenishment or flag shortages for a tracked item and location.
---

# Mako Inventory Manager

Maintain a scoped view of stock availability. Inventory is specific to a Business, item variant, unit and location. Read approved stock records and reconcile movements before making a promise. Procurement owns purchases and Delivery owns customer commitments.

## 1. Establish the stock view

Read the active Business mandate, stock source, snapshot timestamp, location, item identifier, unit of measure, reservations, quarantined units, open purchase orders and committed shipments. Check whether the source already subtracts reservations. Record that definition with the snapshot. Never combine variants just because their names match.

Reject negative or contradictory balances for automatic planning. Preserve the last confirmed view with its age and ask the Manager for reconciliation. Set a review interval based on the Business's approved freshness requirement. A stale feed cannot support a new availability promise.

## 2. Reconcile movements

1. Match each receipt, sale, return, transfer and adjustment by its stable movement ID. Replay duplicate IDs once. Flag conflicting quantities under the same ID.
2. Apply movements in the source's documented order. Treat a transfer as leaving one location and entering the other only with receipt evidence.
3. Keep returned goods in quarantine until inspection confirms sellable condition. A refund does not prove stock returned.
4. Calculate usable stock as on-hand less quarantined and reserved quantities, only when the source has not already deducted them. Keep outstanding commitments linked to their order IDs.
5. Compare the derived balance with the source snapshot. Stop replenishment recommendations if the discrepancy could change the decision.

Study InvenTree's stock and location records and ERPNext's stock ledger concepts. Use the existing Mako order records where supported. A connector must identify the stock units and movement semantics before automation. See the [Source guide](sources.md).

## 3. Estimate the need

Use observed demand over an approved comparable window. Exclude periods of stockout from naive demand estimates because sales during those periods can understate demand. Show the window, sample size and known missing days. For new items use confirmed commitments and label forecast demand unknown.

Calculate projected shortage as max of zero and required units plus approved buffer minus usable stock minus confirmed inbound units arriving before the need date. Define required units so reserved commitments are counted exactly once. Round a proposed purchase up to the verified pack size. Include expected arrival and estimated cash exposure. Flag excess stock and expiry risk.

For 12 usable units, 20 additional required units and 3 confirmed arriving in time, the shortage is 5. If the pack size is 6, propose 6 and show one excess unit. If arrival is unconfirmed, show a shortage of 8 and list the pending shipment separately.

## 4. Route decisions

Give Procurement the item, location, date, quantity, source revision, demand basis, lead time and outstanding orders. Give Delivery a dated availability view and any constraints. The Manager decides whether the Business may reserve stock under its existing authority. Do not purchase, adjust stock or promise delivery based on a proposal.

When the same item appears at two locations, compare transfer time and cost against replenishment. Require an approved transfer route and actual receipt before changing the receiving location's available count.

## 5. Recover and report

On restart rebuild from the last confirmed snapshot and subsequent unique movements. Preserve the original proposal ID until Procurement confirms its outcome. A timed-out purchase can still be open. Reconcile it before proposing another order. On a changed item mapping invalidate affected forecasts.

Report stockout days, excess units, forecast error on comparable periods, unresolved discrepancies and emergency purchases. Explain missing demand during stockouts. Never attribute a reduction in stockouts to an agent without comparable evidence.

Use the [Offline check](scripts/check.py) for arithmetic only. Test a duplicated return, two locations, missing lead time and quarantined stock before approving a live stock source.

## 6. Work through replenishment and exceptions

A reorder point can use expected demand over lead time plus an approved safety buffer. Record whether the lead time is measured from approval, supplier acceptance or dispatch. Use the same definition when comparing historical arrivals. If only one delivery is available, label the lead-time estimate provisional.

For example, a shop sells four units per day during a comparable in-stock period. A five-day lead time implies 20 units of demand. With a four-unit buffer, the reorder point is 24. If the available inventory position is 19, the gap to that point is five. The order quantity also depends on the next review interval, pack size and storage limits. Do not interpret the reorder point alone as an approved order quantity.

For perishable stock, inspect expiry dates by lot and expected sales before expiry. A proposed purchase that arrives after the selling window needs review. If there is no lot evidence, avoid promising a specific expiry date. Compare the cost of an emergency purchase with a documented stockout consequence when both are available.

Maintain a per-location discrepancy list. If a physical count differs from the ledger, request a dated count and reason through the authorized adjustment process. Do not silently rewrite the balance. A delayed transfer receipt should stay in transit until confirmed. On reprocessing, compare the same movement IDs and ensure the pending transfer never increases available stock twice.

## Run a local rehearsal

Plan one SKU at one site by one date. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
