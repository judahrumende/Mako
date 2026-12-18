# CI runner budget

[Run 50231344424](https://github.com/judahrumende/Mako/actions/runs/50231344424)
reached the 10-minute test-step limit. Its log reported 27 completed test
files and 574 tests before cancellation. The repository at that revision
contained 136 test files. The longest reported completed file took 118 seconds,
with two others taking 74 and 70 seconds. The reported durations overlap when
Vitest runs files concurrently, so their sum is not elapsed runner time.

A simple proportional estimate from the observed file count is about 50 minutes
for the full suite. File costs vary, and this run did not establish the actual
completion time. The test step therefore has a 60-minute limit and the job a
90-minute limit, leaving room for installation, build, command checks and the
three separately bounded rehearsals. Review actual durations after a complete
hosted run before adjusting the budget.

Feature branches are checked on pull requests. Pushes to main also run CI
after merge. A newer run for the same pull request or main ref cancels its
superseded run. Release tag checks remain in the release workflow.
