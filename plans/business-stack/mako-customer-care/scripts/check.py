"""Offline Customer Care rehearsal. Measure outcomes of a fixed support cohort at one cutoff. Count each case once. Reopened means cases previously closed that are open again at cutoff."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--cases", type=int, required=True)
parser.add_argument("--ever-closed", type=int, required=True)
parser.add_argument("--reopened", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
cases = values["cases"]
ever_closed = values["ever_closed"]
reopened = values["reopened"]
if not (reopened <= ever_closed <= cases):
    parser.error("Require reopened<=ever_closed<=cases")


def pct(n, d):
    return round(100 * n / d, 4) if d else None


still_open = cases - ever_closed + reopened
resolved_pct = pct(ever_closed - reopened, cases)
reopened_pct = pct(reopened, ever_closed)
print(
    json.dumps(
        {
            "mode": "planning only",
            "still_open": still_open,
            "resolved_pct": resolved_pct,
            "reopened_pct": reopened_pct,
        },
        indent=2,
    )
)
