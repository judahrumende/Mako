"""Offline Inventory Manager rehearsal. Plan one SKU at one site by one date. On-hand includes reserved and quarantined units in separate buckets. Demand excludes already reserved units. Count only confirmed timely receipts."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--on-hand", type=int, required=True)
parser.add_argument("--reserved", type=int, required=True)
parser.add_argument("--quarantine", type=int, required=True)
parser.add_argument("--inbound", type=int, required=True)
parser.add_argument("--demand", type=int, required=True)
parser.add_argument("--buffer", type=int, required=True)
parser.add_argument("--pack", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
on_hand = values["on_hand"]
reserved = values["reserved"]
quarantine = values["quarantine"]
inbound = values["inbound"]
demand = values["demand"]
buffer = values["buffer"]
pack = values["pack"]
if not (pack > 0 and reserved + quarantine <= on_hand):
    parser.error("Require pack>0 and reserved+quarantine<=on_hand")
usable = on_hand - reserved - quarantine
gap = max(0, demand + buffer - usable - inbound)
proposed_units = ((gap + pack - 1) // pack) * pack
print(
    json.dumps(
        {
            "mode": "planning only",
            "usable": usable,
            "gap": gap,
            "proposed_units": proposed_units,
        },
        indent=2,
    )
)
