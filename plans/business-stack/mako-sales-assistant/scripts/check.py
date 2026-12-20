"""Offline Sales Assistant rehearsal. Reconcile one matured quote cohort. Count each opportunity once and exclude test orders. Use a nested cohort where each accepted order belongs to a quoted opportunity."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--eligible", type=int, required=True)
parser.add_argument("--quoted", type=int, required=True)
parser.add_argument("--accepted", type=int, required=True)
parser.add_argument("--settled", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
eligible = values["eligible"]
quoted = values["quoted"]
accepted = values["accepted"]
settled = values["settled"]
if not (settled <= accepted <= quoted <= eligible):
    parser.error("Require settled<=accepted<=quoted<=eligible")


def pct(n, d):
    return round(100 * n / d, 4) if d else None


open_or_lost = quoted - accepted
awaiting_settlement = accepted - settled
acceptance_pct = pct(accepted, quoted)
settled_per_eligible_pct = pct(settled, eligible)
print(
    json.dumps(
        {
            "mode": "planning only",
            "open_or_lost": open_or_lost,
            "awaiting_settlement": awaiting_settlement,
            "acceptance_pct": acceptance_pct,
            "settled_per_eligible_pct": settled_per_eligible_pct,
        },
        indent=2,
    )
)
