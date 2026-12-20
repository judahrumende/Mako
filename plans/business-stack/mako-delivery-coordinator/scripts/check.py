"""Offline Delivery Coordinator rehearsal. Check one order with equal units and a cumulative sequence. Count a unit in each stage it reached. Pass the present payment or contractual release gate as 1 only with current evidence."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--promised", type=int, required=True)
parser.add_argument("--verified", type=int, required=True)
parser.add_argument("--transmitted", type=int, required=True)
parser.add_argument("--accepted", type=int, required=True)
parser.add_argument("--release-current", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
promised = values["promised"]
verified = values["verified"]
transmitted = values["transmitted"]
accepted = values["accepted"]
release_current = values["release_current"]
if not (accepted <= transmitted <= verified <= promised and release_current <= 1):
    parser.error(
        "Require accepted<=transmitted<=verified<=promised and release_current<=1"
    )
need_verification = promised - verified
eligible_for_release_review = (verified - transmitted) if release_current else 0
awaiting_acceptance = transmitted - accepted
print(
    json.dumps(
        {
            "mode": "planning only",
            "need_verification": need_verification,
            "eligible_for_release_review": eligible_for_release_review,
            "awaiting_acceptance": awaiting_acceptance,
        },
        indent=2,
    )
)
