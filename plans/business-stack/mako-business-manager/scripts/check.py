"""Offline Business Manager rehearsal. Check whether the remaining staffed minutes can cover due work in this window. Remove unavailable workers before counting capacity. Use disjoint time estimates."""

import argparse
import json

parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
parser.add_argument("--staffed-minutes", type=int, required=True)
parser.add_argument("--booked-minutes", type=int, required=True)
parser.add_argument("--recovery-minutes", type=int, required=True)
parser.add_argument("--task-minutes", type=int, required=True)
parser.add_argument("--requested-tasks", type=int, required=True)
values = vars(parser.parse_args())
if any(not 0 <= v <= 10**15 for v in values.values()):
    parser.error("Check signs and input scale")
staffed_minutes = values["staffed_minutes"]
booked_minutes = values["booked_minutes"]
recovery_minutes = values["recovery_minutes"]
task_minutes = values["task_minutes"]
requested_tasks = values["requested_tasks"]
if not (task_minutes > 0):
    parser.error("Require task_minutes>0")
available_minutes = max(0, staffed_minutes - booked_minutes - recovery_minutes)
slots = available_minutes // task_minutes
defer = max(0, requested_tasks - slots)
print(
    json.dumps(
        {
            "mode": "planning only",
            "available_minutes": available_minutes,
            "slots": slots,
            "defer": defer,
        },
        indent=2,
    )
)
