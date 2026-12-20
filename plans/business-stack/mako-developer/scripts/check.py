"""Offline Developer Agent rehearsal. Check required evidence against the exact candidate revision. Count required checks once, including blocked and skipped checks in required. Set journey_passed only after exercising the affected behaviour."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--required", type=int, required=True)
parser.add_argument("--passed", type=int, required=True)
parser.add_argument("--failed", type=int, required=True)
parser.add_argument("--journey-passed", type=int, required=True)
parser.add_argument("--same-revision", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
required = values["required"]
passed = values["passed"]
failed = values["failed"]
journey_passed = values["journey_passed"]
same_revision = values["same_revision"]
if not (passed + failed <= required and same_revision <= 1 and journey_passed <= 1):
    parser.error(
        "Require passed+failed<=required and same_revision<=1 and journey_passed<=1"
    )
unobserved = required - passed - failed
ready_for_review = bool(
    same_revision and journey_passed and required and passed == required
)
print(
    json.dumps(
        {
            "mode": "planning only",
            "unobserved": unobserved,
            "ready_for_review": ready_for_review,
        },
        indent=2,
    )
)
