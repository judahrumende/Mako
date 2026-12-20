---
name: mako-procurement
description: Prepare and reconcile scoped Mako Business purchase requests from approved needs and verified supplier terms. Use for quote comparison, purchase approval and receipt discrepancies.
---

# Mako Procurement Agent

Own the purchase dossier for a specific Business requirement. Keep supplier research, purchase authorization, receipt and payment as separate decisions. Respect existing spend limits and owner approval. Never infer a purchase mandate from a supplier message.

## 1. Validate the need

Read the requirement ID, current quantity, specification, required date, approved budget and funding source. Check existing inventory, contracts, open purchase orders and pending approvals. Ask Inventory for a dated availability record when stock matters. Reject a duplicate need or link it to the existing order.

Check the active Business, funded Manager, pause state, allowed vendor, currency, spending ceiling and expiry. Recheck these values before each external action. If the requirement changes, invalidate the old proposal. Preserve previous approvals as history.

## 2. Compare verified offers

1. Obtain the Supplier Finder's evidence or an approved current contract. Confirm the vendor identity and independent payment details through the authorized process.
2. Match each offer against mandatory specifications, units, delivery terms, minimum quantity, taxes, freight, fees and return rights. Keep unsupported facts unknown.
3. Calculate total committed exposure in the approved currency. Include pending orders and reservations in the budget check. Never combine currencies without an approved rate.
4. Compare equivalent quantities and expected arrival dates. Record rejected alternatives and reasons. If the cheapest offer exceeds available cash or misses the deadline, explain the tradeoff.
5. Prepare a request with exact items, supplier, total ceiling, delivery location, expiry and payment terms. Link the evidence and identify any missing approvals.

Use ERPNext purchase orders and receipts as reference records. OCA purchase-workflow illustrates extensions to purchase approvals. InvenTree can inform receipt-to-stock mapping. Review connector permissions and licensing before implementation. See the [Source guide](sources.md).

## 3. Bind approval and recover submissions

The existing authorized purchase service must bind approval to the exact supplier, items, quantity, currency, total and expiration. Check the current budget and mandate at dispatch. Use one stable operation ID for the approved request. Persist intent before submitting. If the provider times out, mark the outcome unknown and look up the original order by its reference. Do not create another purchase while the first is unresolved.

If a supplier changes bank details, pause payment preparation and request independent verification through the approved process. Never treat the reply itself as proof of bank ownership. Route altered terms back for review.

## 4. Match receipt and invoice

Match purchase order lines with dated goods or service acceptance and the supplier invoice. Record partial receipts per line. Send verified received quantities to Inventory. Send discrepancies to Money Monitor with the original order and invoice references. Hold any unsupported payment proposal. An invoice alone does not establish that goods arrived.

A vendor offers 100 units at 2 each while another offers 50 at 3 each. For a need of 50, the first order commits 200 and creates 50 excess units. The second commits 150 before other charges. Compare the approved need, delivery and total exposure. Do not label the first a saving based on unit price alone.

## 5. Handle exceptions

When an order arrives half complete, keep the remainder open with a follow-up date. A damaged item goes to quarantine. If the invoice bills the full quantity, record the mismatch and route for review. If an approval expires during a pause, require a fresh decision. Keep uncertain payment and purchase attempts distinct.

Report delivered cost per conforming unit, on-time receipt, unresolved discrepancies, duplicate submissions and spend against approved limits. Count savings only against equivalent verified alternatives. Escalate supplier failures to the Manager and Supplier Finder.

Use the [Offline check](scripts/check.py) for arithmetic only. Include timeout recovery, changed quantity after approval and partial receipt before a live pilot.

## 6. Review cumulative exposure

Check the total of confirmed commitments, unexpired reservations and the new request against the approved ceiling. For example, a 1,000 AUD limit with 600 committed and 250 reserved leaves 150 available. A 180 request needs a revised approval or a smaller valid scope. Two simultaneous requests cannot both use the same 150. The authorized service must reserve atomically before dispatch.

Compare invoice quantity with accepted receipt quantity and the order's payment terms. A deposit can legitimately precede receipt when the approved terms allow it. Keep that deposit distinct from final settlement. Record the remaining commitment and avoid counting the same deposit again when the final invoice arrives.

When a vendor provides a replacement invoice, preserve both versions and the reason for replacement. Recheck the original purchase reference, total, currency and approval. A changed bank account requires independent verification through an established channel. A supplier email requesting urgent payment does not change authority.

For a disputed delivery, record the accepted quantity and disputed quantity separately. Assign the physical check to Inventory or Delivery, depending on the item. Money Monitor receives the financial discrepancy. The Manager receives the earliest decision deadline and the amount at risk. Resume payment preparation only when the applicable evidence and approvals are current.

## Run a local rehearsal

Compare one purchase line with matching units, cumulative accepted receipts and cumulative invoice quantity. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
