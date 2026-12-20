# Sync the workspace independently of paid hosting

Mako offers a browser dashboard alongside the local application. Supabase Postgres holds authoritative workspace records and local SQLite holds a working copy for fast reads and eligible offline work. During a Connectivity pause, allow cached reads and eligible local tasks, defer actions that need current authority, external access or financial commitments, and reconcile changes on reconnect.

To recover from a lost computer, sync the Owner's profile, settings, agents, conversations, memory, jobs, financial records and recoverable execution state to Supabase Postgres even during local execution. Store workspace files, generated products and documents in private object storage and credentials in the [managed vault](0013-cloud-credential-vault.md). Restore under the [single active runtime rule](0012-owner-accounts-and-cloud-execution.md) and surface any browser or device-bound connections that require fresh authorization.

## Import the existing Mac installation

After verifying the Owner, automatically inventory and back up the local installation before importing agents, conversations, Businesses, financial records, settings and files. Transfer eligible credentials through the vault and flag connections requiring fresh sign-in. Keep the original installation intact until the imported records, files, pending actions and connections have been checked. Keep execution on a single runtime throughout the transition.

## Recovery history

Sync continuously, take daily snapshots and create additional recovery points before major migrations or destructive changes. Back up file contents separately from database records. Target 30 days of recovery history subject to storage costs.

Support selective recovery of files, projects, agent configurations, memories and eligible records. Preserve financial history, completed orders, external actions and permission revocations. Restoration must never replay an email, purchase or payment.
