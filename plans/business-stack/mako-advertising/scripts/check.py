"""Offline Advertising Agent rehearsal. Bound ad exposure within one authorised window. Pending spend must exclude amounts already reported. Include a conservative allowance for unreported delivery and currency conversion. Use fresh=0 for uncertain data."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--limit-cents", type=int, required=True)
parser.add_argument("--reported-cents", type=int, required=True)
parser.add_argument("--pending-cents", type=int, required=True)
parser.add_argument("--lag-cents", type=int, required=True)
parser.add_argument("--fresh", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
limit_cents = values["limit_cents"]
reported_cents = values["reported_cents"]
pending_cents = values["pending_cents"]
lag_cents = values["lag_cents"]
fresh = values["fresh"]
if not (fresh <= 1):
    parser.error("Require fresh<=1")
modeled_exposure = reported_cents + pending_cents + lag_cents
excess_cents = max(0, modeled_exposure - limit_cents)
review_headroom = max(0, limit_cents - modeled_exposure) if fresh else None
print(
    json.dumps(
        {
            "mode": "planning only",
            "modeled_exposure": modeled_exposure,
            "excess_cents": excess_cents,
            "review_headroom": review_headroom,
        },
        indent=2,
    )
)
