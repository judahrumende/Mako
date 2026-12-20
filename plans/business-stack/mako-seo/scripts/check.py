"""Offline SEO Agent rehearsal. Triage unique public URLs. Count each URL once by its earliest failing check. Exclude private, intentionally hidden and out-of-scope pages from the denominator."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--public-targets", type=int, required=True)
parser.add_argument("--fetched", type=int, required=True)
parser.add_argument("--fetch-fail", type=int, required=True)
parser.add_argument("--blocked", type=int, required=True)
parser.add_argument("--wrong-canonical", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
public_targets = values["public_targets"]
fetched = values["fetched"]
fetch_fail = values["fetch_fail"]
blocked = values["blocked"]
wrong_canonical = values["wrong_canonical"]
if not (fetch_fail + blocked + wrong_canonical <= fetched <= public_targets):
    parser.error("Require fetch_fail+blocked+wrong_canonical<=fetched<=public_targets")


def pct(n, d):
    return round(100 * n / d, 4) if d else None


unobserved = public_targets - fetched
needs_fix = fetch_fail + blocked + wrong_canonical
passed_observed = fetched - needs_fix
coverage_pct = pct(fetched, public_targets)
print(
    json.dumps(
        {
            "mode": "planning only",
            "unobserved": unobserved,
            "needs_fix": needs_fix,
            "passed_observed": passed_observed,
            "coverage_pct": coverage_pct,
        },
        indent=2,
    )
)
