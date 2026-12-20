# Browser workspace maintainability audit

**Verdict: ISSUES.** The browser workspace needs stronger ownership of job identity, execution presentation, shared observations, and composer state. The most urgent issue is a reproduced Jobs list defect. The largest remaining straightforward deletion opportunity is the retired demo frontend. A concurrent edit removed the second agent creation flow in Classic during this review.

## Scope and evidence

- Reviewed current working tree against HEAD `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4` on December 11, 2026. The untracked `src/dashboard/public/workspace-conversation.js` is included. Line references below are to the working tree after a second inspection.
- Scope: authored browser JS, HTML, and CSS in `src/dashboard/public`, `src/dashboard/workspace-shell.ts`, StageShow scene source under `scripts/stageshow`, browser route contracts in `src/dashboard/server.ts`, and associated test contracts. Server contracts are examined where a browser change depends on them.
- This is a structural review, not a visual audit. I inventoried all authored files, examined the route and import graph, and read the large controllers and their relevant consumers in depth. Smaller modules received a responsibility and usage pass. I did not review every line of CSS for visual conformance or audit backend execution, payment admission, or inference implementation.
- This snapshot contains substantial unrelated working-tree changes. Another session edited `home.js` (1,005 to 574 lines), `home.html` (473 to 373), `workspace-chief.js` (1,410 to 1,403), `workspace-conversation.js` (456 to 480), and `workspace-worker-chat.js` (241 to 238 in two edits) during review. Later edits also extended evidence handling in `workspace-agents.js` (829 to 853), `workspace-ui.js` (350 to 396), and `workspace-run-activity.js` (231 to 242). I reread the affected findings and recounted the inventory. The initial fixture test pass preceded these edits. A second pass ran the expanded recovery suite during the concurrent work. These are moving working-tree observations, not a reproducible commit snapshot.
- I excluded generated StageShow bundles, their copied scene stylesheet, vendor design-system files, binary assets, fonts, and artwork from authored line counts and quality findings. The StageShow `REHEARSAL.md` files document the bundle provenance. All four public design-system CSS files were byte-identical to the reference kit. They remain a dependency.

## 1. High: Jobs uses navigation URLs as record identity

**Observed and reproduced. Inherited from HEAD.**

`src/dashboard/public/workspace-pages.js:62-72` links a job to its conversation whenever one exists. Two different messages in a selected conversation legitimately have different jobs and the same conversation URL. The server makes this distinction explicit in `src/dashboard/conversation-records.ts:105-107` and `src/dashboard/workspace-reads.ts:168-176`.

`updateRows()` in `workspace-pages.js:74-96` indexes existing DOM rows by the link's `href`. A `Map` discards all but the last matching row. During refresh, the code reuses one row and inserts another, but has lost the reference to the first unmatched row. The unmatched row remains in the DOM. `jobs()` calls this reconciliation for each status bucket on every refresh (`workspace-pages.js:269-286`).

I reproduced the consequence in Chromium with the actual `jobRow` and `updateRows` functions from the current source. The test served the modules via Playwright route fulfillment, suppressed the standalone module's final `load()` call, and provided two completed jobs with different job IDs and the same conversation ID. Four identical refreshes rendered these row titles:

| Refresh | Rows |
| --- | --- |
| Initial | First, Second |
| 1 | First, Second, First |
| 2 | First, Second, First, Second |
| 3 | First, Second, First, Second, First |

No requests reached a live service. The identical code exists at HEAD, lines 62-96. The defect matters more now because selected conversations and delegated work are ordinary entry points.

There are two related ownership problems. On Agent details, `agent.js:232-281` renders job records, `agent.js:455-458` emits `workspace:agent`, and `workspace-agent.js:87-99,142-152` fetches other records and patches badges by array position. That adapter relies on the ordering of a different renderer. In `workspace-agents.js:53-95`, an HTML-signature cache and recursive DOM reconciler preserve attributes and descendants but cannot reconcile event listeners or their captured state. Callers have to compensate: the source button in `workspace-agents.js:352-355` resolves its current record again on click. The latter two problems are observed coupling, not separately reproduced user failures.

**Remedy.** Make the record identity the key of each job row, using the existing pair of agent ID and job ID. Keep the destination URL as an independent property. `workspace-agents.js:226-239` already supplies a job key built from both identities. Use a small keyed list update, where each view takes records and updates the node associated with the record. Eliminate the `workspace-agent.js` positional post-patch by having the job renderer consume its enriched snapshot directly. For the Agents inspector, favor the existing component update approach in `workspace-files.js:99-134` over the arbitrary recursive DOM reconciliation where controls carry handlers. A single generic DOM-diff engine would preserve the underlying problem.

**Behavioral contract.** Several jobs in the same conversation remain separate rows. Clicking those rows still opens their conversation. Reordering, changing status buckets, and removing records preserve surviving identities, focus, and open details. Agent details still provide recorded output, error recovery, provider attempts, and review actions.

**Verification.** Add one fixture with two completed messages in the same conversation and another job that moves between status buckets. Assert the count, labels, destinations, and focused record before and after several polls. Exercise the same fixture through `/jobs`, `/agents/<id>?tab=jobs`, and `/agents?bot=<id>`. Existing `scripts/verify-agents-workspace.mjs:190-230` checks activity marks, stable node identity, and transfer of a job draft into review, but this particular repeated-destination case is missing.

## 2. High: four execution views reinterpret the same evidence independently

**Observed. Existing duplication with new divergence in the working tree. Runtime consequences below are inferred from the branches.**

The current working tree has a new authoritative server reader, `src/dashboard/job-execution-evidence.ts:127-193,195-243`. It supplies freshness, activity, ownership resolution, commitment of output, and category availability. Both job details and conversation turns use it (`src/dashboard/workspace-reads.ts:168-176`, `src/dashboard/chief-service.ts:148-177`). The conversation adapter projects `events` to `activity` and activity text to `currentActivity`.

The frontend instead re-derives the execution presentation in multiple places. Each caller builds a different shape for the same `createRunActivity()` widget:

| Caller | Evidence |
| --- | --- |
| Chief transcript | `workspace-chief.js:606-645`. Computes stale, active, final, provisional, recovering, streaming, labels, waiting, and attempts. Checks stale provisional evidence before entering the streaming state. |
| Worker transcript | `workspace-worker-chat.js:160-181`. Computes unconfirmed only for running, then selects output, label, waiting, and notices. |
| Jobs detail | `workspace-pages.js:313-332,379-415`. Computes streaming, scheduled and unconfirmed, then independently selects final and provisional text. |
| Agents job stage | `workspace-agents.js:26-33,679-691`. Translates states to tree badge vocabulary, back to the run-activity vocabulary, and computes output and feedback again. |

For example, the Agents stage passes `waiting` and `planned` directly as activity states, though `workspace-run-activity.js:3-6,160-193` defines its main icon and running behavior using `queued`, `running`, `streaming`, and terminal states. The Subagent card now also treats `waiting` as an active parent (`workspace-run-activity.js:58-59`). Chief only considers an output final if the message succeeded (`workspace-chief.js:612,637`), whereas Worker chooses `message.output ?? message.partialOutput` (`workspace-worker-chat.js:170`). Those differences need explicit presentation rules. They should not be implicit in the location of a DOM renderer.

The shared `retainJobEvidence()` retains prior source, attempt, file, Subagent, provisional and recorded event evidence while matching categories are unavailable (`workspace-ui.js:95-167`). Concurrent edits expanded this shared retention and added stale-evidence labels to Worker and the activity cards. The remaining difference is in the callers' interpretation: Chief tests `provisionalStale` when choosing streaming; the Jobs detail helper does not (`workspace-chief.js:614-616`, `workspace-pages.js:314-316`). The server currently reports "Current activity unavailable" when draft evidence is unavailable (`job-execution-evidence.ts:162-169`), and Jobs detail requires "Writing response" before choosing streaming. That limits the proposed divergence; the branch difference is source evidence of duplicated interpretation, not proof of a reachable display defect.

**Remedy.** Keep the server reader as the authority. Have the browser normalize the conversation adapter and detailed job shape once at receipt, then derive one execution presentation with two separate dimensions: recorded job phase and displayed result evidence. A presentation can carry the underlying state, whether execution is confirmed, whether work is waiting, whether the result is committed or provisional, and the status of each evidence category. Distinguish "no recorded result" from an unavailable result. Have `createRunActivity()` and the answer/export controls consume that presentation. Keep the text and density specific to each view. A proposal, delegation recovery, paused Worker queue, and scheduled job should be explicit view context where appropriate.

This deletes the repeated state remapping and repeated result-selection logic. A single pure browser function in the style of `workspace-activity.js:1-29` is sufficient. A new framework or generic state library would add overhead. Since the server owns the underlying facts, derive any browser type contract from its response and validate once at the fetch boundary, rather than introducing a separate job ontology.

**Behavioral contract.** Never imply a committed answer from provisional text or owner resolution. Never display unconfirmed execution as live activity. A successful empty result, failed run, queued schedule, pending delegation with no job, interrupted result, and stale evidence category are all distinguishable. Preserve recorded model and runner, the public timeline, exact original result Markdown, per-run disclosure state, and source/read/reference distinctions. Export only committed results on job details. Preserve Chief's proposal and delegation controls.

**Verification.** Parameterize existing `src/__tests__/run-detail.test.ts:83-124,153-173` by view where applicable, and use fictional records to exercise each combination across Chief, Worker, Jobs detail, and the Agents run stage. Assert semantic state, spinner eligibility, provisional labeling, evidence notices, and export permissions rather than matching all copy. Use `conversation-recovery-ui.test.ts:15-136` for stable links and failed source reads. Include category-scoped unavailability: an unavailable attempt or Subagent record must not erase a confirmed answer or reset the disclosure.

## 3. High: multiple controllers fetch and own the same Chief overview

**Observed. Inherited from HEAD, and retained after the current controller extraction. No throughput or latency claim.**

The route `/agents?bot=chief-of-staff` hosts the same Chief transcript as `/chief`. `server.ts:776-787` appends the Chief template to the Agents page, and `workspace-agents.js:607-625` clones that template and imports the Chief module. Three independent owners can fetch `/api/chief/overview` on this page:

1. Shell startup calls `initializeSidebar()` (`workspace-shell.js:25-33`). Sidebar `refreshChief()` fetches the overview and schedules its next read after 1.5 seconds during recorded activity or 10 seconds otherwise (`workspace-sidebar.js:267-284,502-505`).
2. Agents requests the overview alongside the fleet (`workspace-agents.js:784-792`), polls every 2.5 seconds (`851-852`), accepts updates from the Chief transcript, and performs a second timestamp and stale-evidence merge (`829-848`).
3. The embedded Chief independently calls the same endpoint, publishes `chief-overview` events, retains search evidence on failure, and schedules reads every 1, 5, or 10 seconds (`workspace-chief.js:874-922`).

The sidebar skips its Chief rendering in Agents (`workspace-sidebar.js:225-226`) but still uses the record for its action/search and accepts Chief events (`496-502`). Its standalone Chief optimization is based on the current pathname and a cached overview (`270`), so it does not apply to the embedded Chief route.

These are not three independent business reads. `src/dashboard/server.ts:181` routes all requests to the same `chiefOverview()` function, which builds fleet work, decisions, profile, conversation and model catalogs, and Chief evidence (`src/dashboard/chief-service.ts:283-322`). The clients own different copies with different failure semantics. `workspace-agents.js:829-842` preserves conversation lists and rejects an older successful checked timestamp. Sidebar accepts any event and any in-flight fetch response. A failed read in one component can therefore coexist with a fresher success in another. I inspected this race in source; I have not induced the conflicting timing in a runtime test.

The same problem appears in a smaller form for Inbox, Home and sidebar attention: `workspace-pages.js:26-51,123-155,512-537` and `workspace-sidebar.js:295-321` request overlapping data and build near-identical decision links independently. The server already owns scoped commercial decision assembly (`chief-service.ts:255-280,307-314`). Do not replace the partial or paginated Inbox with the truncated Chief overview.

**Remedy.** Create one document-scoped owner of the Chief overview. It has a last confirmed record, a current observation status, and one in-flight request. All three view controllers subscribe to that snapshot. Let the most demanding visible consumer determine refresh cadence, and let explicit refreshes request the same in-flight read or a follow-up. Keep context-specific job/file reads out of this owner. The owner applies category-specific retention and freshness once. Consumers receive the same confirmed snapshot and availability information. Delete `acceptOverview()`, the separate sidebar overview timer, and the cross-view `chief-overview` data-copy protocol. A document-scoped module using native ES modules is enough.

For the attention lists, centralize shared decision normalization at the canonical server boundary only when the distinct full/paginated and scoped reads can be preserved. The UI should get one decision identity, target, and availability category for each item rather than duplicate filtering for missing keys, reviews, charges, purchases, proposals, and leads.

**Behavioral contract.** Fresh and empty fleets remain distinguishable from failed reads. Agents tree, inspector, standalone Chief, and shortcuts see consistent last-confirmed status. A send or recovery triggers a refresh without losing a draft, selection, focus or scroll. Hidden documents stop polling. Restored pages resume and read current state. Job-specific evidence stays scoped to the selected agent and work. Do not reduce backend admission or approval checks to client cache decisions.

**Verification.** On the disposable fixture, count overview requests by route in Playwright. Keep a fixture job active and verify that standalone and embedded Chief use one shared in-flight read. Delay an older response and fail one subsequent refresh. Assert all consumers retain the same last-confirmed records and show appropriate stale status. Change visibility, return from a cached page, and switch agent context. `scripts/verify-agents-workspace.mjs:53-93,190-230` and `scripts/verify-dashboard-audit.mjs:544-558,628-684` cover stable views, drafts, disclosures, and active state. Extend those behavioral assertions, not the exact interval values.

## 4. Medium-high: shared submission recovery still exposes two independent composer policies

**Observed. The current working tree improved the durable state owner, but the UI boundary remains unfinished.**

The extraction of `workspace-conversation.js` is a useful correction. Both Chief and Worker now use `createConversation()` for request identity, route selection, session-local migration, durable pending messages, accepted receipts, and transcript paging. The test suite confirms several important recovery contracts.

The concurrent edit improved this boundary further. The controller now computes `composerError` and `recoveryNotice` (`workspace-conversation.js:135-139,151-167`) and both adapters consume them. The earlier duplicated recovery messages and recovery-link selection are resolved. The controller now preserves the draft mode with volatile text, too (`210-217`).

The API still requires its callers to assemble send permission, retry permission, draft locking, and work mode independently. Compare `workspace-chief.js:811-855` and `workspace-worker-chat.js:90-122`. Both read `pending`, `pendingHere`, `busy`, `awaiting`, conversation records, model capability, selection and editor contents. Both independently disable and enable controls. They also interpret controller string notifications and repeat the same list of events that restore drafts (`workspace-chief.js:926-944`, `workspace-worker-chat.js:207-216`).

`workspace-conversation.js:118-168` exposes 15 getters backed by independently mutable fields and separate storage read/write errors. It offers state pieces that consumers must combine. Lifecycle and selection invalidation increment different generations (`170-236`), history reads and receipt recovery have separate in-flight tasks (`255-303,364-390`), and send/retry transitions are resolved in `attempt()` (`395-447`). The independent tasks are necessary to reconcile acceptance while loading history. The remaining missing model is composer eligibility.

There is also a concrete policy difference: Chief `renderComposer()` blocks sending or retrying when paused (`workspace-chief.js:814-817,838`), whereas Worker `syncComposer()` allows recording a message if `canSend` is true and says dispatch will wait when paused (`workspace-worker-chat.js:103-111`). The server controls actual admission. Name the difference as an explicit input to the shared eligibility projection and preserve both policies.

The extraction reduced Chief from 1,507 to 1,403 lines and Worker from 296 to 238. Including the new 480-line controller, their combined physical line count increased from 1,803 to 2,121. That is a 318-line increase, not evidence of a bad extraction by itself. Much of the new code implements previously missing recovery behavior. The two remaining composer eligibility matrices are the avoidable duplication.

**Remedy.** Complete the existing projection with separate editor availability, `retry` and `send` decisions, and permitted work modes. Pass agent readiness and the supported model capabilities as explicit inputs. Keep the request immutable and retain existing durable storage, exact receipt matching, `composerError`, and `recoveryNotice`. Keep the independent asynchronous read tasks. Model selection belongs to the existing picker, and pause semantics need an explicit input with tests. Both page modules should bind controls to the same eligibility projection instead of maintaining two condition matrices. A shared route serializer should also pair with `conversationSelection()` (`workspace-conversation.js:13-16`); today route selection is separately serialized by Chief and Worker (`workspace-chief.js:48-58,153-167`, `workspace-worker-chat.js:72-84`).

**Behavioral contract.** Pending requests preserve the exact ID, text including whitespace, route and work mode, and explicit model. An unavailable receipt never causes an automatic resend. An explicit retry uses the original request. A new request cannot bypass an unresolved request or failed durable storage. Successful admission clears only the matching draft. Restoring or switching a chat does not overwrite newer unrelated drafts or lose the selected mode. A stale or archived conversation does not enable a false new send. Preserve approved model authority, manual job review transfer, separate Chief and Worker admission policy, Enter and Shift+Enter behavior, input-method composition, and focus.

**Verification.** Run `conversation-recovery-ui.test.ts:206-415,416-end` against both adapters. The expanded seven-test suite covers accepted response loss, disconnect, same-ID retry, both legacy storage layouts, multiple pending messages, quota failure, draft retention, cached-page storage refresh, explicit rejection plus absent receipt, accepted conversation mode retention, late or mismatched receipt, and obsolete history responses. `scripts/verify-worker-conversations.mjs:65-101` covers agent isolation and recovery; `scripts/verify-agents-workspace.mjs:117-150` covers the model picker during refresh and resize. Add a table-driven test for the shared projection with both pause policies. Compare the resulting controls and the actual posted payload in the fixture.

## 5. Medium: an unreachable demo frontend remains on the served asset allowlist

**Observed. Inherited from HEAD. The concurrent edit resolved the separate Classic setup finding.**

There are three distinct generations of UI:

- The current workspace has shared shell and guided setup routes (`server.ts:112-137,776-787`).
- Classic is supported at `/classic` and uses `home.html` and `home.js` (`server.ts:33,805-807`). Settings explicitly links to Classic (`workspace-pages.js:674-679`). Its office and portfolio presentation must remain available.
- A separate older demo `index.html` imports `dashboard.js`, which imports `chat.js`, `finance.js`, and `demo-workspaces.js` (`index.html:11`, `dashboard.js:1-3,154-157`). The server has no route serving `index.html`. The asset map still lists its JavaScript and `/api/demo/portfolio` (`server.ts:45-52,792-809`). The browser audit explicitly requires `/index.html` to return 404 (`scripts/verify-dashboard-audit.mjs:65`).

Static repository search found the retired demo entry point and its four modules referenced only by one another and the served asset allowlist; no normal route references their HTML. Their combined authored length is exactly **852 lines** (`index.html` 107, `dashboard.js` 177, `chat.js` 313, `finance.js` 218, `demo-workspaces.js` 37).

**Remedy.** Remove them and their allowlist entries if there is no external consumer of those raw assets. The `/api/demo/portfolio` endpoint could have independent callers; verify before retiring that API. Preserve the working practice experience, StageShow illustrations, Classic, and real finance UI. Deleting whole unused modules is more valuable than extracting the small duplicate form helpers.

**Resolved during review.** At the initial checkout, the two 81-line Classic and guided `renderBusinessReview()` implementations matched on 79 lines after selector normalization. Classic had diverged in its provider cost and worker cap labels (`home.js` at HEAD:711,743; current `workspace-setup.js:90,122`), and held a separate unconfirmed-create recovery implementation. The concurrent edit removed the Classic modal and controller. Reinspection shows its creation controls target `/agents/new` (`home.html:26,32,230,318,355`), and `server.ts:767-770` redirects old proposal queries on `/` and `/classic` to the guided proposal review. A source search found no remaining `openSetup`, `renderBusinessReview`, `chiefOfStaffMission`, or `workerProposal` in Classic JS or HTML. Classic JS and HTML lost 531 physical lines combined. Do not repeat the original recommendation. The runtime behavior of the new links still needs the fixture verification below.

**Behavioral contract.** Keep Classic office actions, real fleet and finance records, and the existing settings entry. Existing proposal URLs reach the exact review. Guided setup retains its recovery, nonsecret draft, finance-save, and legacy fixture contracts. The sample walkthrough remains free, explicit and separate from normal workspace records. No direct transition from example card capture to bank settlement or report dispatch.

**Verification.** Exercise the wizard from Classic's setup actions and old proposal links using a disposable fleet. Run `src/__tests__/business-playbook-dashboard.test.ts:133-149` and `scripts/verify-dashboard-audit.mjs:158-257,456-487`. Check first Chief setup, ordinary Worker, legacy fixture, and business proposal cases, including unresolved save, editing reviewed values, and persisted bank/budget values. Use the server route inventory test at `dashboard-server.test.ts:54-89` and the explicit practice flow assertions at `verify-dashboard-audit.mjs:98-153`. Add a route/import check proving removal of the unused entry point does not remove an active module.

## Additional decomposition observations

The largest authored JS files are `workspace-chief.js` (1,403), `workspace-agents.js` (853), `workspace-setup.js` (840), `workspace-pages.js` (765), `workspace-sales.js` (695), and `work.js` (598). No new authored file crossed 1,000 lines in the working-tree diff. The concurrent edit took `home.js` below 1,000 lines. `dashboard.css` (1,586) is the other file above 1,000 lines; `workspace.css` is close at 985. The under-1,000-line threshold alone is not sufficient reason to add a module.

- `workspace-pages.js:743-765` is a route dispatcher and also owns Home, Jobs list, Job detail, Inbox, Settings, and Help. These features have independent state and refresh behavior. Separating route-local controllers makes sense after findings 1-3, with the existing server routes and shared helpers as entry points. Merely splitting giant modules before removing their duplicate state would give the reader more paths to trace.
- `workspace-shell.ts:90-119` has two HTML assembly paths. The complete-document adapter uses regular expressions to replace the old `<head>`, `<body>`, and recognizable topbar markup, including extraction of `agent-pause`. Current pages load `dashboard.css` even when built from new workspace fragments; `.ws-existing` rules begin at `workspace.css:226` to adapt old layouts. This is inherited compatibility debt. Once the Agent details renderer has a single owner, convert the remaining `agent.html`, `run.html`, `work.html`, and `sandbox-checkout.html` entry points to the same shell fragment contract. Keep the independent Classic page and its styles. Verify document landmarks, sidebar focus, legacy anchor routes, and guided routes. I did not audit selector coverage needed to estimate stylesheet deletion.
- The setup wizard combines route mode, connection mode, proposal mode, draft storage, finance commits, forecast, and review edits (`workspace-setup.js:24-59,192-196,238-301,488-615`). Now the duplicate Classic flow is removed, isolate the three actual setup modes with explicit step lists and step-owned validation/save behavior. Treat finance commits as separate durable effects; draft discard cannot undo them. This is a follow-up, not a recommendation to build another wizard framework.
- StageShow source is small and cohesive. Job and OnlinePay wrappers each own replay and resize handling (`scripts/stageshow/job-walkthrough/mount.tsx:7-32`, `scripts/stageshow/onlinepay-walkthrough/mount.tsx:5-22`). Forecast visual receives an estimate rather than reimplementing the model (`scripts/stageshow/chief-forecast/mount.tsx:8-15,66-69`). Keep the visual scenes separate from business logic. No high-value structural finding in these three scenes. Their build/rehearsal process uses an external StageShow checkout; I did not rebuild.
- Commerce and finance use distinct real workflows: sales lead qualification, order and report lifecycle, budget/receipt records, and merchant checkout. The existing `supplierComparison()` and connector panels already share domain-specific presentation (`workspace-ui.js:353-396`, `workspace-connectors.js:25-110,140-222`). Repeated field/form factories in `work.js`, `workspace-sales.js`, `workspace-onlinepay.js`, `workspace-growth.js`, and `manual-payments.js` are less urgent. Avoid consolidating their writes or approval sequencing into a generic mutation helper. Confirmed bank settlement, invoice capture, and approved outbound contact are separate facts.

## Suggested remediation order

1. Fix identity in Jobs list and add the repeated-destination regression test. Remove positional patching in agent detail when the renderer can consume the same snapshot.
2. Establish one browser execution presentation contract across the four execution views. Preserve shared server evidence and strengthen cross-view fixture tests.
3. Establish one Chief overview observation owner, then remove competing timers and stale-merge paths. Keep explicit scoped evidence reads.
4. Complete the conversation-controller extraction at the composer-policy boundary. Reuse the existing recovery tests. Avoid changing backend admission behavior in this pass.
5. Verify the already completed Classic setup consolidation and eliminate retired demo modules after checking their entry points. Move remaining old template wrappers to the common shell only after their owners are clear.

Separate the changes so each retains its current user-visible contracts. The Minimize Reader Load principle drives the recommendation to delete view-owned state copies and DOM post-patches. Model the Domain and Type System Discipline drive the separate identity, recorded execution, evidence availability, and composer decision shapes. These are ownership changes, not a push to adopt a new frontend framework.

## Authored file inventory

Physical lines, including blank lines and comments, counted from disk using Python `Path.read_bytes().splitlines()`. HEAD measurements use `git show HEAD:<path>` and the same count. A file absent at HEAD is marked new. Paths in the tables below are relative to the specified directory.

### Browser JavaScript (`src/dashboard/public/`)

37 files, 12,455 lines at final reinspection. HEAD had 36 files and 12,376 lines. The initial working-tree total was 12,791 lines before the concurrent edits.

| File | Current | HEAD | Responsibility |
| --- | ---: | ---: | --- |
| `agent.js` | 485 | 510 | Agent detail controller and mutations |
| `chat.js` | 313 | 313 | Retired demo chat and voice |
| `chief-forecast.js` | 47 | 47 | Illustrative forecast and Chief mission |
| `dashboard.js` | 177 | 177 | Retired demo orchestration |
| `demo-workspaces.js` | 37 | 37 | Retired demo portfolio and session state |
| `finance.js` | 218 | 218 | Retired demo ledger chart |
| `fix-guide.js` | 271 | 271 | Setup and recovery guidance |
| `home.js` | 574 | 1,005 | Classic fleet and office, links to guided setup |
| `job-export.js` | 224 | 224 | Safe result and source rendering, exports |
| `manual-payments.js` | 233 | 233 | Bank, budgets, receipts and purchases |
| `revenue-goals.js` | 227 | 227 | Goal settings, shared with Classic |
| `run.js` | 311 | 311 | Manual job review and request recovery |
| `sandbox-checkout.js` | 75 | 75 | Explicit checkout example |
| `work.js` | 598 | 598 | Supplier work, order lifecycle, practice |
| `workspace-activity.js` | 38 | 38 | Shared status/dispatch helpers |
| `workspace-agent-cards.js` | 92 | 92 | Agent overview presentation |
| `workspace-agent-id.js` | 6 | 6 | Agent route ID |
| `workspace-agent.js` | 155 | 155 | Agent detail adapter and tabs |
| `workspace-agents.js` | 853 | 804 | Agent tree, work stage, scoped inspector |
| `workspace-chat-pages.js` | 49 | 49 | Chat listing pagination |
| `workspace-chief-models.js` | 247 | 236 | Chief model picker and account refresh |
| `workspace-chief.js` | 1,403 | 1,507 | Chief transcript, composer, team and profile |
| `workspace-connectors.js` | 222 | 222 | Shared connection controls |
| `workspace-conversation.js` | 480 | new | Shared message admission, recovery and paging controller |
| `workspace-files.js` | 356 | 356 | Scoped file explorer and provenance |
| `workspace-finance.js` | 346 | 346 | Finance tabs, receipt trend and calendar |
| `workspace-growth.js` | 212 | 212 | Growth policy and commitments |
| `workspace-onlinepay.js` | 303 | 303 | Merchant connection and invoice reconciliation UI |
| `workspace-pages.js` | 765 | 690 | Route dispatch, Home, Jobs, Inbox, Settings, Help |
| `workspace-run-activity.js` | 242 | 227 | Shared run and Subagent cards |
| `workspace-sales.js` | 695 | 695 | Sales pipeline and connection management |
| `workspace-setup.js` | 840 | 856 | Guided setup, finance steps, proposal review |
| `workspace-shell.js` | 185 | 185 | Responsive navigation and focus |
| `workspace-sidebar.js` | 506 | 506 | Search, attention, shortcuts, pins and recents |
| `workspace-theme.js` | 36 | 36 | Preference and system color scheme |
| `workspace-ui.js` | 396 | 313 | DOM, fetch, routes, job evidence, and supplier comparison |
| `workspace-worker-chat.js` | 238 | 296 | Worker transcript and composer adapter |

### HTML (`src/dashboard/public/`)

13 files, 1,469 lines at reinspection. The HEAD total was 1,575. The initial working-tree total was 1,569 before the concurrent edits.

| File | Current | HEAD |
| --- | ---: | ---: |
| `agent.html` | 163 | 163 |
| `home.html` | 373 | 473 |
| `index.html` | 107 | 107 |
| `run.html` | 84 | 84 |
| `sandbox-checkout.html` | 43 | 43 |
| `work.html` | 99 | 99 |
| `workspace-agents.html` | 4 | 4 |
| `workspace-chief.html` | 218 | 218 |
| `workspace-finance.html` | 123 | 123 |
| `workspace-sales.html` | 14 | 14 |
| `workspace-setup.html` | 217 | 223 |
| `workspace-view.html` | 4 | 4 |
| `workspace-walkthrough.html` | 20 | 20 |

HTML ownership follows the JS routes in `server.ts:112-137`. `workspace-agents.html` is a small root template; the server appends a template for the shared Chief transcript. The old complete documents carry script and stylesheet links directly.

### CSS (`src/dashboard/public/`)

9 authored files and 4,325 lines. All counts equal HEAD.

| File | Lines |
| --- | ---: |
| `dashboard.css` | 1,586 |
| `work.css` | 221 |
| `workspace-agent-cards.css` | 128 |
| `workspace-agents.css` | 253 |
| `workspace-chief.css` | 727 |
| `workspace-finance.css` | 101 |
| `workspace-run-activity.css` | 70 |
| `workspace-theme.css` | 254 |
| `workspace.css` | 985 |

Excluded generated bundles and copied scene asset: `chief-forecast-visual.js`, `chief-forecast-visual.css`, `job-walkthrough.js`, `job-walkthrough.css`, `job-walkthrough-scene.css`, `onlinepay-walkthrough.js`, `onlinepay-walkthrough.css`. Also excluded copied/reference design-system `styles/assets.css`, `base.css`, `components.css`, `tokens.css`. `tokens.css` is generated at the reference kit; the other three are identical supplied kit styles. `job-walkthrough-preview.png`, artworks, fonts, icon SVGs, and licenses are assets rather than authored JS/HTML/CSS.

### Shell and StageShow source

All counts equal HEAD.

| File | Lines |
| --- | ---: |
| `src/dashboard/workspace-shell.ts` | 119 |
| `scripts/stageshow/look.ts` | 30 |
| `scripts/stageshow/chief-forecast/forecast.css` | 54 |
| `scripts/stageshow/chief-forecast/mount.tsx` | 69 |
| `scripts/stageshow/job-walkthrough/Scene.tsx` | 88 |
| `scripts/stageshow/job-walkthrough/index.tsx` | 2 |
| `scripts/stageshow/job-walkthrough/mount.tsx` | 35 |
| `scripts/stageshow/job-walkthrough/walkthrough.css` | 40 |
| `scripts/stageshow/onlinepay-walkthrough/Scene.tsx` | 59 |
| `scripts/stageshow/onlinepay-walkthrough/mount.tsx` | 25 |
| `scripts/stageshow/onlinepay-walkthrough/walkthrough.css` | 31 |

The three `REHEARSAL.md` files and `job-walkthrough/STAGESHOW-LICENSE` are build and provenance references, not code line counts.

## Test contracts and verification

The browser contracts are spread between Vitest tests and executable verification scripts. The following inventory identifies the relevant frontend suites and their purpose. It is not a claim that all of them ran in this review. Files referenced by findings above were examined in depth.

| Contract | Tests under `src/__tests__/` |
| --- | --- |
| Route and operation compatibility | `dashboard-server.test.ts`, `dashboard-fix-guide.test.ts`, `dashboard-landmarks.test.ts`, `setup-launcher.test.ts` |
| Durable conversation and output | `conversation-recovery-ui.test.ts`, `run-detail.test.ts`, `job-export.test.ts`, `conversation-admission.test.ts`, `workspace-activity.test.ts` |
| Scoped context and evidence | `conversation-files.test.ts`, `conversation-sources.test.ts`, `conversation-research.test.ts`, `conversation-mail.test.ts`, `delegated-files.test.ts` |
| Chief and Worker delegation/subagents | `automatic-delegation.test.ts`, `delegation-follow-ups.test.ts`, `delegation-records.test.ts`, `delegated-business-acceptance.test.ts`, `parallel-execution.test.ts`, `subagent-capabilities.test.ts` |
| Provider and connection presentation | `chatgpt-plan.test.ts`, `brave-connectors-dashboard.test.ts`, `gmail-connectors-dashboard.test.ts` |
| Proposal, payment and sales workflows | `business-playbook-dashboard.test.ts`, `commercial-work.test.ts`, `onlinepay.test.ts`, `sales-dashboard.test.ts`, `business-mcp-sales.test.ts`, `manual-finance.test.ts` |

Additional contract drivers: `scripts/verify-dashboard-audit.mjs`, `verify-agents-workspace.mjs`, `verify-worker-conversations.mjs`, `verify-conversation-files.mjs`, `verify-file-explorer.mjs`, `verify-sidebar-context.mjs`, `verify-work-sessions.mjs`, `verify-subagents.mjs`, and `verify-parallel-subagents.mjs`.

Actual checks performed:

- `git rev-parse HEAD`, targeted `git status --short`, `git diff --stat HEAD`, `git show HEAD:<path>`, source and symbol searches, and `graphify query "What are the browser workspace frontend component, conversation composer, setup, finance, routing and test contract ownership boundaries and their connections?"`. Graph output was bounded and used for navigation only. Source lines are the evidence.
- Counted working-tree and HEAD files as described above, checked the copied kit styles against the reference kit by byte equality, and compared the two proposal-render functions line by line.
- `/opt/homebrew/opt/node@22/bin/node --check` passed for every authored browser JS file, initially and after the concurrent edits. The initial syntax pass also included the generated job walkthrough bundle; it was excluded from the authored counts.
- `PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm exec vitest run --no-cache src/__tests__/job-export.test.ts src/__tests__/run-detail.test.ts src/__tests__/conversation-recovery-ui.test.ts`: **3 test files passed, 9 tests passed** on the initial review snapshot. These suites used Chromium with disposable fixtures and intercepted requests. `run-detail.test.ts:25-59,79` stubs provider responses and blocks browser traffic outside the local origin. The recovery suite's fixture rejects outbound network requests (`141-151,173`). No actual provider, customer, merchant or mail connection was made.
- Reran the same three suites after the first concurrent edits. **3 test files passed, 12 tests passed**, including three new recovery cases in `conversation-recovery-ui.test.ts`. More evidence-rendering edits were present at the final reinspection, so the pass is evidence for the files loaded during that invocation rather than an assertion that every final file hash was tested.
- Ran the isolated Chromium row-reconciliation reproduction in finding 1 using `PATH=/opt/homebrew/opt/node@22/bin:$PATH node --input-type=module`. The fixture and import transformation were in memory; no repository test or production file was edited. The output precisely confirmed row accumulation.
- The parent independently ran [probe-jobs-rows.mjs](probe-jobs-rows.mjs) against the current working files. Expected counts were `[2,2,2,2]`; actual counts were `[2,3,4,5]`. The script intercepts all browser traffic and loads only the local modules.
- Did not rerun the full responsive audit, StageShow generation, full Vitest suite, or external provider flows. The broader tests and contracts listed above are the proposed verification for later implementation. No application changes were made.

The current recovery work passes its focused contracts and has made identity and durable submission behavior stronger. The audit verdict remains ISSUES because record identity in the Jobs browser was demonstrated to fail, and the independent frontend execution, observation, and setup owners create ongoing structural risk.
