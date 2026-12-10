# Run and schedule jobs

The CLI queues explicit work, runs one due job with `work`, or dispatches jobs through the supervisor. Inspect the job, workspace output, and spend to verify completion.

## Sub-features

- `job-run` queues and runs a job and records its charge.
- `job-message` wakes an agent before its scheduled follow-up.
- `job-review` leaves an uncertain interrupted attempt for review.
- `job-supervise` dispatches due jobs in one fleet slot and runs future work when due.
- `job-schedule` creates, lists, and stops recurring work.

## How to get to it (user POV)

Run `enqueue`, `message`, `work`, `schedule`, `schedules`, or `supervise` on the CLI. Read progress with `jobs`, `job`, `spend`, and `inspect`, or open the island's **Recent jobs** section.

## Driving it with the standalone CLI verifier

Preconditions: Doctor passes and `dist/index.js` is built. No external key or paid flag is supplied. The standalone verifier uses its own disposable fleet and an inference server on loopback.

- **Run, recover, and supervise.** Run `verify_env node scripts/verify-standalone.mjs --fleet 2>&1 | tee "$EVIDENCE/jobs.log"`. Require exit 0 with `pipefail` set. The verifier runs built CLI commands and checks real workspace files, exact fixture spend, no idle calls, recovery after interruption, one fleet slot, and the future-job timer.
- **Set and stop a recurring job.** Run `cli init verify-schedule 'Only run approved fixture work.'` then `cli schedule verify-schedule daily-report 1440 'Write report.md from approved inputs.'` and `cli schedules verify-schedule`. Expect an enabled `daily-report` schedule with the given prompt. Run `cli schedule-stop verify-schedule daily-report`, then `cli schedules verify-schedule` and `cli jobs verify-schedule`. Confirm the schedule is disabled and no job ran. Save the command output. This tests schedule management; the standalone fleet check exercises a future one-time job.

## Gotchas

- Do not run `work` or `supervise` without the fixture if the test needs inference.
- The CLI verifier does not prove rendering in **Recent jobs**. Open the island separately if the change affects that view.
- The fixture injects inference responses; it does not establish provider caps or billing accuracy on an actual account.
