"""Offline Content Creator rehearsal. Check a content batch before review. Count factual claims once. Expired claims are a subset of sourced claims. Count assets separately from claims."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--claims", type=int, required=True)
parser.add_argument("--sourced", type=int, required=True)
parser.add_argument("--expired", type=int, required=True)
parser.add_argument("--assets", type=int, required=True)
parser.add_argument("--previewed", type=int, required=True)
parser.add_argument("--rights-missing", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
claims = values["claims"]
sourced = values["sourced"]
expired = values["expired"]
assets = values["assets"]
previewed = values["previewed"]
rights_missing = values["rights_missing"]
if not (
    expired <= sourced <= claims and previewed <= assets and rights_missing <= assets
):
    parser.error(
        "Require expired<=sourced<=claims and previewed<=assets and rights_missing<=assets"
    )
claims_to_fix = claims - sourced + expired
missing_previews = assets - previewed
review_ready = bool(
    assets and not (claims_to_fix or missing_previews or rights_missing)
)
print(
    json.dumps(
        {
            "mode": "planning only",
            "claims_to_fix": claims_to_fix,
            "missing_previews": missing_previews,
            "review_ready": review_ready,
        },
        indent=2,
    )
)
