"""Offline Chief of Staff rehearsal. Protect existing obligations before considering new portfolio spending. Use one currency and time window. Enter the remaining approved limit before subtracting open commitments."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--remaining-cents", type=int, required=True)
parser.add_argument("--protected-cents", type=int, required=True)
parser.add_argument("--reserved-cents", type=int, required=True)
parser.add_argument("--proposal-cents", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
remaining_cents = values["remaining_cents"]
protected_cents = values["protected_cents"]
reserved_cents = values["reserved_cents"]
proposal_cents = values["proposal_cents"]
headroom_cents = max(0, remaining_cents - protected_cents - reserved_cents)
shortfall_cents = max(0, proposal_cents - headroom_cents)
existing_deficit_cents = max(0, protected_cents + reserved_cents - remaining_cents)
print(
    json.dumps(
        {
            "mode": "planning only",
            "headroom_cents": headroom_cents,
            "shortfall_cents": shortfall_cents,
            "existing_deficit_cents": existing_deficit_cents,
        },
        indent=2,
    )
)
