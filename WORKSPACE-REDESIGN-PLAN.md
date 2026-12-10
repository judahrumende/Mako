# Archipelago workspace redesign plan

## 1. Product direction

Build a professional local workspace around three things the owner needs to know at a glance.

1. **Which agents do I have?** Open Agents to see what each one does and whether it can work.
2. **What are they doing?** Open Jobs or select a Home activity row to see the task, confirmed progress, and result.
3. **What do I need to do?** Open Inbox to deal with a blocker, check a charge, review a proposal, or answer a purchase request.

The first visit has one main action, **Set up Chief of Staff**, and one secondary action, **Try a sample**. The returning owner sees the most important next action and current work. A guided setup explains what each decision does before asking for it. Use the eight-year-old benchmark for reading level and wayfinding. Setup of paid access, financial approval, and other consequential decisions belongs to the owner.

The attached meeting screenshot supplies the visual direction: off-white surfaces, a quiet sidebar, compact sans-serif type, hairline dividers, soft color accents, and a detail rail. Its meeting labels, transcript, people, sample tasks, and window controls are reference content. Archipelago keeps its name and uses its own navigation, local data, and interaction patterns. Use a flat workspace layout in place of the Cloud Office scene, illustrated agent desks, and fleet carousel.

## 2. Current app and conversion map

| Today | Target | Implementation implication |
| --- | --- | --- |
| `/` is the Cloud Office, first audit prompt, activity, finance and goals | Home gives the next action and recent work. Finance gets its own destination. | Break up `home.js` and replace the home document once its routes and data dependencies are ready. |
| `/#agents` opens a drawer. `/agents?agent=ID` opens detail. | `/agents` is a directory. `/agents/ID` is a shareable local detail URL. | Support old hashes and query links, including their section anchors. |
| Home owns the six-step agent dialog and worker proposal entry | Dedicated Chief, general agent, and proposal routes share one setup flow | Preserve field validation, walkthrough examples, proposal gating, and recovery after an uncertain save. |
| Agent page combines workspace, activity, reviews, jobs, learned workflows, money and providers | Agent detail has Overview, Jobs, Files, Settings. Reviews also appear in Inbox, financial records in Finance. | Reuse existing workspace, provider, manual payment, and job actions from a single owner-facing flow. |
| `/run` prepares a demo or real job, then displays a local result and checks history | `/jobs/new` prepares work. A durable job page owns progress, cost and result. | Preserve the original request ID and real/demo distinction. Add an exact job lookup before making the new status page canonical. |
| `/work` runs supplier audits and order flows, with a separate practice checkout | Work is the entry for supplier audits, orders and practice. | Preserve samples, real files, draft and order states, and payment gating. Keep practice visibly isolated. |
| Finance lives across Home, agent Money, and finance/calendar modules | Finance owns earnings, purchases, model costs, goals and calendar. | Preserve ledger calculations, currency, receipt evidence, and historical goal data. Inventory each old widget's source before moving it. |
| Setup Help and the local launcher support failures before a browser can open | Help links to online-in-app guidance when the app runs and preserves the offline setup document | Test both launcher and packaged paths. |

Source anchors for implementation are `src/dashboard/server.ts`, `src/dashboard/public/{home,agent,run,work}.js`, `src/dashboard/{agent-service,agent-operations,business-review}.ts`, `src/state/jobs.ts`, `src/inference/credentials.ts`, `src/local-config.ts`, and `DOCUMENTATION.md`. The older demo dashboard has its own data path. Inventory actual entry points before retiring any of its files.

## 3. Sitemap and navigation

| Sidebar label | Canonical routes | Contents |
| --- | --- | --- |
| Home | `/` | Next step, ongoing jobs, recent results, attention summary |
| Agents | `/agents`, `/agents/new`, `/agents/new/chief-of-staff`, `/agents/ID?tab=overview` | Directory, setup, and agent detail with Overview, Jobs, Files and Settings tabs |
| Jobs | `/jobs`, `/jobs/new?agent=ID`, `/jobs/AGENT_ID/JOB_ID` | All execution, new jobs, individual results and history |
| Inbox | `/inbox`, `/inbox/worker-proposals/JOB_ID` | Decisions and blockers, including Chief proposals |
| Work | `/work` and existing view URLs, `/sandbox-checkout` | Business workflows, supplier audits, orders, practice checkout |
| Finance | `/finance?tab=overview` | Overview, Invoices, Purchases, Model costs, Goals and Calendar tabs |
| Settings | `/settings` | Local workspace information, runtime readiness and diagnostics |
| Help | `/help` | Setup steps, plain-language explanations, offline help instructions |

**Sidebar.** On desktop, use a 224 px permanent rail with Archipelago at the top, Home through Finance in task order, and Settings and Help at the bottom. Row content is a 17 px icon, label, and optional trailing Inbox count. A soft filled row and heavier type mark the active section, with `aria-current` on its link. Use the same destinations throughout. Keep counts quiet, exclude stale/unknown counts, and omit zero.

**Page header.** Full-width within the content column, 56 px high on desktop, with current location and a contextual action where needed. Setup and job details use breadcrumbs such as **Agents / Chief of Staff** or **Jobs / Review supplier prices**. The first breadcrumb is a real back link even when opening a deep link directly. A `Local workspace` label can appear where it clarifies the environment. Display a connection warning only when current data is unavailable.

**Navigation rules.** Use real links for routes and tabs. Persist selected tab, filter and sort in the URL where useful. Keep arbitrary search text in the page, and keep provider keys, task prompts, private paths and review notes out of URLs. Back returns to the originating list and its filters. Refresh and direct navigation work on every route. Read the legacy `/#agents`, `/#revenue-goals` and `/?workerProposal=JOB_ID` entry points and replace their URL with the matching destination. Translate supported anchors on `/agents?agent=ID` to tabs or sections. Keep `/run` as a compatibility entry and accept its existing query parameters. Invalid links show a destination-specific recovery link and an accessible error heading.

**Responsive rules.** At 1200 px and up, show the sidebar and allow a 300–336 px right rail on Home and job detail. From 960–1199 px keep the full sidebar and put the right-rail content into the main flow. Below 960 px show a labeled **Menu** button and use the same navigation in a dismissible drawer. At 640 px and below use 16 px gutters, single-column content and stacked list rows. Keep the page title and the next action visible without requiring the menu. Place decisions above secondary content on mobile. Wide financial tables may scroll inside their labeled region. Test the 320 px viewport and 200% zoom.

## 4. Visual specification

Treat the following CSS values as the starting design specification. The screenshot's rendered font and measurements are approximate. Review the first build at actual browser scale.

| Element | Specification |
| --- | --- |
| Canvas and sidebar | White main surface `#FFFFFF`, warm pale sidebar `#F5F5F2`, quiet panels `#FAFAF8`, selected row `#EAEDE8` |
| Text | Ink `#232824`, secondary `#49534D`, metadata `#59635D`. Single system sans stack with the native system font first. |
| Dividers and controls | Hairline `#E4E7E2` for grouping, `#7B857E` for boundaries that identify inputs, teal focus outline `#166653` with 2 px offset |
| Primary action | Deep charcoal-green `#253B33` with white text, 44 px minimum height, 8 px radius, 14 px semibold |
| Secondary action | White with strong-enough border and ink text. Text links use dark teal `#166653`; underline links in body copy. |
| Status colors | Success `#24664F` on `#E5F2EA`. Active `#166653` on `#E5F2EE`. Attention `#79501D` on `#FAEFDB`. Error `#9B3444` on `#F9E8EB`. Neutral ink on `#EFF1EE`. Every status has text. |
| Agent initials | Muted sage, mauve, clay and indigo backgrounds. Use dark foreground and stable color by ID. The name appears beside the initials. |
| Type scale | Page title 28/34 px at weight 650–700. Section title 18/24 px at 600. Row title and body 15/22 px. Navigation and controls 14/20 px. Metadata 13/18 px. Form input text 16/24 px. Use rem equivalents. |
| Spacing | 4, 8, 12, 16, 24, 32 and 48 px. Desktop content gutter 32 px, sections 24–32 px apart, typical utility rows 44 px and list rows 52–64 px. |
| Shapes and depth | 8 px controls, 12 px panels, circular initials. Use dividers for lists and small shadows for floating drawers and menus. Keep the central task surface flat. |
| Interaction | Quiet hover fill, visible selected and focus states, accessible disabled-reason text near blocked actions. Fade or translate within 150–200 ms for a drawer and respect reduced motion. |

Use weight, position and spacing to establish hierarchy. Keep help text within roughly 65 characters per line. Use tabular numbers for money and times. Preferred layout on desktop:

```text
┌──────────────┬──────────────────────────────┬────────────────────────┐
│ Archipelago  │ Home                         │                        │
├──────────────┼──────────────────────────────┼────────────────────────┤
│              │ Continue where you left off  │ Needs your attention   │
│ Home         │                              │ Review a proposal      │
│ Agents       │ Jobs in progress             │ Check a charge         │
│ Jobs         │                              │                        │
│ Inbox   2    │ Recent results               │                        │
│ Work         │                              │                        │
│ Finance      │                              │                        │
│ Settings     │                              │                        │
│ Help         │                              │                        │
└──────────────┴──────────────────────────────┴────────────────────────┘
```

## 5. Home

**First visit.** After the fleet has successfully loaded and is empty, show **Set up Chief of Staff** with the line “It can compare plans and suggest agents for you to review.” Below it, show three named steps: **Create your agent**, **Check the connection**, and **Give it its first job**. Mark completion using saved state and job evidence. **Try a sample** opens a labeled sample job with no key or provider call. Keep the existing supplier audit sample inside Work. If an existing fleet lacks the established Chief ID, keep the existing agents visible and offer Chief setup as a secondary action inside Agents. Derive role from the established ID or explicit role data.

**Returning owner.** Keep one priority item above ongoing jobs. In descending priority, show a blocker for active work, the next incomplete Chief setup step if applicable, a specific job currently running, or **Run a job** when an agent can run. If an unconfirmed run exists, its **Check status** action takes precedence over starting another. Keep other actions in their owned sections. On desktop the right rail previews up to three actionable items, with **View inbox**. On mobile show the priority item, then attention, then ongoing jobs and recent results.

**Ongoing jobs.** Show up to five rows, ordered with running first, due jobs next and scheduled items by due time. Each row shows title, agent, state and a short status explanation or due time. Link to Jobs for the full list. **Recent results** shows the latest five known completed jobs and links to their detail. Use real completion timestamps when available. Until they are exposed, avoid claiming a chronological cross-agent timeline or using due time as completion time. When the active fleet is idle, say “No jobs are running” and show the next useful action. When data is missing, show “Couldn’t check jobs” with **Try again**.

**Data failures.** Load the shell immediately. Keep skeletons in content sections until the first response. Show partial data with a named scope, e.g. “Some agents couldn’t be checked.” If refresh fails after a success, retain the previous snapshot with **Last checked at** and an offline or stale label. Disable actions whose safety or eligibility cannot be established. Recheck readiness before an action with cost or consequences.

## 6. Agents directory and detail

### Directory

- Title **Agents** with **Create agent** at the right, or **Set up Chief of Staff** when empty. On larger fleets, search by name or ID and filter by **All**, **Working**, **Paused** or **Needs attention**. Default ordering places an existing Chief first, then other agents by name, with a predictable tie-break by ID. Keep filters and search results count visible. Avoid a broad multi-agent fetch of private detail just to populate the list.
- Desktop rows show initials, name, role label where known, status, and next job or blocker. Mobile rows show name, status, and one secondary line. Keep row links descriptive. Put less-used actions on the named agent page. The Chief row uses the same visual treatment plus its role label.
- Empty fleet offers the guided setup. No search matches offers **Clear filters**. Show unavailable agents as rows labeled **Couldn’t load** and label unknown status explicitly.
- Agent status prioritizes **Working**, then **Needs attention** for a known blocker, then **Paused**, **Scheduled** or **Queued**, then **Idle**. Show separate facts where useful, e.g. “Working · Pause requested for future jobs.” Treat “Key saved” and “Connection checked” as separate provider states. A fixture/simulated readiness result must never imply real provider readiness.

### Agent detail

| Tab | Visible content | Actions |
| --- | --- | --- |
| Overview | Agent name and role, known mission where the read source makes it available, last and next job, provider readiness, open decisions | **Run a job** if eligible. **Fix setup** or **View blocker** when useful. Secondary **View related finances**. |
| Jobs | This agent's job history, schedule summary, review flags, and job links | **Run a job**. Open job or its matching Inbox item. Show existing schedules and dispatch mode. |
| Files | Workspace folder path within the agent, file list, low-cost preview with unsupported-file state | Open folders and text previews via existing workspace endpoint. A missing or unsupported preview provides a text explanation and back link. |
| Settings | Connection, dispatch, learned workflows, and advanced details | **Check key**, **Replace key**, explicit **Test model (may cost money)**, **Pause future jobs** or **Resume jobs**, workflow version controls, CLI help for actions lacking a web contract. |

Scroll selected tab heading into view on deep link. Display externally managed credential status as such and explain rotation at its source. Model test is a separate confirmed action. Pause copy explains that future dispatch stops and an already-running job may still finish or incur a charge. Resume is blocked with a link to outstanding review when required. Creating, archiving, editing instructions on existing agents, changing schedules and stop-current controls each need an owning server contract. Initial delivery includes existing actions and read-only schedule display. Defer new destructive and runtime-control operations unless separately specified.

## 7. Chief of Staff setup and first job

Use a full page with a form up to 640 px wide and a narrow help rail on desktop. At mobile size, show inline help directly below the input and put **Back** and the specific forward action after the form. Show progress as “Step 1 of 3 · Choose its job.” Back retains valid inputs within the active form. **Exit setup** returns to the invoking page. If an agent ID exists and the creation request's result is uncertain, recover by lookup before offering another create.

| Step | Content and default | Validation and next action |
| --- | --- | --- |
| 1. Choose its job | Display name defaults to **Chief of Staff**. Show the prepared mission in plain English: compare plans, explain evidence and costs, suggest a specialist if warranted, and ask for approval before consequential actions. Offer **Edit instructions** for the actual prompt. Keep the established first-agent ID `chief-of-staff`. | Require valid name and instructions. Keep planning budget and optional business idea exploration under advanced options. Label a budget used for idea matching “Planning budget (USD)” and explain its scope. **Continue to connection**. |
| 2. Connect OpenRouter | Explain “A key lets this agent use its AI model.” Show a short checklist to create a standard per-agent key with a non-resetting cap of US$1 or less under the current local policy. Use a masked input with **Show key** and an external link from the existing app. Keep model and advanced instructions below the main field. | Validate input format. Use the existing create flow and post-save metadata check for the first release. Display “Key entered” in review. Offer **Try a sample** as the route without a key. **Review setup**. |
| 3. Review and create | Summarize what the Chief does, the model/provider, whether a key has been entered, and manual dispatch. Place Edit links next to their values. State “Creating the agent saves its setup. You choose when its first job starts.” | Recheck payload and submit once. **Create Chief of Staff**. While saving show “Creating Chief of Staff…”. On success go to its overview and show the saved name. |

**After creation.** The Overview has two remaining checklist items. **Check connection** uses the metadata-only key check and reports its exact outcome. If the cap or key is invalid, the next action is **Replace key** with a short explanation. After a successful check, show “Connection checked” and the metadata verified. The current check validates key metadata and returns a cap. Verify the policy threshold against the agent limit, and explain how the owner can confirm the reset setting where the API does not supply it. A durable “Checked at” needs a persisted nonsecret source of truth for the current credential. Readiness after reload should use server facts and may ask the owner to check again. If provider calls are off, link to the existing local launcher guidance and offer **Check again**. If the runtime is enabled and provider readiness is known or can be checked during explicit run review, show **Review first job**. Seed a bounded task asking for a short plan, its evidence and costs, and a recommendation for what to do next. The review displays the actual prompt, agent and possible cost before **Start job**. No job is created by opening or finishing setup.

**General agent.** Reuse the steps as **Name and job**, **Connect OpenRouter**, **Review and create**. Suggest an editable valid ID from the name and show it under advanced options. Check both client and server constraints, e.g. identifier starts with a letter, lowercase letters/digits/hyphens, 32-character limit. Name is limited to 120 characters and instructions to 8,000. A planning-only budget stays with optional examples. Leave invoice and payment setup in Finance. A first-run sample is always available without agent creation. Saving a real agent with no key would require a separately defined draft contract because the existing create API requires a key.

**Worker proposals.** An eligible Chief result links to **Review suggested agent**. The review page shows the originating job, why the worker was suggested, expected output, ranked plans where present, evidence and estimates, uncertainty, and stop conditions. Preserve legacy proposal handling. For structured business proposals, show which plans are blocked and why, retain eligible plan and reviewed lesson selection, and let the backend revalidate the existing fingerprint and expansion rules on create. **Continue to agent setup** prefills reviewed fields and asks for the specialist's own capped key. Unresolved Chief charges link to charge review. A stale proposal offers **Reload proposal** and preserves typed nonsecret inputs where the proposal still matches. An owner can leave the proposal pending. Persisting dismissal or created/converted state requires an explicit durable record if it cannot be derived reliably from existing assignments. Include in sidebar counts only proposal states that can be verified.

**Saving and secrets.** Keep the key in the active form only and clear it when leaving or after confirmed creation. Store durable draft data only in an explicitly scoped later feature. Use existing private credential storage, write validation, and cleanup. On timeout ask the owner to **Check whether it saved**. If the ID belongs to a different creation or identity cannot be confirmed, offer **Open existing agent** or **Adjust ID** with accurate messaging. Offer a repeat submission only after confirming the previous attempt can safely be retried. Keep field errors attached to their inputs, retain values on correction, and move focus to the error summary or the first invalid field.

## 8. Jobs and status timeline

**Jobs list.** Default to **All**, with links for **In progress**, **Scheduled**, **Finished** and **Needs review**. Use filters for agent and status and straightforward newest-first ordering with stable ties. Show title, agent, status and relevant time. A prompt-derived fallback title uses a short safe excerpt only in owner-scoped context. Use **New job** to choose an agent and workflow. If an agent is already selected, keep it visible and editable while composing. Demo/samples leave through an explicitly labeled path.

**New job.** The owner chooses an agent, chooses an existing workflow or writes a task, reviews the actual task and target, and then starts the job. Preserve established workflows and demo output. Use existing 4,000-character limit for real prompts and show actionable inline validation. Show provider readiness, why an agent is ineligible, and the action that resolves it. Start generates one request ID for that intent. Keep agent ID plus request ID across reload as allowed by the existing pending-run pattern. Reopening a submitted job takes the owner to its exact record. If status is unconfirmed, lookup by the same ID before exposing any retry. A confirmed new run begins from a new review.

**Job detail.** Use the screenshot's center-and-rail rhythm. The header shows job title, agent and state. The main column shows the timeline, task instructions and output, with **Copy result** and **Download** where supported. On wide layouts, the rail shows next action, timing and usage. On narrow screens put the next action after the title, then the timeline and result; usage follows. Show the source task and technical details in expandable sections with stable anchors. Render job output, filenames and logs as untrusted content with plain text or sanitized formatting. Show a long-output affordance with visible truncation and full view or download.

| Runtime evidence | Visible state | What the owner sees or can do |
| --- | --- | --- |
| Future queued due time | Scheduled | “Planned for [local time].” Link to agent settings for dispatch context. |
| Due queued job | Queued | “Waiting to start.” When known, explain the existing fleet worker slot or other recorded blocker. |
| Claimed `running` job | Working | Show verified events only, such as job started or an attempt recorded, with timestamps. Show elapsed time if the start time is known. |
| `succeeded` | Finished | Open, copy or download available output. Link to any actual follow-up or worker proposal. |
| `failed` | Stopped | Short reason and safe next action. Starting again is a separately reviewed job when appropriate. |
| `needs_review` | Needs review | Explain recorded cause when available. Deep link to job review or provider charge reconciliation. |
| Response lost, job unreadable or connection dropped | Check required | “We couldn’t confirm this job.” Keep the known ID and previous confirmed state with its age. Provide **Check status**. |

Use an initial refresh every five seconds while viewing an active job, pause when hidden, and refresh when returning. Back off after errors. Scope requests to the active page and cancel obsolete reads. Stop active polling at a settled state unless there is a separate pending charge to check. When only a current status is available, display that instead of backfilling invented events or percent complete.

## 9. Inbox, Work, Finance, Settings and Help

### Inbox

Group owner decisions with filters for **All**, **Jobs**, **Charges**, **Agent proposals** and **Purchases**. One row represents one decision, with agent, why it needs attention, age when known, and a precise action. Provider charge and dependent job review may be linked without being counted twice as the same blocker. Display a **View job** link and relevant evidence. Charge review shows provider request information and the actual reported cost or missing amount, asking the owner for the confirmed amount in USD and converting to integer units exactly at the appropriate boundary. Job review shows output and effects before marking completed or stopped. Purchase detail shows amount in AUD, available reserve and evidence before approval where supported. Confirm an outcome after re-reading the owning record and update the count only from confirmed state. If full Inbox data is unavailable, keep scoped existing review links visible and show a partial-data message.

### Work

Make **Supplier price audits** the first workflow. Its intro offers **Start with my files** and **Try a sample**. Keep two-file comparison, column mapping, error recovery, draft report preview, real order steps and delivery as views in the same Work interface. Order lists distinguish draft, invoice sent where recorded, awaiting payment, payment confirmed, and report available based on actual order evidence. Label practice screens **Practice** throughout. The report release screen explicitly shows which real approval or payment state is required. Retain every existing action and proof gate when switching to the shared shell.

### Finance

Provide Overview, Invoices, Purchases, Model costs, Goals and Calendar. Each subview has an agent filter when the data supports it and a date range with a documented time boundary. Overview focuses on confirmed AUD receipts and recorded purchases; the existing receipts-minus-purchases figure keeps that definition. Model costs shows provider-reported USD separately, with unknown or unresolved amounts shown as such; no cross-currency addition without a recorded rate and definition. Keep AUD bank goals and locked USD goals explicitly labeled, with projected and confirmed figures distinct. Show finance demo and forecast datasets only in a labeled practice or planning context. Preserve invoice creation, owner deposit confirmation, purchase approval and direct merchant payment, spend controls and protected reserve under the existing owner rules. For a finance action, provide amount, currency, agent/order, consequence and confirmation. Keep sensitive deposit details out of Home or list previews.

### Settings and Help

Settings is for local runtime status, safe diagnostics, connection links, and links to existing launcher, pause and backup guidance. Show supervisor or host status only when an existing or added diagnostic can verify it. Provider keys stay on the agent. Finance settings belong in the appropriate Finance view. Help has entries for **Set up your first agent**, **Give an agent a job**, **Why a job is waiting**, **Check an OpenRouter key**, **When something may cost money**, and **The dashboard won’t open**. Put relevant Help links next to the blocker. Keep the standalone launcher help accessible offline.

## 10. Frontend and data architecture

**Recommendation.** Keep the existing local TypeScript server and native multipage HTML, CSS and ES modules for this conversion. Add a shared server-rendered shell composed from trusted templates, page-specific entry modules, and a small shared UI and request layer. This fits the existing local asset serving and packaging, preserves native links and forms, and avoids starting the conversion with a build-system or routing-framework migration. Existing documents can run alongside the new ones while features move. Keep view rendering, API reads and state mutations independently testable.

```text
src/dashboard/
  server.ts                  HTTP routes, origin rules, static serving
  pages/
    shell.ts                 Shared trusted document frame and nav rendering
    routes.ts                View selection, legacy URL resolution and safe IDs
  public/
    styles/                  tokens.css, shell.css, components.css, page CSS
    ui/                      state, forms, dialogs, status, dates, currency
    data/                    fleet, agent, jobs, inbox and finance requests
    pages/                   Home, Agents, setup, Jobs, Inbox, Work, Finance
  agent-service.ts           Existing per-agent and fleet reads
  agent-operations.ts        Existing owner actions
```

The layout above is a proposed ownership map. Reuse relevant helpers in `fix-guide.js`, export interactions, finance modules and existing service handlers before creating parallel implementations. Page modules own screen interaction. Shared UI owns presentation and accessibility. API modules translate transport errors into targeted recovery options. Server and runtime remain the source of eligibility and execution state. Use a single navigation definition to render desktop/mobile links. Preserve same-origin checks, loopback binding, explicit asset routing, and package-copy behavior. Allow only trusted template markup in the shared shell and escape interpolated names or path-derived values.

| Data need | Source today or minimal addition |
| --- | --- |
| Fleet and Home summary | Reuse `GET /api/agents`. Present known fleet totals and partial/unavailable state accurately. |
| Agent overview, jobs, provider settings, schedule summary | Reuse `GET /api/agents/ID`, workspace read endpoints and existing agent actions. Add the minimum read fields needed for role and readiness only if a trustworthy source exists. Derive canonical Chief from the fixed ID or explicit role data. |
| Exact job status and durable deep link | Add bounded, owner-facing read by agent and job ID using the existing job store. Current detail uses recent jobs and is insufficient for old records or confirmed recovery. Expose timestamps and recorded events only as supported. |
| Fleet job list and ordered recent activity | Add bounded cross-agent summary reads with filters, cursor, stable ordering and partial availability. Return minimum fields, with full prompt/output fetched only on detail. Ship Home summaries using known data until available. |
| Inbox list and count | Reuse recorded job reviews, unresolved usage, qualifying proposals and purchase records. A bounded aggregate may be needed to avoid one request per agent. Persist proposal decisions separately only if necessary for truthful state and approved in scope. |
| New job, uncertain writes | Reuse current run contract, request ID behavior and existing review/reconcile save checks. Preserve current explicit real-provider or fixture gate. Add a readiness distinction for fixture vs real only when the server can report it. |
| Financial ledger and Work | Reuse existing finance, payments, revenue goals and Work APIs. Maintain real vs sample boundaries in both route and data reads. |
| Additional controls | Leave new provider modes, remote sync, user accounts, automatic execution controls and cross-agent runtime access out of this frontend conversion. Any new mutation has a named owner, typed payload, explicit validation and verified retry behavior. |

Keep approval mutations in their existing domains. Refresh only the affected read views after success. Design the read responses around explicit known/partial/unavailable states and explicit job status variants. Keep network retry separate from retrying a job. Use route-specific asset loading and page-level polling, with a shared request lifecycle per page. Avoid putting private task content, credentials, or financial details in browser storage, logs, errors, navigation URLs, or telemetry. A running dashboard remains local. An owner-facing aggregate reads across agents through the dashboard; individual agents retain their isolated workspaces.

## 11. Accessibility, language and recovery

- Use skip links, landmarks, one page heading, ordered heading levels, native inputs and consistent focus rings. On page, step and dialog changes, send focus to the logical heading or first relevant input. Restore it when dismissing a dialog. Where right-rail content moves on mobile, preserve logical reading order.
- Provide a text label for every clickable icon, consistent accessible names and a visible button for primary actions. Build to WCAG 2.2 AA and verify contrast, keyboard access, hit areas and reflow. Keep updates polite and announce meaningful status changes once. Keyboard and screen-reader users can start, back up, correct an error, check progress and open output.
- Use specific action labels, e.g. **Create Chief of Staff**, **Check connection**, **Review first job**, **Start job**, **Open result**. Explain “OpenRouter key” the first time it appears. Use “job,” “cost,” “waiting” and “needs your review” in primary copy. Place raw codes, attempt IDs and provider detail under reusable diagnostics disclosures.
- Use “What happened” and “What you can do” for blockers. Copy examples: “The key is saved. Check the connection before running a job.” “This job is waiting for another job to finish” when the worker slot is confirmed. “OpenRouter hasn’t reported this charge yet. Check the charge before starting more work.”
- Keep empty, loading, partial, unavailable and stale states explicit. Financial fields use a currency code and precise formatting. Time displays use local date and time with the reporting window labeled where aggregation follows UTC. Long agent names, multilingual names, long filenames, and 100+ rows must remain readable with wrapping, truncation plus full access, or pagination.

## 12. Delivery order and release criteria

| Phase | Deliverable | Exit check |
| --- | --- | --- |
| 0. Baseline | Inventory current UI actions, routes, old links, packaged assets and test fixtures. Create screenshots for current launcher, Home, agent, job, Work and payment states. | Map each existing action to its destination, including CLI/offline handoffs and demo paths. Confirm baseline behavior using disposable local data and fixtures. |
| 1. Foundation | Build tokens, shared shell, sidebar, route resolver, reusable components, and keyboard/mobile navigation. Add the Agents directory behind a reversible local rollout path while legacy screens stay reachable. | Direct navigation, refresh/back, old links, focus, 320 px reflow and packaged assets work. Existing APIs and state files are compatible. |
| 2. First-run flow | Build Home first-run checklist, Chief and general setup, existing provider checks, sample entry and agent overview. Move active UI onto the new shell. | A new owner can try the sample, create one fixture-backed Chief, find the next step and recover from bad key, storage errors and unconfirmed save. |
| 3. Follow the work | Add durable job lookup and list, job detail/timeline, Home activity, Inbox and specialist review. Keep existing jobs and review actions throughout. | Start one approved fixture job, observe waiting and working, reload, verify the same job ID and result, reconcile an exception, and open an eligible proposal without duplicate execution. |
| 4. Business surfaces | Move Work, Finance, Settings and Help to the common layout. Complete routes for invoices, purchases, goals and read-only schedules. | Supplier audit sample and real-data fixture, invoice confirmation, purchase approval, report delivery gating, launcher and standalone packaging pass. |
| 5. Default switch | Make redesigned routes canonical, keep legacy aliases, remove unused Cloud Office UI and demo dependencies only after an entry-point scan. Update product/design docs to match the implemented UI. | Full regression pass plus representative novice usability check. Keep an easy code/config rollback through the switch while preserving the local fleet, job records, receipts and credentials. |

**Verification fixtures.** Cover zero agents, ready and missing/external key, paused, running, scheduled, unavailable, and a large fleet. Exercise job success, failure, recovery and unresolved charges, duplicate submission, slow/lost responses, fixture-only readiness, old deep links, stale proposal fingerprints, a denied expansion, invalid or unavailable finance data and practice checkout. Verify finance totals against existing data and use fixture runs for routine testing. No real paid test is required to accept the UI conversion.

**Viewport and input checks.** Verify representative screenshots at 1440, 1024, 768, 390 and 320 px and at 200% zoom. Run the existing relevant Vitest and Playwright coverage, add focused regression cases for new routes and behavior, and launch the packaged app. Walk through first visit, agent and job detail, Inbox and money review with keyboard and a screen reader. Confirm that timeout, tabs, filter restoration, and reduced motion work. Test that credentials and private prompts never appear in clipboard helpers, route parameters, browser storage or diagnostics.

**Novice acceptance.** Give a first-time tester a practice workspace and the four prompts below without coaching. Observe where they hesitate and ask them to explain what happened after each task.

1. Find and try a sample job without entering a key or spending money.
2. Find Chief setup, describe what the Chief does, and identify what they need to ask the owner to do.
3. Find a job, say whether it is waiting, working, finished, or needs their help, and open the result.
4. Find a suggested specialist, explain what approval would do, and return to the originating job.

Target: the tester finds each destination on the first attempt or one backtrack, reads the job state from its label, and can tell when the app asks for paid access or approval. Revise the labels or flow where a tester depends on explanation.

## 13. Planning decisions and evidence limits

- The plan treats the screenshot as the visual reference for the new interface and existing repo files as evidence for current behavior. The frontend stays local and the specification uses professional SaaS interaction patterns.
- The navigation, colors, type scale, and initial breakpoints are recommended design decisions. Their visual balance and actual contrast need checking on the implementation.
- The review was source-based. Running behavior, user comprehension, packaged compatibility and the exact availability of some cross-agent data are release checks. Dedicated job reads and aggregated timelines or Inbox counts are implementation dependencies where existing detail responses are incomplete.
- This deliverable specifies the implementation and release checks.
