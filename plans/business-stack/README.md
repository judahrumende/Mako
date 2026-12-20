# Mako Business Stack

[Route a request](mako-business/SKILL.md) · [Follow a business problem](mako-business/references/plays.md) · [Hand off a case](mako-business/references/case.md) · [Try ten scenarios](mako-business/references/rehearsals.md)

Use this as a portable set of operating instructions. The router handles broad requests. A specialist handles one decision. The Chief and Manager keep responsibility across handoffs. Each folder includes an entry point and supporting material. The original Customer Finder is included unchanged.

## Try it now

From the Mako project, paste a request like this into an agent with local file access.

> Read plans/business-stack/mako-business/SKILL.md and apply it to this Business. We have forty paid Friday bookings, twenty-eight confirmed staff slots, five disputed refunds and complaints about missing arrival times. Should we buy fifty leads? Give me the next decision, who owns each part, what we can prepare now and what evidence is missing. Work privately without sending or spending.

For one focused decision, open a specialist directly.

> Use plans/business-stack/mako-inventory-manager/SKILL.md. I have eighteen units including four reserved and two quarantined. Three more are confirmed before the deadline. I need twenty additional units and the pack size is six. Calculate the shortfall and prepare a purchase recommendation. Do not order.

Run the matching calculation from this folder.

```sh
python3 mako-inventory-manager/scripts/check.py --on-hand 18 --reserved 4 --quarantine 2 --inbound 3 --demand 20 --buffer 0 --pack 6
```

Expected result is 12 usable, 5 short and 6 proposed. Procurement must check pending orders and vendor terms before any purchase decision.

## Role library

The names below are skill identifiers. They become direct invocations only in a host that has loaded the corresponding folders. The paths work as reading instructions now.

| Skill | Operating procedure | Research and inputs |
|---|---|---|
| `mako-chief-of-staff` | [Chief of Staff](mako-chief-of-staff/SKILL.md) | [Sources and checks](mako-chief-of-staff/sources.md) |
| `mako-business-manager` | [Business Manager](mako-business-manager/SKILL.md) | [Sources and checks](mako-business-manager/sources.md) |
| `mako-customer-finder` | [Customer Finder](mako-customer-finder/SKILL.md) | [Sources and checks](mako-customer-finder/sources.md) |
| `mako-sales-assistant` | [Sales Assistant](mako-sales-assistant/SKILL.md) | [Sources and checks](mako-sales-assistant/sources.md) |
| `mako-delivery-coordinator` | [Delivery Coordinator](mako-delivery-coordinator/SKILL.md) | [Sources and checks](mako-delivery-coordinator/sources.md) |
| `mako-money-monitor` | [Money Monitor](mako-money-monitor/SKILL.md) | [Sources and checks](mako-money-monitor/sources.md) |
| `mako-customer-care` | [Customer Care](mako-customer-care/SKILL.md) | [Sources and checks](mako-customer-care/sources.md) |
| `mako-offer-analyst` | [Offer Analyst](mako-offer-analyst/SKILL.md) | [Sources and checks](mako-offer-analyst/sources.md) |
| `mako-marketing` | [Marketing](mako-marketing/SKILL.md) | [Sources and checks](mako-marketing/sources.md) |
| `mako-content-creator` | [Content Creator](mako-content-creator/SKILL.md) | [Sources and checks](mako-content-creator/sources.md) |
| `mako-seo` | [SEO](mako-seo/SKILL.md) | [Sources and checks](mako-seo/sources.md) |
| `mako-advertising` | [Advertising](mako-advertising/SKILL.md) | [Sources and checks](mako-advertising/sources.md) |
| `mako-supplier-finder` | [Supplier Finder](mako-supplier-finder/SKILL.md) | [Sources and checks](mako-supplier-finder/sources.md) |
| `mako-inventory-manager` | [Inventory Manager](mako-inventory-manager/SKILL.md) | [Sources and checks](mako-inventory-manager/sources.md) |
| `mako-developer` | [Developer](mako-developer/SKILL.md) | [Sources and checks](mako-developer/sources.md) |
| `mako-designer` | [Designer](mako-designer/SKILL.md) | [Sources and checks](mako-designer/sources.md) |
| `mako-recruitment` | [Recruitment](mako-recruitment/SKILL.md) | [Sources and checks](mako-recruitment/sources.md) |
| `mako-partnership-finder` | [Partnership Finder](mako-partnership-finder/SKILL.md) | [Sources and checks](mako-partnership-finder/sources.md) |
| `mako-procurement` | [Procurement](mako-procurement/SKILL.md) | [Sources and checks](mako-procurement/sources.md) |

## What the checks establish

Run `python3 verify.py` from this folder. It uses the standard library and disposable subprocesses. It checks local links, role coverage, example calculations, changed inputs and invalid arguments. The router rehearsals are separate reasoning exercises. They require no customer data.

The Friday example was independently rehearsed. The evaluator recommended deferring lead purchases, verifying staffing per booking, keeping complaints in their original threads and reconciling disputes separately. Twelve uncovered bookings is conditional on each booking needing one equal slot. The other routing cases are supplied for future evaluations.

## Integration boundary

This package sits in the plans directory. It does not replace the project's existing Customer Finder, register commands, provision agents or activate paid execution. If a host already has Customer Finder, keep a single copy in its discovery path. The Finder example in the original skill uses the project's installed path. To rehearse the included copy from here, run `python3 mako-customer-finder/scripts/capacity.py 10 --yield-rate 0.25`.

Before enabling a role inside Mako, pin the approved skill files and tool list, check the running revision and Business assignment, then replay the same records with the existing Manager and the candidate. Validate denial, expiry, cross-Business isolation, uncertain effects and recovery. Review real provider costs separately. Instructions and local calculations cannot enforce runtime limits. No live integration, customer or revenue is claimed here.
