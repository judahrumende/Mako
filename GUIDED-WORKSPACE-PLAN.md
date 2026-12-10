# Archipelago guided workspace plan

Keep the existing Archipelago look and make each screen answer three questions at a glance. Where am I? What is happening? What can I do next? Aim for language a seven-year-old could explain back. Keep the interface professional and preserve the exact information the workspace owner needs for decisions about money, keys, and access.

The white contextual panel, light-gray icon rail, near-white dashboard, and Inter type stay in use. The first build should be a complete journey through one practice job, followed by the real agent setup. That gives the rest of the workspace a working example of how choices, progress, and results should look.

## 1. Full-screen agent setup

Use a full-page layout at the existing setup routes. The workspace sidebar and extra navigation recede while someone is making a choice. A compact header carries **Exit setup**. The center shows one question, one input or choice group, and a short example where it helps. A footer keeps **Back**, the specific next action, and a visible progress bar in the same place on every step.

```text
Archipelago                                      Exit setup

                   What should your agent do?

                   [ Compare supplier prices ]
                   [ Plan my work            ]
                   [ Write my own task       ]

Back                Step 1 of 4                 Use this job
                    ▱  ▱  ▱  ▱
```

| Step | What the person decides | What the app provides |
| --- | --- | --- |
| **1. Choose a job** | Pick a task. | Use built-in tasks backed by the app’s existing capabilities. Show the outcome under each choice, such as “See which supplier prices changed.” |
| **2. Name your agent** | Keep the suggested name or type a new one. | Suggest an everyday name like “Price checker.” Generate the workspace ID and keep the editable ID in advanced settings. |
| **3. Connect OpenRouter** | Paste the key. | Explain the purpose in one line. “This key lets your agent use its AI model.” Show the existing key requirements and a link to where the owner can get one. Label the field **OpenRouter key** and provide **Show key**. |
| **4. Review and create** | Check what will be saved and confirm. | Show the name, task, and connection status with direct edit links. Use **Create agent** as the commit action. Make it clear that the owner chooses when to start the first job. |

After a confirmed save, show **Your agent is ready** with **Give it a job** as the next action. If a save times out, show **Check if it was created** and look up the same agent before allowing another submission.

- **Custom task.** Add one screen called **What should it do?** before the name screen. Once the person confirms that choice, show the five-step total. Example prompts are optional and editable. People using a suggested task can review the full instructions before they create the agent.
- **Chief of Staff.** Its job is already selected when opened from the dedicated setup link. Start with its name and show three steps. Give the role a plain description such as “Compare business plans and explain the evidence and costs.”
- **Proposed agent.** Keep this in a dedicated review path. The chosen plan, estimated cost, supporting evidence, approval limits, and approval itself are consequential decisions. Guide the owner through them explicitly and keep their order separate from ordinary agent creation.
- **No key yet.** Offer **Try a practice job** from the entry screen and the connection step. Practice uses the existing example flow and carries a visible **Practice** label throughout. Returning to setup in the same tab restores the job choice and name. The key stays out of drafts and storage. A reload or exit can require it again.
- **Progress.** The bar counts completed steps. Show **Step 2 of 4 · 1 done** so the marker has meaning even without color. Back keeps valid answers. On review, edit links return directly to the relevant step. After an edit, revalidate only affected steps and return to review when valid.
- **Small screens and keyboards.** The screen scrolls with the keyboard open. Keep the current field, its error, and its next action reachable. The footer uses the phone’s safe area and moves into the page when the usable height is too short. Move keyboard focus to the heading after a step change and to the affected field after a validation error.

The existing form puts the name, instructions, and business planning tools on the first screen. Reuse its validation, non-secret draft fields, proposal rules, and recovery checks when moving those choices into individual screens. [Current setup form](src/dashboard/public/workspace-setup.html) · [Setup behavior](src/dashboard/public/workspace-setup.js)

## 2. Give each screen one visual that answers a question

| Screen | First question | What to show first | What to do next |
| --- | --- | --- | --- |
| **Home** | What needs me now? | One next action. For a new workspace, show **Set up an agent** and a quieter **Try a practice job**. When work is active, show the current job as a short timeline. When a decision is blocking work, show that decision first. | Open the job, make the decision, or start setup. Keep the rest of Home to a few recent results. |
| **Agents** | Who can do this? | Rows with the agent’s name, its usual job, and one plain state such as **Ready**, **Working**, or **Needs a key**. Show the current job as a mini timeline inside the agent’s page. | Open the agent or give it a job. Move connection, files, and history into their existing destinations. |
| **New job** | What am I asking it to do? | Follow **Pick an agent → Describe the job → Check and start**. Carry over an agent selected from its own page, with an edit link on the review screen. Show an example and one editable task field. | **Start job** after showing who will run it, the current readiness state, and any cost limits that the app can verify. |
| **Jobs** | Is it working? | Short status groups for waiting, working, needs you, and finished. In job detail, make **Start → Work → Result** the main guide and label the current point. Show the result at the top when ready. | Read the result, make a decision, or check the last known status. Keep history under **See what happened**. |
| **Inbox** | What do I need to decide? | A decision card with the request and its consequence. For a purchase, show the merchant, exact amount and currency, and the evidence for why it was requested. | Open the record and approve or decline through its explicit action. |
| **Work** | What changed between the files? | Show **Price changes**, **Added**, and **Missing** as three counts. Under them, show a before-and-after view for a few meaningful changes. | Tap a category to see its rows, then use **View all differences** for exact values, source files, and the download. |
| **Finance** | Did money come in or go out? | Lead with **Money received** and **Money spent** with the selected period visible. Show a trend when the ledger supports it, and a side-by-side comparison of known totals when it does not. Keep model costs labeled separately in USD. | Select a date, inspect a record, or open a goal. |
| **Settings and Help** | How do I fix this? | Use one-line answers and links to the exact field or screen. Place help next to the problem when the app can identify it. | Complete the fix and return to the same place. |

The sidebar uses the same destination names throughout. Its purpose is finding a place or resuming work. Keep pins, recents, and search available with readable titles. Let the main screen answer questions about progress and results.

## 3. Match the graph to the question

| Question | Visual | What makes it truthful |
| --- | --- | --- |
| Where is a job now? | **Three-step timeline** with a single moving dot. | Advance the dot when the server confirms a new stage. A second attempt can appear in the history without sending the dot backward. Show **Last checked** when a refresh fails. A scheduled time and a completion time represent different events. |
| Which price went up or down? | **Paired dots** for old and new prices, connected by a short line. Label both amounts and show the signed change next to them. | Shared scale and currency across plotted items. Keep **Added** and **Missing** as rows with their own labels. Show the number of items plotted when only a subset is visible. |
| Is money coming in over time? | **Line graph** of confirmed receipts over a named period. Add a paid-purchases series only when there are comparable payment dates. | Read complete date buckets from the confirmed ledger. Label units and the selected period. Use zero for a known empty period and a gap for missing data. Show how reversals affect totals. Offer the dates and exact amounts as a list. |
| How close am I to a goal? | **Progress bar with a target tick** and two amounts, for example **AUD 25 of AUD 100**. | Use confirmed progress and show the period. Keep any estimate separate and labeled. |
| What used the most model spend? | **Sorted bars** with the agent, provider, and exact amount beside each bar. | Compare known costs in one currency. Keep unconfirmed charges in a short review list with a direct link. |

For trends, show a headline and a short reading of the graph, such as **AUD 25 received this week**. On touch, tapping a chart point reveals its date and exact amount. Keyboard users can reach the same values, and a **View data** control opens the table. Use labels and line styles so the meaning survives grayscale and forced colors. Leave long trend comparisons off small preview cards.

The current Finance calendar can return a capped set of entries and includes purchase requests. Use that source for a calendar of activity. Confirm receipt date, paid purchase date, reversals, completeness, and currency before building a trend from the ledger. Job history similarly needs trustworthy completion times and coverage before any “jobs finished per day” chart. [Finance calendar](src/dashboard/server.ts:274) · [Local ledger](src/manual-finance.ts) · [Job reads](src/dashboard/workspace-reads.ts)

## 4. Make words and movement carry only what the picture needs

- Use short verbs on actions, such as **Pick a job**, **Review setup**, **Start job**, and **See result**. Use the same phrases in the sidebar, search, and button labels.
- Give the page one current state and one short explanation when the reason helps. For example, **Waiting to start** with **Scheduled for 2 pm**. Use **Needs you** with the specific decision below it.
- Put exact words beside each value. **Money received** is easier to orient to than a dense accounting label. Where precision matters, expand the existing definition below the amount or in **See details**.
- Keep one movement per change. The setup bar fills when a step is accepted. The timeline dot moves when the job changes state. A result appears once and stays readable. Reduce Motion shows the same next state immediately.
- Keep the short walkthrough and the interactive practice job on the same sample. Show **Choose two files → Compare prices → See what changed**. Hold the final result so someone can read it or immediately try it. Use the compact StageShow composition at phone widths and show the completed result as its still frame.

## 5. Build and verify in this order

| Phase | Deliverable | Pass condition |
| --- | --- | --- |
| **1. Setup and practice** | Full-screen setup shell, bottom progress, common four-step path, Chief of Staff path, and a clear practice entry. | A first-time user picks a task, knows how much setup remains, backs up without losing their work, and reaches a result. The practice path works with no provider key. |
| **2. Home, Jobs, and Inbox** | One next action, simpler job creation, a state-driven timeline, result-first job detail, and a clear decision card. | Someone can point to whether a job is waiting, working, finished, or blocked. They can identify the request and amount before a money decision. |
| **3. Work** | Before-and-after price rows, category summaries, links to all details, and a matching walkthrough. | Someone can pick the item that rose, state both exact prices, and distinguish a missing item from a zero price. The same values appear in the report and download. |
| **4. Finance** | Labeled bars and goal markers, then a historical line graph backed by a verified ledger read. | Someone can explain what the selected time range covers, how much was confirmed, and which costs are still pending. Check zero, partial data, reversals, local dates, and currency boundaries. |
| **5. Browser and comprehension review** | Test the whole journey in desktop Safari and Chrome and at phone widths. | Cover keyboard, touch, 200% text, short windows with the software keyboard, reduced motion, and empty, error, and recovery states. Record whether phone checks used physical devices or emulation. |

Run a small uncoached test with first-time users and a practice workspace. Ask them to tell you what the next button will do, how far through setup they are, whether a job is done, which price changed, and where a charge needs review. Aim for at least four out of five participants to answer each question without help. Record hesitation and wrong turns. Revise the screen where the misunderstanding started.

This plan extends the existing visual workspace design. The first release should prove that one person can go from an empty Home to a result before expanding the chart set. [Visual workspace plan](VISUAL-WORKSPACE-PLAN.md) · [Design system](DESIGN.md)
