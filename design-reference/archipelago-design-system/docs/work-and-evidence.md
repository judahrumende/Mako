# Work and evidence contract

This contract describes what the workspace needs from its host. Adapt existing server responses at the view boundary. The example data and model names illustrate the presentation. Live identities, durations, and permissions come from host records.

## The work model

Use separate records for the bot, its conversation, the task, and each worker run. A conversation may have several runs. A task may have several attempts. Multiple workers can remain active under the same bot after one of them completes.

| Record | Required presentation fields |
|---|---|
| Bot | `id`, `displayName`, optional saved avatar, visible scope, and last confirmed presence |
| Conversation | `id`, `botId` or project scope, title, origin, last update, and current access |
| Task | `id`, title, owner, task state, unread flag, last update, and allowed actions |
| Run | `id`, `conversationId`, optional `parentRunId` or `taskId`, run state, start or elapsed time, last confirmed update, and capability flags |
| Runner | Provider ID, display name, mark, active model, effort if reported, and optional recorded quota window |
| Work event | Unique ID, run ID, ordered sequence or timestamp, public event kind, optional actor, related entity IDs, and user-visible detail |
| Source | ID, owning run or message, kind, title, origin, time, access, evidence flags, and optional safe excerpt or link |
| Artifact | ID, owning run, output name and kind, readiness, recorded create time, and authorized preview or download capability |
| Automation | ID, title, trigger or schedule summary, timezone if used, enabled or paused state, and next run if known |

Use `runId` and `attemptId` separately when the existing backend supplies both. Retry opens a new attempt. The first attempt's duration, sources, and result belong to that attempt's history.

## State and elapsed time

The source of truth is the recorded run and its freshness. Queue, waiting, and owner review are static. A temporarily unavailable live update may leave the last confirmed record visible with its timestamp. It uses the unavailable label and no spinner.

| Input state | Label | Mark | Task group | Duration summary |
|---|---|---|---|---|
| `running` | Working | Amber open ring | In progress | Working for 2m 41s |
| `waiting` | Waiting | Lavender clock | In progress | Show dependency reason if supplied |
| `attention` | Needs you | Orange dot | Needs you | Show the decision first |
| `queued` | Queued | Neutral ring | Planned | Show known queue condition |
| `planned` | Planned | Dashed ring | Planned | Pending execution |
| `done` | Completed | Mint check | Closed | Worked for 6m 12s |
| `failed` | Failed | Red cross | Closed | Failed after 32s |
| `cancelled` | Cancelled | Neutral minus | Closed | Cancelled after 14s when duration is recorded |
| `interrupted` | Interrupted | Neutral minus | Closed | Interrupted after 54s |
| Unknown or stale | Status unavailable | Neutral clock | Use last confirmed grouping if appropriate | Last confirmed 9:04 am when recorded |

Use the server's elapsed time or interval when supplied. A started-at time supports a ticking display if the host confirms execution is active. Freeze a completed duration from the final record. Pause periods and waiting depend on the host's definition of execution time. Parallel worker durations remain independent. A six-minute parent run can include workers whose durations add up to more than six minutes.

```js
import { presentWork } from '/design-system/behavior/presentation.mjs';

const view = presentWork({
	state: run.uiState,
	freshness: run.freshness,
	elapsedMs: run.recordedElapsedMs,
	reason: run.publicReason,
});
// Use view.state, view.label, view.mark, view.spinning and view.durationLabel.
```

The presentation helper formats elapsed values and maps unknown or stale data to an unavailable state. The host adapts its status names to the contract. Use `view.style` for the CSS attribute when an interrupted run shares the cancelled glyph style. Keep the explicit `Interrupted` label in the DOM.

### Apply events without losing place

1. Key each message, event, task, worker, and source by its opaque ID. Keep the same DOM node or component key through updates.
2. Apply a new attempt state independently from earlier attempts. Use the host's revision or sequence field to ignore out-of-order updates when present.
3. Update elapsed text inside the current row. Use one status announcer for significant transitions and skip timer ticks.
4. Keep the composer draft, selected tab, open receipt, and scroll anchor with the conversation or run that owns them.
5. Follow new transcript content only when the user is already near the end. While reading earlier work, show a jump action if new content is below.
6. Restore known context after reload only after host authorization. Keep stale or inaccessible IDs out of active selection.
7. Use a skeleton or explicit loading copy for a region read. An amber ring refers to a particular running job.

## Action events in the conversation

Use one compact line per meaningful event. Put the verb before the object. Link the object with a title or stable human-readable identifier. Show the actual work order in the receipt. Group high-volume operations into their own disclosure.

| Event | Example | Detail when opened |
|---|---|---|
| Started worker | **Started** normalise-csv-rows · Codex · GPT-5.4 | Worker run, model, effort, stage, start, and recorded duration |
| Task changed | **Moved** Compare landed costs **to In progress** | Task state, actor, timestamp, and related run |
| Evidence recorded | **Read** Supplier quote · Q-184.csv | Origin, access, read/use state, and excerpt if captured |
| Linked result | **Linked** ops/compare#1287 **to** Compare landed costs | Artifact or change destination, readiness, and authorized action |
| Needs decision | **Asked you about** freight assumptions | Actual request, effect of responding, and authorized choices |
| Finished | **Completed** SKU comparison · 18 of 18 | Final result, workers, elapsed time, and source list |
| Interrupted or failed | **Interrupted** review-freight-quote | Last confirmed step, partial work, and recovery options if supported |

Only display host-provided public progress labels, public summaries, and allowed tool outcomes. A receipt can contain work logs, results, and public notes. Raw provider transcripts, secrets, and private diagnostics stay governed by the host.

## Evidence and source access

Discovery, read, and use are distinct events. A request can use a search excerpt without verifying access to the full page. If the host records use of an excerpt, label that scope precisely, such as **Search excerpt used**. Set `usedInRun` for the specific record, such as the excerpt, and give the page its own read record when available.

| Evidence record | Show in the short row | Put in details |
|---|---|---|
| Uploaded file used | File title · Used in this run | Attachment ID or safe path, excerpt or row count, and owning run |
| Search result | Title · Domain · Read unverified | Provider, available snippet, and discovery time |
| Verified page read | Title · Verified read | Reader scope, captured date, and allowed excerpt or location |
| Generated output | Title · Draft or ready | Owning run, file type, date, and preview or download when available |
| Stale verified result | Title · Last confirmed | Time of the last authorized observation and current refresh status |
| Blocked | Title · Access required | Access affordance if the host has one. Keep protected content out of the preview. |
| Removed or unavailable | Title · Source unavailable | Last confirmed metadata if permitted and reason if recorded |

```js
import { describeSource } from '/design-system/behavior/presentation.mjs';

const label = describeSource({
	access: 'available',
	kind: 'search-result',
	verifiedRead: false,
	usedInRun: false,
});
// label is "Read unverified".
```

Use one source identity consistently across the transcript chip, inspector, and evidence detail. Group duplicate records only inside the same scope. Preserve both identities when two records from the same URL represent different evidence scopes. Render untrusted titles, paths, and snippets as text. Let the host authorize links, file previews, and access requests. Use `rel="noopener noreferrer"` when an authorized link opens a new tab.

## Models, usage, and conversation drafts

Treat the composer selection as future input. Keep the model and effort from the original run in work history. A stored run without model evidence can show the recorded runner alone. If runner data is missing, use **Runner unavailable**. If model selection is disabled by the host, show the recorded model as static text.

Only show percentage usage for a provider window with a known denominator. A budget, token quota, host load, and account usage are different measures. Give each an accessible name and optional detail. Display **Usage unavailable** if the host has no quota information. Avoid treating a missing reading as 0%.

Drafts belong to the active conversation. Keep them through panel switching, a recoverable send error, and model selection. Honor the existing duplicate-send and recovery behavior. Closing a tab or drawer only removes that view. A stop or approval has a dedicated action on the owning run or decision.

## States for the right pane

| Tab | With data | Specialized empty or unavailable treatment |
|---|---|---|
| Home | Needs you, In progress, Planned, Closed, Automations | Keep real rows visible. Show confirmed empty only after the read completes. |
| Sources | Source rows and provenance | Distinguish loading, no evidence recorded, blocked source, and failed refresh. |
| Connectors | Name, real capability state, and allowed actions | Clarify disconnected or unavailable when the host supplies that distinction. |
| Chats | Authorized chats, origin, and recency | Keep current chat reachable through its owning context. |
| Files | Inputs and generated outputs, with readiness | Pending files remain pending. Failed preview and file access have different actions. |
