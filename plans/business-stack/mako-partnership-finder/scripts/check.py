"""Offline Partnership Finder rehearsal. Estimate referral exposure from independent settled sales. Exclude duplicates and ineligible amounts first. Apply reversals once. Enter the agreed illustrative fee in basis points, where 100 means one percent."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--eligible-cents", type=int, required=True)
parser.add_argument("--reversed-cents", type=int, required=True)
parser.add_argument("--rate-bps", type=int, required=True)
parser.add_argument("--disputed", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
eligible_cents = values["eligible_cents"]
reversed_cents = values["reversed_cents"]
rate_bps = values["rate_bps"]
disputed = values["disputed"]
if not (reversed_cents <= eligible_cents and rate_bps <= 10000 and disputed <= 1):
    parser.error(
        "Require reversed_cents<=eligible_cents and rate_bps<=10000 and disputed<=1"
    )
net_basis = eligible_cents - reversed_cents
illustrative_fee_cents = net_basis * rate_bps // 10000 if not disputed else None
print(
    json.dumps(
        {
            "mode": "planning only",
            "net_basis": net_basis,
            "illustrative_fee_cents": illustrative_fee_cents,
        },
        indent=2,
    )
)
