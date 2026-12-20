# Shared role guidance

A queued Chief of Staff Job can use `share_role_guidance` to list eligible
sources and targets, share a Manager-approved catalog correction with a
matching role in another Business, or retire an active shared revision.
The tool requires all its fields. Supply empty strings and zero for unused
fields. Use `action=list` to inspect sources, targets, revisions, reviews and
recorded outcomes. For `action=share`, supply the source agent, its approved
version, the target agent and recipe 0 or 1. For `action=rollback`, supply the
target agent and active shared version.

Sharing requires an active Manager-reviewed source with passing isolated
success, failure and replay checks. Both roles must support the catalog
comparison and have the same role name. The source's private evidence and
draft text are never copied. Shared instructions come from a small fixed
registry and cannot add tools, funds or permissions. The receiving Manager
can inspect its own Jobs and pins, and existing Business scope checks prevent
access to another Business's source records.

The private `shared-learning.db` records the source identity and revision,
reviewer, target scope, recipe digest, checks, supersession, review decisions
and Job outcomes. Jobs freeze the selected bytes before execution. Retirement
restores the closest superseded revision with a verified success and no
recorded failure. If none qualifies, new Jobs use their existing local role
guidance or the role's normal instructions. Running and resumed Jobs retain
their original pins. The Chief must explicitly retire a revision after
reviewing a failure.

This implementation supports the catalog correction recipe only. It does not
share arbitrary model-written instructions or grant additional capabilities.
The isolated regression test uses a local provider fixture and disposable
fleet data. Run it with
`pnpm exec vitest run src/__tests__/shared-role-learning.test.ts src/__tests__/role-learning.test.ts --maxWorkers=1 --minWorkers=1`
under Node 22.
