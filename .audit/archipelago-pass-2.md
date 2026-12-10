# Archipelago Pass 2 handoff

I ran the four implementation gates in order on Node `22.23.5` and pnpm `10.28.1`. The transition runs have partial retained logs; the final replay captured the exact commands and outputs. No paid request, fund movement, service installation, Git commit, push, or publication took place.

## Source and state preservation

`~/.archipelago-pass2-source.Szb2q2/` is a private local backup. It contains the original checkout's `HEAD`, binary dirty diff, untracked archive, and `retired/` copies of removed modules and tests. This includes the prior dashboard and revenue work, the removed provider and orchestration code, and the prior built runtime. The dashboard and revenue sources remain active in this checkout. Graphify refreshed its generated graph and rotated its dated snapshot; the original untracked archive also contains the pre-pass graph.

The pre-pass dirty checkout was reconstructed and built offline in a scratch directory. To reconstruct it again, run these commands from the current repository root. This gives you an independent copy and leaves the current worktree in place.

```sh
backup="$HOME/.archipelago-pass2-source.Szb2q2"
rollback="$(mktemp -d "${TMPDIR:-/tmp}/archipelago-rollback.XXXXXX")"
git archive "$(cat "$backup/HEAD")" | tar xf - -C "$rollback"
(cd "$rollback" && git apply --binary "$backup/working-tree.patch" && tar xf "$backup/untracked.tar")
```

This restores source files, not agent data. Follow the state rollback steps in the operator guide before starting a writer.

No production database was supplied or found at the default path. The import check copied a database using the retained Pass 1 schema with seeded identity and memory. It preserved both and made the memory available to the imported agent. Import and backup use SQLite's online snapshot API. Neither changes the source database's records.

## Changes and verification

| Gate | Main files | Observed result |
| --- | --- | --- |
| OpenRouter | `src/inference/openrouter.ts`, `src/agent/provider.ts`, `src/__tests__/openrouter.test.ts` | The transition build and 32 provider/orchestrator tests passed in-session; their output was not retained separately. The final adapter is the only live model client. It pins the model, rejects keys capped above the lifetime limit, and records actual usage in USD nanos. It records the charge and stops if the provider fails to confirm the model. |
| Local runtime | `src/agent/local-loop.ts`, `src/agent/workspace.ts`, `src/local-config.ts`, `src/index.ts`, `src/revenue-cli.ts`, `packages/cli/`, both manifests and the pnpm lock | The standalone CLI completed a loopback-only tool round trip before the scheduler was added. Removed the managed provider client, credit logic, sandbox and child tools, remote services, old setup paths, and their deps and tests. Retired source and tests are outside the repo in the private backup. |
| Jobs | `src/state/jobs.ts`, `src/dispatch-lock.ts`, `src/agent/worker.ts`, `scripts/verify-standalone.mjs` | Fresh and imported fixtures completed through the built CLI. Two agents kept separate files, state, and usage. A message ran before an existing follow-up. No due work made zero inference calls. After a forced worker kill, the uncertain attempt remained visible and was never retried. Recovery now requires a live worker-lock handle. |
| Supervisor | `src/supervisor.ts`, `src/index.ts`, `scripts/launchd/`, `.github/workflows/`, `scripts/backup-restore.*` | Twenty agents each queued and completed fixture work. Process sampling saw one direct worker at a time. The resident supervisor also handled a new message ahead of a scheduled job, ran a future job, and exited on `SIGTERM`. `plutil -lint` accepted the template. An online WAL backup restored the fixture row and rejected an overwrite. |

The current Node 22 / pnpm 10.28.1 verification passed frozen offline install, typecheck, build, and all 595 tests in 25 active test files. The added job tests cover additive schema migration, call/token/retry usage through continuations, checkpoint resume, and review of uncertain effects. The updated built-CLI fixture passed with `--fleet`: it simulated an hour between controlled supervisor scans with no due work and zero inference requests, inherited cumulative call limits across a follow-up, kept a message from deleting that follow-up, recovered an uncertain worker kill without replay, paused an invalid-key agent while retaining its job, and sampled one worker process across 20 queued agents. Existing dashboard, revenue, and license work remain in the checkout. Tests tied to retired APIs are preserved in the private archive, not part of the current test count.

The CLI pilot commands and state rollback steps are in [`DOCUMENTATION.md`](../DOCUMENTATION.md). No live provider request, paid work, service installation, or reboot test took place.

The job migration is additive. On first agent startup, `JobStore` adds `claim_started_at`, `work_ms`, and `retry_count` to an existing `agent_jobs` table and creates `job_checkpoints`; it leaves existing jobs and provider usage intact. Back up the agent database before the first upgraded worker. Rollback means stopping the supervisor and restoring the paired pre-upgrade source and database backup. Do not point the prior runtime at an upgraded database.

The follow-up verification also passed `pnpm exec vitest run src/__tests__/jobs.test.ts src/__tests__/openrouter.test.ts src/__tests__/workspace.test.ts`, the full `pnpm test` suite, and `node scripts/verify-standalone.mjs --fleet`. Run `./scripts/archipelago.sh` followed by the fixture command to rebuild and repeat the local CLI checks.

## Rollout

[The two-agent pilot, backup, and rollback commands](../DOCUMENTATION.md) start with a temporary fixture and a separate fleet. For a live rollout, use distinct capped keys and native OpenRouter billing. The local cost cap checks settled usage, so the provider cap is needed to bound a final in-flight call. Reconcile unknown charges and job effects before resuming a paused agent.

Paid OpenRouter quality and cost reconciliation, overnight operation, physical reboot recovery, and memory and swap behavior at 20 agents on the 8 GB Mac are unverified. No destination repository was supplied; `origin` was not changed.
