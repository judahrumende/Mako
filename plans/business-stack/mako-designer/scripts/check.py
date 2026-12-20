"""Offline Designer Agent rehearsal. Account for the approved design matrix. Use distinct viewport, theme, state and motion combinations. Exclude only documented inapplicable combinations. Count each tested combination once."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--widths", type=int, required=True)
parser.add_argument("--themes", type=int, required=True)
parser.add_argument("--states", type=int, required=True)
parser.add_argument("--motions", type=int, required=True)
parser.add_argument("--excluded", type=int, required=True)
parser.add_argument("--tested", type=int, required=True)
parser.add_argument("--failing", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
widths = values["widths"]
themes = values["themes"]
states = values["states"]
motions = values["motions"]
excluded = values["excluded"]
tested = values["tested"]
failing = values["failing"]
if not (
    min(widths, themes, states, motions) > 0
    and failing <= tested <= widths * themes * states * motions - excluded
):
    parser.error(
        "Require min(widths,themes,states,motions)>0 and failing<=tested<=widths*themes*states*motions-excluded"
    )


def pct(n, d):
    return round(100 * n / d, 4) if d else None


expected = widths * themes * states * motions - excluded
remaining = expected - tested
needs_attention = remaining + failing
observed_coverage_pct = pct(tested, expected)
print(
    json.dumps(
        {
            "mode": "planning only",
            "expected": expected,
            "remaining": remaining,
            "needs_attention": needs_attention,
            "observed_coverage_pct": observed_coverage_pct,
        },
        indent=2,
    )
)
