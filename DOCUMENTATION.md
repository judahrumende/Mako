# Operate Archipelago

## Configure a local agent

Double-click **Start Archipelago.command** on macOS, or use the Terminal command below. If startup is blocked, **Setup Help.html** works offline, even without Node.js. Use `./scripts/archipelago.sh doctor` to rerun the prerequisite checks. Build the runtime separately with `./scripts/archipelago.sh` before using the worker CLI.

```sh
./scripts/archipelago.sh dashboard
```

Open `http://127.0.0.1:4173` and choose **Set up Chief of Staff** on Home, or go to **Agents → Create agent** for a specialist. Create a standard [OpenRouter API key](https://openrouter.ai/settings/keys) with a non-resetting cap of 1 USD or less. Paste it into **OpenRouter API key**. Archipelago saves it to a private mode-600 file, outside browser storage and `agent.json`.

Open the agent’s **Settings** to manage its provider key. Use **Finance → Invoices** to invoice customers and **Finance → Purchases** to set purchase limits. Archipelago records payments and approvals locally. It does not hold money.

The only inference model is GLM 5.3 Flash. To switch an existing agent, open its **Settings** tab and choose **Add key**. Jobs, workspaces, and historical usage stay with the agent. Add an OpenRouter key before resuming old jobs. If you manage the retired agent's key externally, add `_OPENROUTER` to its original environment variable or secret file name, and put the new key there.

To review a specialist proposed by the Chief of Staff, open its completed job and select **Review suggested agent** to prefill the worker’s name and instructions. Review both and paste a new capped key before you create the worker.

Creating an agent does not queue work or start a worker. Open its agent page to browse files, review jobs, and manage provider keys. **Check key** checks provider metadata. **Test model** makes a small inference request and can incur a charge. **Replace key** updates a validated key between jobs. For an externally managed OpenRouter key, rotate the key in its current secret source.

Queue an approved prompt explicitly, then run a bounded job in the foreground:

```sh
node dist/index.js enqueue ID "Approved task"
ARCHIPELAGO_ALLOW_PAID=1 node dist/index.js work ID
```

Set the OpenRouter key spending cap before enabling paid inference. New dashboard agents use manual dispatch until you enable unattended mode.

## Enable unattended work

1. Set spending controls for each production provider used by this agent. Choose a daily budget, a lifetime budget, and a conservative upper cost per request. Enter all three as integer billionths of a US dollar. The local reservation uses these values and counts any unreported charge against the budget. A provider can still charge more than the reservation for an in-flight request. Use provider-controlled limits to bound that exposure.
2. Enable unattended dispatch and set the first recurring job. These are example limits and a daily schedule:

   ```sh
   node dist/index.js unattended ID 100000000 1000000000 10000000 --provider-limits-set
   node dist/index.js schedule ID daily-report 1440 'Write report.md in the workspace and verify the result.'
   ARCHIPELAGO_ALLOW_PAID=1 node dist/index.js supervise
   ```

3. Run the supervisor on an always-on host when jobs must run while your workstation sleeps. A missed schedule produces one catch-up job. A schedule with a job in review waits. Two verified runs that propose a workflow can activate a reusable procedure. The agent pins the active version when it starts the next job for that schedule. Use **Learned workflows** in the agent’s Settings to disable the procedure or select an earlier version.
4. Set `ARCHIPELAGO_ALERT_URL` and `ARCHIPELAGO_ALERT_TOKEN` in the supervisor environment to receive exception alerts. The destination must accept authenticated HTTPS POST requests, use `Idempotency-Key` to deduplicate retries, and return a success status. The payload contains the agent ID, job ID, and alert kind.

Use `archipelago fleet-pause` to pause unattended work across the fleet. Use `archipelago fleet-resume` to allow dispatch again. An in-flight request can still incur a charge. To revert one agent to manual dispatch, run `archipelago unattended ID off`.

## Run a two-agent pilot

These steps use the CLI and externally managed OpenRouter keys.

1. Use Node 22. Run these commands from the repository root:

   ```sh
   ./scripts/archipelago.sh
   node scripts/verify-standalone.mjs --fleet
   ```

2. Use a new private fleet directory. Initialize two agents before using any paid key:

   ```sh
   export ARCHIPELAGO_HOME="$HOME/.archipelago-pilot"
   umask 077
   node dist/index.js init alpha "Work only on operator-approved notes in your workspace."
   node dist/index.js init beta "Work only on operator-approved notes in your workspace."
   node dist/index.js list
   ```

3. Before a paid pilot, approve both prompts and a spend limit. In OpenRouter, create two distinct capped API keys with automatic refill disabled. Use native OpenRouter billing for this pilot. The default app limits are $0.10 per UTC day and $1 lifetime per agent. Set a matching or lower provider cap for each key. The provider cap is the external guardrail. The app checks settled charges before each call, so one final call can cross a local threshold.

4. Store the keys in a private directory. Use your secret manager or a private editor to put each key in the named file. Do not put keys in command arguments, `agent.json`, SQLite, the workspace, or launchd property lists.

   ```sh
   export ARCHIPELAGO_SECRETS_DIR="$HOME/.archipelago-pilot-keys"
   mkdir -m 700 "$ARCHIPELAGO_SECRETS_DIR"
   # Create separate mode-600 files named ARCHIPELAGO_KEY_ALPHA and ARCHIPELAGO_KEY_BETA.
   ```

   You can supply the corresponding per-agent environment variables instead. The worker uses that source if it is set. It never switches keys after a rejection. `ARCHIPELAGO_ALLOW_PAID=1` is required for live inference. The worker rejects a reported cap above the agent's configured lifetime limit. Check the reset schedule and billing settings in your account before approving the pilot.

5. After approving paid work, run the supervisor in the foreground:

   ```sh
   node dist/index.js enqueue alpha "Write alpha.txt with one sentence confirming the pilot."
   node dist/index.js enqueue beta "Write beta.txt with one sentence confirming the pilot."
   ARCHIPELAGO_ALLOW_PAID=1 node dist/index.js supervise
   ```

6. From a second terminal with the same `ARCHIPELAGO_HOME`, inspect the files and charges. Send one new message to check wake latency. Stop the supervisor with Ctrl+C after the jobs settle.

   ```sh
   node dist/index.js inspect alpha
   node dist/index.js jobs alpha
   node dist/index.js spend alpha
   node dist/index.js inspect beta
   node dist/index.js message alpha "Report what you wrote without changing any files."
   ```

The pilot should use one worker slot. Compare each agent's requested model, tokens, and actual charges with OpenRouter activity. Measure queue wait, process memory, OS memory pressure, and swap on the Mac before increasing the number of configured agents. Sleep and network loss interrupt availability.

## Schedule and inspect jobs

| Command | Effect |
| --- | --- |
| `archipelago enqueue ID PROMPT [--at ISO_TIME]` | Queue a prompt now or at an ISO timestamp with a time zone. |
| `archipelago message ID TEXT` | Save a message in the agent's inbox and queue an immediate job. |
| `archipelago list` / `inspect ID` | Show state, next due job, spend, and review count. |
| `archipelago jobs ID` / `spend ID` | Show recent jobs or usage, including pending charges to reconcile. |
| `archipelago pause ID` / `resume ID` | Stop or reenable dispatch. A request already in flight may still incur a charge. |
| `archipelago work ID` | Claim and run at most one due job in the same fleet slot. |
| `archipelago supervise [--once]` | Run the supervisor, or attempt a single dispatch. |

An agent can propose one follow-up per job from five minutes to seven days later. The follow-up is stored only if the job completes. A message can wake the agent before its follow-up is due. No startup or idle prompt is sent. Queue a job explicitly after `init`. `agent.json` caps each job and its follow-up chain at one to twelve model calls, 120,000 reported tokens, five minutes of active time, and two transport retries by default. Local state and checkpoints let a stopped worker resume after its last settled model response. A job with an uncertain provider charge or unfinished tool effect goes to operator review instead of replaying that effect.

When a job needs review, inspect its output, any workspace changes, and OpenRouter activity before taking further action. For an unresolved charge, enter the confirmed amount in billionths of a dollar. For example, `$0.000012345` is `12345` nanos. Use `0` only after confirming there was no charge.

```sh
node dist/index.js reconcile-usage alpha ATTEMPT_ID 12345
node dist/index.js review alpha JOB_ID failed
node dist/index.js resume alpha
```

`review` accepts `succeeded` or `failed`. It does not replay the job or generate its follow-up. Queue a new job only after resolving what the previous attempt changed.

### Confirm an estimated OpenAI charge

Use `node dist/index.js job alpha JOB_ID` to find the attempt and request IDs. Check independent billing evidence for that exact request. If the provider only shows an aggregate amount, the charge differs, or the request cannot be identified, leave the estimate unconfirmed.

Once the agent has stopped working, enter the independently confirmed amount in USD nanos.

```sh
node dist/index.js confirm-openai-charge alpha ATTEMPT_ID REQUEST_ID CONFIRMED_USD_NANOS
```

This local command records your confirmation only when both IDs and the amount match the stored OpenAI attempt. It does not contact the provider, change the original estimate, or alter budget totals. Repeating the same confirmation preserves the original timestamp.

## Assign reviewed skills to a fleet role

Put `skill-roles.json` in `ARCHIPELAGO_HOME`. The default fleet is `~/.archipelago`. Assign one role per agent and one agent per role in a business. Each role has up to 12 approved skills. Keep the manifest under 512 KiB. Do not give two roles in the same business the same skill.

Use a new agent when moving work to a different business. An existing agent keeps its workspace and memory.

```json
{
  "roles": [{
    "business": "report-shop",
    "role": "analyst",
    "agent": "alpha",
    "catalogReportSchedule": "supplier",
    "skills": [{
      "name": "compare-catalogs",
      "description": "Compare approved supplier catalogs and check the resulting changes.",
      "requiredTools": ["read_file", "write_file"],
      "files": { "SKILL.md": "REPLACE_WITH_LOWERCASE_SHA256" }
    }]
  }]
}
```

Review the skill and its license before copying it. Save the body as `skills/<name>/<body-sha256>/SKILL.md` inside the fleet directory. Run `shasum -a 256` on each reviewed file and record its hash in `files`. For a reference, use a path such as `references/units.md` in both the manifest and the package. Keep each file under 12 KB. Keep the manifest and skill packages outside agent workspaces. See the [business skill catalog](.audit/business-skills-catalog.md) for candidates.

The worker selects relevant active skills from the assigned role before a Job starts. Optional `appliesTo` lists up to twelve lowercase phrases to match against the Job instructions. Without it, selection matches words from the skill name and description. Optional `status` is `active`, `retired` or `untrusted`. Only active skills are selected. Existing reviewed manifests default to active. Optional `origin` identifies the reviewed source and defaults to “role manifest”. The manifest is the approval boundary and must remain outside agent workspaces.

The worker verifies and saves the selected file contents and their hashes in the agent's private Job database. The model can read up to three bodies and their approved references on demand. Skills requiring unavailable tools are hidden from the model. The worker cannot install dependencies, grant tools or change spending authority through skill text. A running Job retains its pinned contents after restart even when the active revision changes. Later Jobs use the new revision. A changed role identity or catalog input pauses an interrupted Job. Older Jobs with only a role fingerprint must still match that fingerprint.

Job details show the origin, body SHA-256 revision and whether each pinned skill was viewed. `readJobSkillPins(db, jobId)` in `src/skills/role-skills.ts` is the read-only interface for this evidence. A viewed skill indicates that the worker returned its body to the model, and does not establish that the model followed it. Role skills are available to the bounded workspace-tool execution path. Text-only and conversation paths do not expose skill tools. The manifest and packaged files are maintained by the Owner or a separately authorized promotion process.

### Learn a supplier-report workflow

Set `catalogReportSchedule` to opt a role into verified learning for that recurring schedule. To use role skills without this pilot, leave `catalogReportSchedule` out.

1. Put `catalog-before.json` and `catalog-after.json` in the agent's workspace. Each file is a JSON object mapping a SKU to a price in integer cents. For example, use `{"part-a":1250}` and `{"part-a":1325}`. The agent can read the inputs. It cannot replace them through its tools.
2. Create a schedule with the same ID as `catalogReportSchedule`. Ask the agent to compare the two catalogs and save its procedure. The worker verifies the exact changes in `supplier-price-changes.json` before accepting the job.
3. Replace catalog inputs between completed occurrences. After two correct reports on distinct input pairs and a proposed procedure, Archipelago saves an inactive version. Repeating the same inputs does not count twice. An incorrect report goes to job review.
4. Open the agent's **Skills** panel. Review `verified-report:<business>:<role>:<schedule>` and select **Use this version** to activate it. Use the same panel to switch to an earlier version or disable the workflow. This pilot checks the arithmetic and the output structure. Review the business meaning and the procedure before enabling reuse.

## Start the OpenRouter supervisor with launchd

Install after verifying the foreground supervisor. Use a dedicated macOS user. Copy [the launch agent template](scripts/launchd/org.archipelago.supervisor.plist) to that user's `~/Library/LaunchAgents/`. Set absolute paths to the Node 22 executable, built CLI, fleet, secrets, and private log directory. Add `ARCHIPELAGO_ALLOW_PAID` with string value `1` for an approved paid rollout. Check the file with `plutil -lint`.

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.archipelago.supervisor.plist"
launchctl print "gui/$(id -u)/org.archipelago.supervisor"
```

Stop the service with `launchctl bootout "gui/$(id -u)/org.archipelago.supervisor"`. A user LaunchAgent starts in that user's login session. It does not unlock FileVault or make the Mac wake up. Verify reboot behavior with the target login and disk unlock settings before relying on unattended recovery.

## Import, back up, and roll back state

1. Stop the previous runtime and record its revision. Keep its state and configuration unchanged. Find the previous `state.db` using the old runtime's configured path.
2. Import the database to a new agent with `node dist/index.js init ID 'Instructions' --from /path/to/state.db`. The SQLite backup API copies a consistent snapshot, including WAL commits. Import keeps history, goals, memory, identity, and inbox rows. Old pending inbox rows and timers remain historical; explicitly enqueue approved work. Copy only reviewed workspace materials to the new `workspace/` directory. Never copy wallet files or old secrets there.
3. Stop the dashboard, supervisor, workers, and any CLI commands that write to the fleet. Keep them stopped until backup finishes so jobs, orders, and finance records agree. Run `./scripts/backup-restore.sh backup-fleet FLEET NEW_BACKUP_DIRECTORY`. Use `ARCHIPELAGO_HOME` or `~/.archipelago` for `FLEET`.
4. Keep the backup private. Its `backup-manifest.json` lists the copied files and their SHA-256 hashes. The backup includes agent settings, workspaces, approved skills, and current fleet and agent databases. Back up provider keys separately through your secret manager.
5. Run `./scripts/backup-restore.sh restore-fleet BACKUP NEW_FLEET_DIRECTORY`. Restore checks the manifest and SQLite integrity. Both fleet commands require a new destination under an existing parent directory. If an interruption leaves an empty destination, retry with a new path. Use `backup` and `restore` for individual database files.
6. Inspect jobs, receipts, and purchase reservations in the restored fleet before cutover. Compare the payment records with Westpac before enabling dispatch or report delivery. Do not operate the original and restored fleets against the same statement. Rehearse with disposable data using `pnpm build` and `node scripts/verify-standalone.mjs --reports`.

## Invoice a customer in AUD

1. Open the agent and go to **Money**. Enter your account name, BSB, and account number in **Westpac deposit details**. Only enter the details that a customer needs to pay you.
2. Agree on the work and price with the customer. Open **Create an invoice** and enter the agreed terms. Select **Copy invoice** and send the text to the customer yourself. Each invoice includes an AUD total and a unique payment reference. Updating bank settings applies only to new invoices.
3. When the transfer arrives, check the amount and reference in Westpac. Open the invoice, enter the amount, deposit date, and the bank transaction ID. If the statement has no transaction ID, use a stable identifier for that statement line. Always use the same identifier for the same deposit. Select **Confirm deposit**. Pending transfers and partial payments do not count.
4. Run the queued report, then select **Prepare report for delivery**. Review the output and send it through the agreed channel. Record the sent message ID or delivery reference. If interrupted after sending, check sent history before sending again.

After a full refund or a mistaken confirmation, use **Reverse a deposit** on the invoice. Enter a reason. The reversal removes the deposit from revenue and blocks report delivery. It does not send a refund or stop work that has already been queued.

Use `archipelago revenue --agent ID` to list the agent’s confirmed receipts. `archipelago revenue` shows the fleet budget in AUD cents. Historical crypto database files are retained on disk and their balances do not count as AUD receipts.

## Accept card payments with Westpac OnlinePay

Open **Finance → OnlinePay**, or follow the OnlinePay link in Chief of Staff
banking setup. This integration uses Westpac's hosted Pay by Link service,
so Archipelago does not collect card numbers or bank login credentials.

1. Obtain an OnlinePay merchant test account. In the [test merchant dashboard](https://test.verifone.cloud/),
   find the User ID, API key, merchant-site Entity ID, payment provider contract
   ID, and 3D Secure contract ID. See [Westpac's API setup guide](https://merchants.westpac.com.au/onlinepay/docs/introduction-to-the-westpac-onlinepay-api).
2. Select **Test environment**, enter the five values, and select **Check and
   save connection**. This checks API access; creating and paying a test
   link checks the contracts.
3. Create a test payment link for an agreed test amount. Open it on Westpac
   and use a designated test card from the
   [OnlinePay test guide](https://merchants.westpac.com.au/onlinepay/docs/test-integrated-checkout).
4. Return to Finance. Archipelago checks saved links while the local dashboard
   runs. Select **Check payment** to check immediately. A verified card payment
   matches the merchant, invoice reference, AUD amount, sale status and captured
   amount. Related transactions with the same reference are checked for recent
   refunds or duplicate payments. If creation is unconfirmed, check the saved
   reference rather than issuing another link.

After an approved merchant test, production checkout can be enabled by starting
the dashboard with `ARCHIPELAGO_ONLINEPAY_LIVE=1`. Select **Live environment**
and enter the separate production credentials. Each live invoice requires
confirmation that the customer agreed to the price. Removing the flag disables
new live links and connection changes; existing live invoices still reconcile.
The actual provider test and production account must be verified with Westpac
before customer use. The local automated tests use provider fixtures.

OnlinePay card payments are separate from bank settlement, spending balances,
and report-order eligibility. They do not count as confirmed bank deposits
or queue report work. Review held transactions in OnlinePay. The local
reconciliation does not independently establish bank payout, or completeness of
refunds with a different merchant reference or outside the provider query
window.

Fleet backups include `onlinepay.db` with invoice and contract identifiers.
The private `onlinepay-credentials.db` is excluded. Back up merchant credentials
separately and reconnect the original merchant and contracts after restoring.

### Work with invoices from the CLI

Save the destination bank details in the dashboard first. For a customer who agreed to a free-form report, save an offer as `report-offer.json` beside `agent.json`:

```json
{
  "optedIn": true,
  "recipient": "buyer@example.com",
  "amountAud": "299.00",
  "prompt": "Summarize the buyer-approved supplier data."
}
```

For a catalog order, use `"kind": "catalog"` and a `"maxDirectCostAud"` lower than the invoice amount. Omit `prompt`. Put `catalog-before.json` and `catalog-after.json` in the agent workspace. Each file must map unique SKUs to integer cents. Review that both files use the same currency, unit, and pack size. A catalog order queues the pinned comparison without a model call.

```sh
node dist/index.js orders ID accept ORDER
node dist/index.js orders ID invoice ORDER
node dist/index.js orders ID confirm-payment ORDER BANK_TRANSACTION_ID 299.00 YYYY-MM-DD
node dist/index.js orders ID show ORDER
node dist/index.js orders ID prepare-delivery ORDER
node dist/index.js orders ID record-delivery ORDER MESSAGE_ID
```

For automatic delivery of catalog reports, configure `ARCHIPELAGO_REPORT_AGENT` and the `ARCHIPELAGO_REPORT_DELIVERY_*` connector settings. Set `ARCHIPELAGO_REPORT_DELIVERY_IDEMPOTENT=1` only for a connector that durably deduplicates the `Idempotency-Key`. The connector receives the approved recipient and pinned artifact and returns a durable receipt. Deposit confirmation remains manual. Rehearse with `pnpm build` and `node scripts/verify-standalone.mjs --catalog-reports`.

## Review an agent purchase

1. Open **Money**, expand **Fleet spending settings**, and enter the AUD amount you have set aside. Keep cash for the next jobs in **Cash reserve**. Starting funds are not revenue and Archipelago does not deposit them. Model-provider bills are separate. Allow for them when you set the reserve and keep provider-side limits in place.
2. Review the requests under **Purchase requests**. Full worker jobs can ask for one purchase per job. Requests show the merchant, cost, reason, and estimated additional revenue. Compare the estimates with what the purchase is likely to earn.
3. Select **Approve and reserve** if the request qualifies. Archipelago deducts reservations and paid purchases from the available amount. Spending cannot draw down the cash reserve or exceed the starting funds plus the configured share of confirmed receipts.
4. Open the merchant’s checkout. Pay with your own card or Apple Pay if the merchant offers it. If the total exceeds the approved amount, stop. If you already paid a different amount, record the actual payment. If you did not buy it, select **Cancel unpaid purchase** to release the reservation.

Purchase approval does not resume a job. If work stopped because it needed a purchase, start a new job after obtaining what it needed.

A future desktop client can poll `GET /api/purchase-notifications` on the loopback dashboard. Deduplicate notifications by request `id` and open the supplied `href` to review. The API returns pending requests only. Native notifications require a desktop client.
