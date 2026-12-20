"""Offline Money Monitor rehearsal. Calculate one-currency cash contribution after known attributable costs. Enter settlements before reversals. Include known fees once. Pass costs_complete as 0 when any attributable charge is unresolved."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--settled-cents", type=int, required=True)
parser.add_argument("--reversed-cents", type=int, required=True)
parser.add_argument("--direct-cents", type=int, required=True)
parser.add_argument("--freight-cents", type=int, required=True)
parser.add_argument("--fees-cents", type=int, required=True)
parser.add_argument("--other-cents", type=int, required=True)
parser.add_argument("--costs-complete", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
settled_cents = values["settled_cents"]
reversed_cents = values["reversed_cents"]
direct_cents = values["direct_cents"]
freight_cents = values["freight_cents"]
fees_cents = values["fees_cents"]
other_cents = values["other_cents"]
costs_complete = values["costs_complete"]
if not (reversed_cents <= settled_cents and costs_complete <= 1):
    parser.error("Require reversed_cents<=settled_cents and costs_complete<=1")
net_receipts = settled_cents - reversed_cents
after_known_costs = (
    net_receipts - direct_cents - freight_cents - fees_cents - other_cents
)
complete_contribution = after_known_costs if costs_complete else None
print(
    json.dumps(
        {
            "mode": "planning only",
            "net_receipts": net_receipts,
            "after_known_costs": after_known_costs,
            "complete_contribution": complete_contribution,
        },
        indent=2,
    )
)
