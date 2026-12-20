"""Offline Supplier Finder rehearsal. Normalise one supplier quote to required units. Use one currency, the same destination and confirmed pack size. Enter all non-product charges once. Set terms_known=0 when any charge or term is uncertain."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--need", type=int, required=True)
parser.add_argument("--pack", type=int, required=True)
parser.add_argument("--minimum-packs", type=int, required=True)
parser.add_argument("--pack-cents", type=int, required=True)
parser.add_argument("--extras-cents", type=int, required=True)
parser.add_argument("--terms-known", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
need = values["need"]
pack = values["pack"]
minimum_packs = values["minimum_packs"]
pack_cents = values["pack_cents"]
extras_cents = values["extras_cents"]
terms_known = values["terms_known"]
if not (pack > 0 and need > 0 and terms_known <= 1):
    parser.error("Require pack>0 and need>0 and terms_known<=1")


def ratio(n, d):
    return round(n / d, 4) if d else None


packs = max(minimum_packs, (need + pack - 1) // pack)
excess_units = packs * pack - need
landed_cents = packs * pack_cents + extras_cents if terms_known else None
per_needed_unit = ratio(landed_cents, need) if terms_known else None
print(
    json.dumps(
        {
            "mode": "planning only",
            "packs": packs,
            "excess_units": excess_units,
            "landed_cents": landed_cents,
            "per_needed_unit": per_needed_unit,
        },
        indent=2,
    )
)
