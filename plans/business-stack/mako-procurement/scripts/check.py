"""Offline Procurement Agent rehearsal. Compare one purchase line with matching units, cumulative accepted receipts and cumulative invoice quantity. Enter all invoice costs and the approved ceiling on the same basis."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--ordered", type=int, required=True)
parser.add_argument("--accepted", type=int, required=True)
parser.add_argument("--billed", type=int, required=True)
parser.add_argument("--approved-cents", type=int, required=True)
parser.add_argument("--invoice-cents", type=int, required=True)
parser.add_argument("--terms-match", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
ordered = values["ordered"]
accepted = values["accepted"]
billed = values["billed"]
approved_cents = values["approved_cents"]
invoice_cents = values["invoice_cents"]
terms_match = values["terms_match"]
if not (terms_match <= 1 and ordered > 0):
    parser.error("Require terms_match<=1 and ordered>0")
still_due = max(0, ordered - accepted)
unmatched_units = max(0, billed - min(ordered, accepted))
over_cap = max(0, invoice_cents - approved_cents)
hold = bool(not terms_match or unmatched_units or over_cap or accepted > ordered)
print(
    json.dumps(
        {
            "mode": "planning only",
            "still_due": still_due,
            "unmatched_units": unmatched_units,
            "over_cap": over_cap,
            "hold": hold,
        },
        indent=2,
    )
)
