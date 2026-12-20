"""Offline Marketing Agent rehearsal. Estimate campaign contribution against a comparable holdout. Use equal observation time, disjoint groups and reconciled contribution before this campaign cost."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--exposed", type=int, required=True)
parser.add_argument("--control", type=int, required=True)
parser.add_argument("--exposed-cents", type=int, required=True)
parser.add_argument("--control-cents", type=int, required=True)
parser.add_argument("--spend-cents", type=int, required=True)
values = vars(parser.parse_args())
if any(
    abs(v) > 10**15 or (v < 0 and k not in ("exposed_cents", "control_cents"))
    for k, v in values.items()
):
    parser.error("Check signs and input scale")
exposed = values["exposed"]
control = values["control"]
exposed_cents = values["exposed_cents"]
control_cents = values["control_cents"]
spend_cents = values["spend_cents"]


def ratio(n, d):
    return round(n / d, 4) if d else None


expected_baseline_cents = ratio(control_cents * exposed, control)
observed_excess_cents = (
    round(exposed_cents - spend_cents - control_cents * exposed / control, 4)
    if control and exposed
    else None
)
print(
    json.dumps(
        {
            "mode": "planning only",
            "expected_baseline_cents": expected_baseline_cents,
            "observed_excess_cents": observed_excess_cents,
        },
        indent=2,
    )
)
