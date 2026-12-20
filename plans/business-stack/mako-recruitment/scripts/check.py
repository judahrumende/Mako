"""Offline Recruitment Agent rehearsal. Estimate interview scheduling capacity using aggregate availability only. Use mutually available interviewer minutes after calendar conflicts. Never pass applicant records or scores."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--available-minutes", type=int, required=True)
parser.add_argument("--interview-minutes", type=int, required=True)
parser.add_argument("--reset-minutes", type=int, required=True)
parser.add_argument("--meetings", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
available_minutes = values["available_minutes"]
interview_minutes = values["interview_minutes"]
reset_minutes = values["reset_minutes"]
meetings = values["meetings"]
if not (interview_minutes > 0):
    parser.error("Require interview_minutes>0")
block_minutes = interview_minutes + reset_minutes
slots = available_minutes // block_minutes
unscheduled = max(0, meetings - slots)
print(
    json.dumps(
        {
            "mode": "planning only",
            "block_minutes": block_minutes,
            "slots": slots,
            "unscheduled": unscheduled,
        },
        indent=2,
    )
)
