# Keep development and disaster recovery independent of production

Use a disposable local Supabase development environment with simulated credentials and payments, separate from the Owner's private production project. Prefer Australian regions for the primary database, key management and backups wherever practical. Verify the actual location and cost of each service before provisioning.

## Recovery after provider loss

Maintain independent encrypted backups on the Owner's Mac and with a separate cloud storage provider so loss of the primary project does not prevent recovery. Protect the recovery material separately from the encrypted data. Verify recovery of [workspace records and files](0016-workspace-sync.md) in isolation with primary services unavailable, keeping live execution and external actions disabled throughout the drill.
