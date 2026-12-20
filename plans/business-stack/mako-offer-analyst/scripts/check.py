"""Offline Offer Analyst rehearsal. Compare contribution per eligible opportunity for two matched offer cohorts. Use reconciled amounts in the same currency. Negative contribution is valid. Enter a minimum sample agreed before the trial."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--a-cases", type=int, required=True)
parser.add_argument("--a-net-cents", type=int, required=True)
parser.add_argument("--b-cases", type=int, required=True)
parser.add_argument("--b-net-cents", type=int, required=True)
parser.add_argument("--minimum-cases", type=int, required=True)
values = vars(parser.parse_args())
if any(
    abs(v) > 10**15 or (v < 0 and k not in ("a_net_cents", "b_net_cents"))
    for k, v in values.items()
):
    parser.error("Check signs and input scale")
a_cases = values["a_cases"]
a_net_cents = values["a_net_cents"]
b_cases = values["b_cases"]
b_net_cents = values["b_net_cents"]
minimum_cases = values["minimum_cases"]
if not (minimum_cases > 0):
    parser.error("Require minimum_cases>0")


def ratio(n, d):
    return round(n / d, 4) if d else None


a_per_case = ratio(a_net_cents, a_cases)
b_per_case = ratio(b_net_cents, b_cases)
sample_floor_met = min(a_cases, b_cases) >= minimum_cases
observed_delta_cents = (
    round(b_net_cents / b_cases - a_net_cents / a_cases, 4)
    if sample_floor_met
    else None
)
print(
    json.dumps(
        {
            "mode": "planning only",
            "a_per_case": a_per_case,
            "b_per_case": b_per_case,
            "sample_floor_met": sample_floor_met,
            "observed_delta_cents": observed_delta_cents,
        },
        indent=2,
    )
)
