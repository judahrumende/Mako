# Live agent workspace, delegation, and subagents

Status: ready-for-agent

## Problem Statement

The owner wants to direct a fleet of independent business agents through the Chief of Staff and inspect their work as it happens.

The current workspace has a persistent Chief of Staff conversation and real worker jobs, but the owner must manually launch ordinary worker assignments. Workers do not have persistent conversations with the Chief of Staff. The Chief of Staff cannot automatically delegate a task, receive its results, and request improvements as part of the originating conversation. The fleet dispatcher currently serializes execution, which prevents independent workers from working simultaneously.

The right sidebar has Home, Sources, Connectors, Chats, and Files tabs, but its evidence is incomplete. Sources primarily represent existing business discovery records. They do not establish which pages a particular agent read or cited. Connectors show some configured services without comprehensive usage evidence. Worker chats are unavailable. Files can represent successful job results even when no corresponding file exists. An existing workspace browser and scoped file tools provide a foundation, but ordinary conversation work does not use them.

The owner also wants one Gmail and Brave Search setup for the fleet, persistent agent memory across sessions, and temporary subagents that choose suitable models and present real activity in the style of OpenCode.

## Solution

Make Archipelago a persistent, tool-enabled workspace where the Chief of Staff automatically delegates authorized work to the appropriate Worker, observes results, and follows up on blockers and improvements. Each Worker operates its own Business independently, with its own conversations, memory, workspace, revenue, and expenses. The Chief of Staff oversees those businesses without exposing other workers' existence or internal work to a Worker.

Allow independent Workers to run simultaneously. The Chief of Staff and each Worker can spawn temporary Subagents to perform parts of their work. Subagents inherit their parent's permissions and spending limits, and their costs and results belong to that parent. Select suitable, cost-efficient models from authorized providers.

Connect the right sidebar to real conversation, source, connector, job, and file records. Provide a Cursor-style workspace file explorer and OpenCode-inspired subagent activity cards within the existing Archipelago design system. The owner can switch between agents and conversations while work continues.

Group related work into conversations during a work session. Start a new conversation for unrelated work or after 150 minutes of inactivity, unless associated work is still active or the owner deliberately continues an existing conversation. Each conversation has a concise, single-line title. Agents retain and retrieve relevant memories from previous sessions.

Configure Gmail and Brave Search once for the fleet during Chief of Staff setup. All authorized agents can use the connections; Gmail thread coordination prevents conflicting replies. Ordinary authorized email sending does not require individual approval. Existing commercial sales, paid report delivery, spending, payment, and other owner decision gates remain in force.

## User Stories

### Delegation and execution

1. As an owner, I want to ask the Chief of Staff for an outcome, so that I can direct work without manually choosing and prompting every worker.
2. As an owner, I want the Chief of Staff to select the appropriate Worker for authorized work, so that the work belongs to the correct Business.
3. As an owner, I want the Chief of Staff to assign and start permitted work automatically, so that I do not have to approve every routine job.
4. As an owner, I want the Chief of Staff to show when it actually delegates work, so that I can follow what is happening.
5. As an owner, I want to open an assignment directly from the Chief of Staff's conversation, so that I can inspect the selected Worker without searching for its job.
6. As an owner, I want the assigned Worker's conversation to show the exact task and instructions it received, so that I can verify what the Chief of Staff delegated.
7. As an owner, I want the Worker to report progress to the Chief of Staff, so that coordination continues while I am elsewhere in the workspace.
8. As an owner, I want the Worker to report results, blockers, and remaining work, so that the Chief of Staff can respond to the actual outcome.
9. As an owner, I want the Chief of Staff to request improvements automatically when a result is insufficient, so that I do not have to coordinate routine revisions.
10. As an owner, I want follow-up work to remain within the existing execution and spending limits, so that automatic delegation does not create open-ended obligations.
11. As an owner, I want work that requires an owner decision to pause at the existing approval gate, so that I retain authority over those actions.
12. As an owner, I want independent Workers to execute jobs simultaneously, so that one Business's work does not unnecessarily delay another.
13. As an owner, I want each Worker to have at most one active top-level job, so that its own work remains consistent.
14. As an owner, I want queued, running, waiting, completed, failed, and blocked work to have distinct recorded states, so that I can understand which work actually started.
15. As an owner, I want work status and delegation history to survive a reload or restart, so that I do not lose track of assignments.
16. As an owner, I want the existing manually reviewed job launcher and scheduled jobs to remain available, so that I can still initiate work through their established workflows.

### Conversations and memory

17. As an owner, I want each Worker to have persistent conversations with the Chief of Staff, so that delegating work creates an inspectable exchange.
18. As an owner, I want to open the same delegation from either participating agent, so that both views lead to the same recorded work.
19. As an owner, I want to send instructions directly to a Worker's conversation, so that I can steer that work myself.
20. As an owner, I want the Chief of Staff to receive those instructions and the resulting outcome, so that direct intervention does not break coordination.
21. As an owner, I want related exchanges in the same work session to share a conversation, so that related work stays together.
22. As an owner, I want unrelated work to start a new conversation even within the same time period, so that distinct projects do not become mixed.
23. As an owner, I want work resumed after 150 minutes of inactivity to start a new conversation, so that separate work sessions have separate histories.
24. As an owner, I want running work to keep its session open, so that a long task does not split its own conversation.
25. As an owner, I want to deliberately reopen and continue an older conversation, so that I can override automatic grouping when appropriate.
26. As an owner, I want each conversation to have a short, automatically generated, single-line title, so that I can recognize it in Chats.
27. As an owner, I want complete conversation history to remain available across sessions, so that I can examine previous decisions and results.
28. As a Worker, I want to recall relevant information from my earlier conversations, so that I can continue work without being told everything again.
29. As a Worker, I want to recall relevant prior results, files, blockers, and decisions, so that my future work incorporates what I learned.
30. As the Chief of Staff, I want to inspect all Worker conversations and their associated work, so that I can supervise the fleet.
31. As an owner, I want Workers to have separate conversation histories and memories, so that different businesses remain independent.
32. As an owner, I want Workers to receive only their own Business's context and Chief of Staff instructions, so that their work does not depend on knowing other Workers exist.
33. As an owner, I want existing Chief of Staff conversations to remain readable and usable, so that the upgrade does not strand my historical work.

### Subagents

34. As the Chief of Staff, I want to spawn a Subagent for a specialized part of my work, so that I can delegate a suitable task without creating another permanent Worker.
35. As a Worker, I want to spawn a Subagent for a specialized part of my Business's work, so that I can divide up a complex task.
36. As an owner, I want Subagents to be temporary helpers, so that spawning one does not create a new Business or permanent fleet member.
37. As an owner, I want Subagents to run in parallel with independent work, so that a complex task can progress faster.
38. As an owner, I want to see live Subagent activity in the parent conversation, so that I know which tasks the agent is actually performing.
39. As an owner, I want each Subagent card to resemble OpenCode's task spawn presentation, so that delegated subtasks are easy to scan.
40. As an owner, I want the actual model name and provider logo beneath each Subagent task, so that I can see which model is performing the work.
41. As an owner, I want the parent to choose a suitable, cost-efficient authorized model for each Subagent task, so that model expenditure is appropriate to the task.
42. As an owner, I want to expand a Subagent's task and inspect its actual prompt, messages, tool activity, and result, so that I can verify the work.
43. As an owner, I want to inspect Subagent failures, blockers, and generated files, so that I can understand incomplete work.
44. As an owner, I want Subagents to inherit their parent's permissions and spending limits, so that spawning a helper does not expand its authority.
45. As the parent agent, I want to receive each Subagent's actual results and relevant output files, so that I can incorporate the work into my answer.
46. As an owner, I want the Subagent's work history to remain inspectable after it finishes, so that temporary execution does not mean temporary evidence.
47. As an owner, I want Subagent costs and results attributed to their parent, so that my Business accounting remains accurate.

### Sidebar and activity

48. As an owner, I want Home to show the selected agent's real Needs you, In progress, Planned, Closed, and Automations groups, so that I can understand its current commitments.
49. As an owner, I want the sidebar to update while agents are working, so that I can see new sources, messages, files, and state changes as they occur.
50. As an owner, I want all five sidebar tabs to follow the selected agent, so that switching agents changes the displayed work context.
51. As an owner, I want to filter the sidebar by conversation or job, so that I can inspect a specific piece of work.
52. As an owner, I want actual assignments and tool activity to be visible during execution, so that the interface conveys the amount of work taking place.
53. As an owner, I want to expand meaningful activity details, so that I can inspect the actual instructions, actions, results, errors, and blockers without overwhelming the main chat.
54. As an owner, I want to distinguish queued work from active execution and unavailable status, so that a polling failure or a pending job cannot be mistaken for live work.
55. As an owner, I want switching inspector tabs to preserve my conversation, draft, focus, and scroll position, so that inspecting evidence does not interrupt messaging.
56. As an owner, I want the design to follow the existing Archipelago design system, so that the new behavior fits the rest of the workspace.
57. As an owner, I want a busy, real-work aesthetic powered by actual execution events, so that I can see genuine activity without fabricated progress.
58. As an owner, I want the inspector to work on narrow screens and with keyboard navigation, so that I can inspect evidence even when the panel is a drawer.
59. As an owner, I want Chats to list the selected agent's conversations with their titles, origin, and recency, so that I can find the desired session.

### Sources

60. As an agent, I want to search the public web through an authorized Brave Search connection, so that I can perform ordinary research as part of assigned work.
61. As an owner, I want the Sources tab to show actual search results as they arrive, so that I can see what information was discovered.
62. As an owner, I want to see which sources an agent actually accessed, so that a search result is not confused with a page read.
63. As an owner, I want cited sources to link to their specific conversation or job, so that I can verify the evidence underlying an answer.
64. As an owner, I want to open recorded source URLs and inspect their title and available excerpt, so that I can check what the agent encountered.
65. As an owner, I want repeated references to a source to be grouped within the relevant scope, so that the source list stays readable.
66. As an owner, I want blocked and failed source accesses to be visible, so that I understand why evidence may be incomplete.
67. As an owner, I want historical discovery records with no conversation association to retain their actual provenance, so that they are not presented as citations for unrelated work.

### Connectors and Gmail

68. As an owner, I want to configure Gmail once when setting up the Chief of Staff, so that each Worker does not need a separate Gmail connection.
69. As an owner, I want to configure Brave Search once when setting up the Chief of Staff, so that authorized agents can share the connection.
70. As an owner of an existing fleet, I want a one-time connection setup and reconnect path, so that I do not need to recreate the Chief of Staff.
71. As an owner, I want to skip an optional connector at setup and enable it later, so that a missing account does not prevent use of the workspace.
72. As an owner, I want Connectors to show whether Gmail and Brave Search are connected, disconnected, or unavailable, so that I know which tools can be used.
73. As an owner, I want to see each connector's permissions, recorded tool usage, and available limits, so that I know what access the agents have.
74. As a Worker, I want authorized access to the shared Gmail account, so that I can search and read relevant email for my Business without a separate connection.
75. As a Worker, I want to draft and send ordinary authorized email, so that routine Business work can proceed without individual send approvals.
76. As the Chief of Staff, I want to use the same authorized Gmail account, so that I can perform and coordinate routine email work.
77. As an owner, I want every authorized agent to be able to read the shared mailbox, so that the same connection is available to the fleet.
78. As an owner, I want an active email thread to have one responsible agent, so that simultaneous agents do not send duplicate or conflicting replies.
79. As an owner, I want separate email threads to be usable concurrently, so that mailbox coordination does not serialize all Business work.
80. As an owner, I want mail history and tool usage attributed to the acting agent, so that I can inspect each agent's activity.
81. As an owner, I want eligible ordinary emails to be sent without approval while commercial sales and paid report delivery retain their approvals, so that routine work is automatic without changing those existing business gates.
82. As an owner, I want an uncertain email send to be reconciled before another attempt, so that an interrupted response does not produce duplicate mail.
83. As an owner, I want Brave Search to use a shared, bounded allowance, so that parallel research remains within the authorized limit.
84. As an owner, I want agents to record actual connector calls and their outcomes, so that the Connectors tab distinguishes capability from use.

### Workspace files

85. As an agent, I want to create real files in my workspace as part of authorized work, so that useful outputs persist independently of chat text.
86. As an owner, I want the Files tab to show the selected agent's actual workspace files, so that I can inspect everything the agent created.
87. As an owner, I want an expandable folder tree with file-type icons, so that Files works like an IDE explorer.
88. As an owner, I want newly created and changed files to appear during work, so that I can follow output as it develops.
89. As an owner, I want to open a permitted file preview, so that I can inspect its contents without leaving the workspace.
90. As an owner, I want to download a real file, so that I can use the deliverable outside Archipelago.
91. As an owner, I want files to have a workspace-relative path and known originating conversation or job, so that I can locate and understand each output.
92. As an owner, I want to filter files by conversation or job, so that I can find the outputs of specific work.
93. As the Chief of Staff, I want to open the output files created by a Worker I delegated to, so that I can review and use the result without making duplicate copies.
94. As a parent agent, I want my Subagents' associated outputs to be available to my work, so that their results can contribute to the deliverable.
95. As an owner, I want each Worker's workspace to remain independent, so that another Worker cannot access that Business's files.
96. As an owner, I want text-only job results to remain distinguishable from actual files, so that Files never claims an artifact exists when it does not.
97. As an owner, I want a missing, pending, or unpreviewable file to have an accurate status, so that I know why I cannot open it.

### Business isolation, authority, and costs

98. As an owner, I want each Worker's Business to have independent revenue, expenses, and performance records, so that activity in one Business cannot inflate or reduce another's reported earnings.
99. As an owner, I want shared Gmail and Brave Search to retain agent-level usage attribution where available, so that sharing a connection does not make Business activity indistinguishable.
100. As an owner, I want concurrent jobs and Subagents to reserve spending within their applicable limits, so that parallelism cannot exceed the authorized budget.
101. As an owner, I want actual model attempts, costs, and provider fallback outcomes to be recorded, so that I can understand how spending arose.
102. As an owner, I want no new Business to be created merely by delegating work or spawning a Subagent, so that permanent agent creation still requires the established approval process.
103. As an owner, I want existing report settlement and commercial sales gates to apply to automatically delegated work, so that the fleet does not spend against an unpaid report or bypass an approved sales process.
104. As an owner, I want paused agents, unavailable connections, and exhausted limits to produce recorded blockers, so that I can resolve the actual reason work cannot proceed.
105. As an owner, I want partial or unavailable records to be clearly labeled, so that missing evidence is not presented as a confirmed empty result.

## Implementation Decisions

### Conversation, delegation, and memory

- Extend the existing persistent conversation and supervised job services. Preserve durable message identities, historical Chief of Staff conversations, manual job entry, existing request recovery, and provider accounting. Worker conversation support must be backed by real messages and jobs.
- Model a Conversation, a Work session, a Delegation, a job, and a Subagent execution as distinct records. Link their stable identities, participants, parent work, timestamps, and outcomes explicitly. Do not associate unrelated records based on temporal proximity alone.
- Give the owner access to all fleet conversations. The Chief of Staff can inspect its own and Worker conversations, including the owner's direct instructions to a Worker. Each Worker can access its own history and its exchanges with the Chief of Staff. Do not expose peer Workers' identities, histories, memory, or internal workspaces to the Worker.
- Automatically group related work into the active session. Start a new Conversation for unrelated work, or when at least 150 minutes have elapsed since meaningful activity and no associated work remains active. Deliberate owner selection of an existing Conversation overrides automatic grouping. Later sessions can reference prior related work without merging their histories.
- Generate a simple single-line title from the actual work. Persist the title and retain stable conversation identity. Titles are descriptive and do not determine authorization or work identity.
- Preserve complete durable conversation and execution history. Agent memory retrieves relevant context across sessions, including prior messages, results, decisions, blockers, and permitted file references. Use the existing memory facilities where they meet this contract. Retrieval remains scoped to the agent's Business, except for the Chief of Staff's supervisory access. Bound context supplied to model requests without deleting historical records.
- Add a real, authorized Chief of Staff delegation action. A successful assignment creates linked worker instructions, a worker job, and an inspectable conversation. Only recorded acceptance of an assignment can produce a delegated status. Rejected proposals, missing permission, and queued work have distinct states.
- Route Worker replies and actual results back to the originating Chief of Staff conversation. Support automatic follow-ups, quality review, and reporting of outstanding tasks. Preserve the exact owner and assignment instructions. Stop or request an owner decision when a required authorization or limit prevents further progress.
- Integrate the owner's direct Worker messages with the same conversation and work records. The Chief of Staff receives the relevant update and outcome. Repeated submissions and interrupted recovery must not create duplicate assignments or messages.

### Parallel execution and Subagents

- Extend the existing dispatcher and supervised execution path to support independent concurrent jobs. The existing fleet-wide serialization must not prevent independent Workers from making progress. Keep one active top-level job per permanent agent; related Subagent executions can run concurrently within that job.
- Keep dispatch, queue, pause, recovery, job claims, spending reservations, and authorization consistent when execution overlaps or is interrupted. A parent waiting for a child must not occupy an exclusive resource needed to run that child. Bound the number and duration of active executions and record when limits require work to wait.
- Allow both the Chief of Staff and Workers to spawn temporary Subagents. Associate each Subagent with the parent agent, parent work, exact task, assigned model, execution state, conversation messages, tool evidence, files, and result. A Subagent is not a permanent agent, a new Business, or an independent financial account.
- Give Subagents only the capabilities authorized for the parent and relevant to the assigned task. Charge their usage to the parent's applicable spending reservations and limits. Keep their context and files within the parent Business. Preserve durable Subagent history after completion.
- Choose a model for each Subagent from the actually available, authorized providers and models using task requirements, available model capabilities, published prices, provider availability, and remaining approved budget. Prefer a cost-efficient model that meets the task's needs. Record the selection and the actual provider and model used, including any permitted fallback. Do not provision new credentials, incur unapproved costs, or claim a model is suitable without a known basis.
- Return completed or failed Subagent outcomes to the parent as recorded execution results. Keep active, waiting, completed, blocked, and failed states grounded in execution evidence. A failed or ambiguous external effect must follow existing recovery rules rather than be silently retried.
- Preserve existing funded worker authorization, business-plan spending ceilings, provider request and monthly caps, reserve-before-dispatch behavior, and uncertain-charge handling. Enforce financial limits across parallel executions, including shared connections and all children of a parent.

### Work evidence and sidebar

- Extend the existing workspace read models to return evidence scoped to the selected agent and, when selected, Conversation or job. The Home tab uses actual job, owner decision, and schedule records. Chats uses persistent conversation records. Sources, Connectors, and Files use the respective evidence records rather than inferred or sample content.
- Reuse existing job transitions, execution freshness, and public activity events. Add recorded delegation, Subagent, tool, source, and workspace file events where needed. Expose actual task prompts, messages, meaningful operation details, results, errors, blockers, and remaining actions. Exclude credentials and private provider reasoning from displayed evidence.
- Keep events linked to the originating work and acting agent. Distinguish an external action's requested state from its observed outcome. Show incomplete history and unavailable refreshes with accurate labels; do not invent progress or attribute work to a conversation simply because it happened nearby in time.
- Preserve the current five-tab inspector and the existing December 10 Archipelago design system. Use its tokens, typography, icons, pane layout, responsive behavior, and semantic status presentation. The desired active-work aesthetic comes from frequent meaningful execution updates and expandable details.
- Add OpenCode-inspired Subagent activity cards to the conversation. Display the task's title, actual status, actual provider logo and model name beneath it, and an expandable detail or view into its real recorded transcript. Use a neutral provider identifier when no authorized logo or known model identity is available.
- Use the same linked source, conversation, job, and file identifiers wherever their corresponding records appear. The owner can navigate between the Chief of Staff, Worker, and Subagent work without interrupting active execution. Keep composer drafts, scroll position, keyboard focus, and inspector selection stable through refreshes.

### Sources and shared connectors

- Use the existing Brave Search and Gmail integration foundations. Add their one-time fleet-level setup during Chief of Staff onboarding and a setup or reconnect path for already configured fleets. Connections can be skipped and enabled later. Preserve existing connector state and supported legacy integrations for existing fleets.
- The Connectors tab provides capability and connection status, granted permissions, usage evidence, and available limits. It is not a general integration marketplace. Report disconnected, expired, unavailable, unverified, and connected states according to actual evidence. Keep credentials out of agent messages, public activity, browser drafts, and fleet backups.
- Provide bounded Brave Search for ordinary authorized research through the shared connection. Preserve the existing distinct sales discovery workflow and its restrictions. Record the charged or reserved usage and acting agent, search query, returned source records, access attempts, confirmed page reads, and explicit references or citations. A search result alone is not evidence that a page was read.
- Support access to authorized public research sources and retain provenance for the material returned to the agent. Treat external page and connector content as data rather than authority to change permissions or trigger unrelated work. Clearly show blocked or failed access and do not invent citations.
- Give all authorized permanent agents access to search, read, draft, and send ordinary email through the shared Gmail account. The owner authorizes the connection once; routine authorized sends require no additional per-message approval. Subagents inherit the relevant authorization and act within their parent's work.
- Coordinate active Gmail threads so that there is one responsible agent at a time. Other agents can read the shared mailbox without being given other Workers' internal identities or work records. Prevent conflicting or duplicate sends while allowing independent threads to progress concurrently. A Subagent acting for a parent participates under that parent's responsibility.
- Record outgoing mail intent, actual send outcome, thread association, and acting agent. Reconcile uncertain sends using real message evidence before retrying. Treat mailbox access and Business attribution separately.
- Preserve the existing approval and eligibility workflow for commercial sales email and paid report delivery, including verified recipient qualification and opt-out handling. Route ambiguous requests through the applicable approval path. Ordinary mail permission does not authorize sales or report gate bypasses.

### Workspace files

- Reuse the existing agent-scoped workspace filesystem and file access facilities. Allow the tool-enabled supervised work path to create and inspect files within the authorized workspace. Maintain the association between actual file operations and their originating work where that evidence exists.
- List actual permitted workspace files with a Cursor-style folder tree, expandable directories, file-type icons, relative paths, and live refresh. Support safe read-only previews and downloads. Preserve known file selection and folder expansion while refreshing.
- Provide agent-wide file visibility and narrower Conversation or job filters. Legacy files remain listable within their real workspace; absent provenance must remain unknown. Text-only job results stay accessible as results without being represented as files.
- Maintain each Worker's separate file access scope. The Chief of Staff can follow authorized output references associated with delegated work. Subagents' files belong to or are made available to their parent work. Use authorized references to actual files instead of duplicating outputs when sharing them with the Chief of Staff.
- Preserve existing workspace containment and file access restrictions when listing, opening, downloading, or following a reference. A missing file, unavailable preview, pending output, or permission denial has its own visible treatment.

### Business attribution and existing approvals

- Each permanent Worker owns its independent Business. Assign work to the relevant Worker; do not introduce peer Worker coordination, shared internal memories, or a common Business. The Chief of Staff is the supervisory coordination point.
- Preserve existing Business ownership and finance records. Attribute genuine revenue and expenses to the responsible Business. Record actual incurred model costs against the executing agent or Subagent's parent. Record shared connector allowances and actual connector usage separately, with agent attribution where known. Do not infer or double-count revenue, split receipts arbitrarily, or transfer earnings between Workers merely because a connection is shared.
- Preserve owner approval for permanent Worker creation and any separately approved spending plan or external action. Automatic ordinary delegation does not grant new financial or operational authority.
- Keep the existing report order payment gate authoritative at job creation, execution, and report delivery. Exact active payment evidence for the corresponding invoice remains required; card capture alone does not constitute confirmed bank settlement. Reversal, uncertain settlement, and other blocked cases retain their existing behavior. Parallel dispatch and automatic delegation must not route around that gate.
- Existing manual jobs, legacy agents, schedules, saved credentials, business integrations, finance records, and historical results continue to work. Migrate durable data without manufacturing missing historical evidence.

## Testing Decisions

- Use the real dashboard and dispatcher as the primary verification seam, as agreed with the owner. Drive the actual user-facing workflow through the browser and dashboard APIs against a disposable fleet and deterministic external service fixtures. Exercise real persistence, tool dispatch, work execution, and reads. Substitute provider, Brave Search, and Gmail responses at external service boundaries only.
- Assert externally observable behavior: recorded messages, task inputs received by workers, resulting files, actual tool calls, status transitions, source associations, connection state, and financial records. Avoid tests that depend on private helper names or internal storage layout. Add focused service-level checks for concurrency and financial invariants where the dashboard seam cannot reliably cover all interleavings.
- Use the existing workspace activity, dashboard server, sales dashboard, job store, memory, spend tracker, commercial work, and provider fixture tests as prior art. Extend the existing dashboard browser audit for the end-to-end visual and interactive workflow.
- Prove a Chief of Staff message automatically delegates an authorized task to the correct Worker, and that the Worker receives the exact instructions. Observe the queued and running transitions, result, and a genuine Chief of Staff follow-up. Check blocked and failed outcomes and direct owner instructions from both conversation views.
- Exercise related and unrelated work within the same period, the 150-minute inactivity boundary, a long-running task, deliberate continuation of an old Conversation, title generation, and reload recovery. Demonstrate relevant recall from an earlier session and absence of peer Worker's private memory in the execution context.
- Use delayed provider fixtures to prove actual overlapping execution by different Workers and Subagents. Verify one top-level job per permanent agent, parent-child progress without deadlock, and bounded execution and spending when several jobs launch concurrently.
- Demonstrate that both a Worker and the Chief of Staff can spawn actual Subagents with appropriate authorized model choices. Verify the provider request and actual accounted runner match the displayed provider and model. Test unavailable models, insufficient allowance, result propagation, and durable expanded activity.
- Prove a Worker can send and receive conversation updates without access to other Workers' internal workspaces or conversations. Verify that the owner and the Chief of Staff can inspect delegated work and appropriate file references.
- Exercise actual Brave Search fixture calls, shared allowance enforcement, public source access, successful and failed page reads, citation association, and the Sources filter. Verify that discovered-but-unread results are not labeled as verified reads and historical discovery cannot appear as an unrelated citation.
- Exercise one-time Gmail and Brave Search setup, optional skip, reconnect, connection status, granted permissions, and usage records. Verify that another Worker can use the authorized connection without separate setup.
- Exercise ordinary Gmail sends without per-message approval, actual send records, parallel independent threads, simultaneous claims on one thread, failed sends, and ambiguous responses. Verify that existing commercial sale and paid report send approvals remain required and that no conflicting or duplicate reply is sent.
- Have fixture-driven work create files in nested folders. Inspect the resulting actual workspace files through the Files tab, their recognized type, tree expansion, preview, download content, and filtering. Verify updates while work is active, missing and unavailable file states, Chief of Staff references, and separation of Worker workspaces. Legacy text-only results must not become invented files.
- Verify that independent Business revenue and expense attribution remains correct under concurrent work and shared connector use. Verify Subagent model costs belong to their parent and no usage is double-counted.
- Re-run the existing payment-gate action traces, card-linked order, manual finance, commercial sales, and spending regression checks. Include automatically delegated report attempts to prove the existing exact settlement, reversal, and delivery authorization rules are still enforced.
- Verify reloads, interrupted jobs, duplicate submissions, dispatcher restarts, unavailable reads, and pauses do not create duplicate work or false activity. Use legacy and empty fleets as well as newly configured ones.
- Run browser checks at the design system's reference width and on narrow screens. Verify live inspector updates, active agent and conversation filters, keyboard navigation, responsive drawers, focus and draft preservation, reduced motion, actual source links, and the model/provider placement on Subagent cards.
- Run type checking and the relevant regression suite using the project's supported Node.js version. Use disposable local state for all acceptance tests. Live external service charges or real email sends are outside the agreed verification seam.

## Out of Scope

- Creating permanent Workers or Businesses without the existing owner approval.
- Peer Worker delegation, direct exchange of internal Worker histories, shared Business memory, or pooling independent Business earnings.
- Recursively spawning further generations of Subagents. The agreed spawning capability is for the Chief of Staff and Workers.
- Adding unrelated connector marketplaces or automatically provisioning new provider accounts and credentials.
- Changing commercial sales eligibility, paid report approval, settlement, or reversal rules.
- General remote browser control, unrestricted host filesystem access, or exposing agent private state as workspace files.
- A full code editor, arbitrary file editing, file deletion, or an IDE terminal. The requested Files experience is an explorer, preview, and download interface for actual workspace files.
- External messaging channels for agent-to-agent communication. The requested agent texting takes place inside Archipelago.
- Showing private model reasoning or pretending an unobserved action occurred.
- Live Gmail, search, payment, or paid inference transactions during automated acceptance tests.

## Further Notes

- The glossary defines the agreed domain terms. Use them consistently in implementation tickets, user-facing behavior, and tests.
- The current visual authority is the December 10 Archipelago design kit. Cursor is the reference for the file tree interaction, and OpenCode is the reference for Subagent task activity and the model/provider presentation. Adapt those interactions to the existing workspace design.
- The owner's preference is a visible, active-work experience. Live progress must be supported by real execution and evidence, including an accurate explanation when work cannot continue.
- The agreed Gmail exception removes individual approval only for ordinary authorized sending. It does not change the existing commercial sales and paid report decision gates.
- The shared mailbox is intentionally visible to authorized agents. Worker isolation applies to internal agent identities, conversations, memory, workspaces, and Business accounting; mailbox coordination does not require Worker awareness of its peers.
- The agreed test seam uses real local workflow execution with external service fixtures. Live external authorization and billing are not established by those tests.
