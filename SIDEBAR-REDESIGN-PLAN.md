# Archipelago sidebar redesign plan

## Direction

The sidebar should answer three questions from any screen: **Where am I? What needs my attention? How do I get back to my work?** The attached ChatGPT screenshot suggests a useful structure: a narrow rail for stable destinations and a wider panel for the things people use repeatedly. Archipelago’s version uses its own wave mark, navigation icons, and real workspace records.

Before this redesign the workspace had a fixed 224 px desktop sidebar with Home, Agents, Jobs, Inbox, Work, Finance, Settings, and Help. On small screens, the sticky toolbar opened an anchored navigation disclosure. The redesign uses the existing shell and preserves its focus and dismissal behavior. [Current shell](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/workspace-shell.ts>) · [Current interaction](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/public/workspace-shell.js>)

## Surfaces and density

| Element | Specification |
| --- | --- |
| Sidebar | `#F9F9F9` for the rail and workspace panel. Separate the rail, panel, and canvas with a single quiet boundary at each join. |
| Dashboard | `#FCFCFC` for the main workspace. The two fills are close enough that hairlines and spacing do the work of separating regions. |
| Navigation emphasis | `#ECECEC` for the current destination, `#F0F0F0` on hover, black for the selected icon and label. Use a visible keyboard outline and a selected indicator that survives forced colors. |
| Primary and status | Keep black for the main action. Use the existing muted status colors alongside explicit labels. Leave amber and red for work that needs a decision or has failed. |
| Sizing | Start with a 60 px rail and a 244 px panel at default text size. Give the panel roughly 16 px of horizontal inset. Keep navigation and actions at a minimum 44 px hit height even if their icons and labels are visually compact. |
| Visual rhythm | One slim header, a short action area, small section headings, and rows with a consistent left edge. Use dividers and shadows only to show an actual boundary. Let the panel body scroll independently below its header. |

## Desktop composition

```text
Rail           Workspace panel                         Current screen
────           ──────────────────                      ──────────────
Home           Archipelago        Search   Collapse     Page title
Agents
Jobs           + New job
Inbox   ●
Work           Needs attention
Finance        Review a job
               Check an unresolved charge

               Agents
               Chief of Staff                  Working
               Supplier analyst
               All agents

               Recent jobs
               Compare supplier prices         Finished
               Outline next steps                Queued
               All jobs

Settings       Local workspace
Help
```

The sketch shows a populated workspace. Each row appears only when its source supports it. Keep the rail in the same order everywhere. The expanded panel uses the same top area and section order across destinations so links stay in a familiar place.

### Rail · stable destinations

- Use the existing six primary destinations. Keep Settings and Help in a bottom utility group where height permits. On short windows the rail can scroll so the utilities stay reachable. Every icon has an accessible name and a tooltip on hover or keyboard focus.
- Highlight the parent destination on detail and subtab routes. For example, a job result belongs to Jobs even if it was opened from Inbox. Give the exact current record its own selected row in the panel when it is visible. Mark route and record selection separately in the accessible navigation.
- Clicking a rail link navigates immediately and preserves the user’s expansion preference. A dedicated control opens or collapses the workspace panel. When collapsed, the rail keeps a visible **Expand sidebar** control. Browser Back and Forward restore the proper route and current indicator. Keep the existing deep links, query filters, and pinned toolbar actions such as **Pause future jobs**.

### Panel · actions and recent work

| Section | Behavior | Why it earns space |
| --- | --- | --- |
| Header | Archipelago wordmark, a named **Search workspace** control, and a named panel toggle. Header stays in view while the list scrolls. Use the real mark and outline icon family. | Users can always search or reclaim screen space. |
| Quick action | **New job** links to the existing job setup and review flow. A fresh workspace can show **Set up Chief of Staff** as the primary action and a quiet **Try a sample** link. Model readiness still comes from the existing flow. | One obvious new-task entry point with no accidental agent run. |
| Needs attention | Show up to three verified decisions from the existing Inbox categories. Group by situation when it helps identify the action. Include specific context such as **Review job**, **Check charge**, or **Purchase approval** and deep-link to the authoritative record. When there is more, link to **Open Inbox**. Hide a confirmed empty section. | The owner can reach a decision in one click without duplicating approvals in the sidebar. |
| Agents | Chief of Staff first when present, then pinned agents and a small alphabetical selection. One compact status per agent when meaningful. At most five visible by default and **All agents** for the full directory. | Agents are the durable objects in Archipelago, analogous to the screenshot’s Projects section. |
| Recent jobs | An ordered list of up to five job details the owner actually opened on this device. Use real titles and current status where known. An **All jobs** link leads to the complete list. For a fresh workspace use an honest first-run entry such as **Watch a sample job**. | Makes it easy to return to a result without interpreting a due date as visit history. |
| Optional pins | Offer **Pin** and **Unpin** from agent and job pages or their row menus. Bring pinned records to the top of their relevant section, with stable order. Add an accessible reorder option only if real use shows the order matters. | Frequent tasks remain findable across longer lists. |

Keep the panel’s attention section focused on actionable items. A running job can appear in Recent jobs with its existing status, while Home and the job detail retain the full live timeline.

### Records, recents, and pins

Store sidebar conveniences locally as versioned IDs, entity types, and visit times. Resolve labels and statuses against the workspace when rendering. Deduplicate visits, bound stored history, provide **Clear recent jobs**, and remove or surface unavailable records with useful recovery. A job opened from a shared deep link can still become a local recent. Reconcile pins across open tabs without jumping the focused row. Keep raw prompts, result text, and provider keys out of preference storage.

For attention, distinguish a verified empty Inbox from a partial outage. The panel can render known items alongside **Some items unavailable** and a retry. Show a numeric badge only when the response can establish the count for the published scope. A label such as **Inbox has items to review** can represent known activity during a partial read without implying a total. Keep clipped titles visually ellipsized while exposing complete accessible names.

## Search and navigation behavior

Start with a simple local search. Open it from the header and provide a discoverable `⌘K` or `Ctrl+K` shortcut. A blank query shows standard destinations and recent items. Searching groups matching destinations, agent names or IDs, and jobs found in a clearly stated search scope. Results show just enough context to choose, such as job title, agent name, and status. The search prompt indicates the supported scope.

- Use the existing text already exposed to the owner, beginning with destinations, agent names, and explicitly scoped job titles. The paged Jobs endpoint cannot establish that the whole fleet was searched. Add a bounded, local title-search endpoint if title search needs to cover all jobs, with owner-route access, safe query handling, and predictable limits.
- Support arrow keys, Enter, Escape, and clear focus return. Match keyboard and pointer results. A search rendered as an overlay should sit outside the scrolling panel so results and focus outlines stay visible.
- Share click-through URLs with the existing navigation. Search results and sidebar actions open the relevant view. Starting jobs, approving purchases, changing keys, and confirming deposits continue through the normal review surfaces.
- Use App Search as a navigation utility. Long job prompts, model output, or inferred recommendations can stay on the job page.

## Responsive and accessibility behavior

| Context | Layout and interaction |
| --- | --- |
| Wide desktop | Start with rail and context panel open when content width supports both. Collapse to the rail with a dedicated toggle and remember the choice. Layout the dashboard based on remaining width so an open panel cannot compress a job timeline or chart past its usable width. |
| Smaller desktop and tablet | As a starting point, show both around 1280 px and keep the rail alone around 960–1279 px. Let the explicit context control reveal a temporary panel if there is insufficient room to reflow. Tune those thresholds using the actual dashboard width and enlarged text. |
| Mobile | Use a single panel opened from the sticky toolbar. Start with labeled destinations and the quick action, followed by attention, agents, and recent jobs. Use a modal drawer if the panel covers content, with a scrim, a reachable **Close navigation** control, a focus trap, Escape, and background inertness. Return focus to the trigger and preserve page scroll on dismissal. |
| Keyboard and assistive technology | Keep a stable tab order and labeled navigation landmarks. Use ordinary links for navigation and ordinary buttons for collapse, disclosures, and actions. Retain the skip link and expose the current route. Make row menus reachable without hover. |
| Large text, long names, short windows | Respect enlarged text and keep full labels accessible. Wrap critical labels and status text. Collapse or overlay the panel earlier if space is tight. Keep search and dismissal reachable while the record list scrolls. |
| Reduced motion | Collapse and expand immediately or use short, non-gestural feedback. Keep active states readable without movement. Make repeated open and close responsive and reversible. |

Use a quiet, short transition only when it helps show the relationship between the rail and the context panel. Keep page content still when opening a temporary overlay. A persistent desktop collapse changes available space immediately enough for scroll and keyboard position to stay predictable.

## Implementation order and acceptance

| Phase | Build | Evidence to accept it |
| --- | --- | --- |
| **1. Navigation shell** | Extract the stable rail and the contextual panel from the shared workspace shell. Keep routes and toolbar actions intact. Add collapse and responsive states. | Every existing route remains reachable. Direct deep links, Back, Forward, selected indicators, and the mobile sticky-toolbar trigger work. On desktop the panel opens and collapses without displacing focus. |
| **2. Useful sidebar content** | Add the quick action, verified attention items, a short agent list, and genuine visit-based recents. Reuse existing reads first. Consider one bounded sidebar summary if repeated reads are noisy across navigation. | A new install offers the correct first action. An active owner can reach an agent, reopen a viewed job, and open an Inbox decision directly. Full source pages still own review and actions. A partial outage produces an honest partial state. |
| **3. Search and preferences** | Add local search, local pins, recents management, and the persisted panel preference. Extend title search only when needed. | Keyboard and touch yield the same navigation result. Preferences survive refresh, invalid IDs recover, old records drop out cleanly, and the stored values contain no job prompt or result text. |
| **4. Fit and polish** | Tune density and boundaries around real 0-, 1-, and many-item states. Check the design against Home, Jobs, Work, and Finance rather than against the sidebar alone. | No overflow at 1440, 1280, 1024, 768, 390, and 320 px. Check 200% text, reduced motion, forced colors, long names, capped results, and a short window with many items. Re-run the Chromium workspace audit and do a manual keyboard pass. Record which native device or Safari checks were performed. |

The first working slice is the **rail, search entry, New job, and three live sections**. Test it against a new workspace, an active job, a finished job reopened from Recents, and an Inbox with partial data before adding any deeper customization.

## Implementation notes

The workspace uses a 60 px rail and a 256 px shortcuts panel at default text size. Desktop collapse is remembered, and the same panel moves into a native drawer on smaller screens. Search covers destinations and agents locally and queries the local workspace job titles for up to 12 matches. Attention, agents, and saved jobs resolve against existing workspace records. The sidebar shows a dot for verified attention items and a retry when some records are unavailable. Expanded picker and job history remain on the Agents and Jobs pages.

Archipelago retains its own branding and routes. The existing StageShow Work walkthrough also shows a small desktop icon rail with Work selected. The mobile walkthrough keeps the task-focused compact frame.
