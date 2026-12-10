# Revenue goals, expansion, and account navigation

The first agent starts one clock for the whole fleet. Home shows four cumulative gross revenue targets: $1,000 in one week, $10,000 in one month, $100,000 in six months, and $1 million in one year. The deadlines share the same start date. Adding agents does not move them. You can edit the targets under **Revenue goal settings** on Home.

## What Home measures

Home separates collected payments, projected receipts, and the shortfall for each deadline. The forecast extrapolates each agent's rate over the last 28 days or the time since setup if shorter. It requires at least three elapsed days and payments on two different UTC dates. Past milestones stop accruing payments at the deadline. The calculation uses the date Archipelago verified the payment. Older verified invoices without a date remain in Earnings, but the forecast flags incomplete history. The local USD commercial pilot uses separate operator-reconciled records and does not yet appear in these goals.

This forecast describes recent performance. It cannot tell whether more agents would produce more sales. Owner deposits and unverified proposals do not count as receipts. The forecast treats Base USDC as $1 per USDC and does not measure profit or spendable funds.

## How expansion should work

Keep expansion in the fleet supervisor. Agents can submit structured opportunities for work they can deliver, with a buyer or order reference, expected payment date, value range, time to deliver, cost ceiling, and what current agents cannot cover. An agent cannot approve its own plan. The supervisor checks that each opportunity is current, distinct, and attributable before it estimates the extra receipts a new agent could earn.

Evaluate the next upcoming shortfall and check the effect on later goals. Compare assigning the work to existing agents with launching approved agent templates. Choose the smallest batch that projects receipts **above** the goal by the deadline, within the owner's limits and with positive expected contribution after launch and operating costs. Count each opportunity once across agents and plans. If no supported batch covers the gap, show what is missing, such as paid demand, time, or budget. Leave the forecast unchanged.

| Funding | What you see | When launch can start |
|---|---|---|
| Owner funds or mixed funding | An approval request with the agent count, roles, goal and deadline, current and new forecasts, expected revenue range, setup and operating cost, maximum charge, funding split, and expiry. | After you approve that exact plan. Material changes to the cost, plan, funding, or projected receipts require a new approval. |
| Fully covered by eligible earnings | A notice in Activity with the same estimate, maximum charge, amount reserved, and earnings left after the reservation. Send the notice before provisioning. | Without per-launch approval when you have enabled reinvestment and the entire maximum cost fits the available earnings and configured limits. |
| No supported forecast, balance, or spending authority | The shortfall and the reason no launch can proceed. | Once the missing requirement is resolved and the plan is evaluated again. |

The current invoice ledger verifies receipts paid to an owner-selected address. It does not control a balance or pay provider bills. Follow the [agent banking plan](agent-banking-plan.md) for a spendable earnings balance and scoped payment authority. Keep customer receipts, owner deposits, refunds, reserves, and actual charges separate. Available earnings must be settled, unspent, withdrawable for the approved use, and net of reserves and refund obligations. Do not use provider credentials copied from another agent as a funding method.

Persist one plan with a revision, amount ceiling, expiry, and stable launch IDs. A proposal moves through **Needs approval** or **Earnings reserved**, then **Provisioning**, then **Launched** or **Failed**. Recheck limits and the fleet pause immediately before provisioning. Reserve capacity and money atomically. Retry a launch with the same ID. Reconcile an uncertain charge before retrying or releasing its reservation. A change to the settings cannot silently increase the authority for a pending plan.

## Profile and Settings layout

Keep **Home** and **Agents** in the masthead. Add an account menu at the right, beside **Create agent**, with direct links to **Profile** and **Settings**. Use dedicated routes, `/profile` and `/settings`, so browser Back and bookmarks work. Keep the existing sky and warm paper styling. Use a short title and a single column for forms. On wide screens, Settings gets a left section list. On narrow screens, put the same links above the content and stack the form fields.

| Destination | What belongs there |
|---|---|
| **Profile** | Editable display name and workspace name. Show the first agent setup date and local workspace status. Add contact and linked-account status only once the app supports them. Keep provider keys and wallet secrets out of Profile. |
| **Settings · Goals** | Four editable cumulative targets, exact deadlines, progress, and a link back to the Home forecast. Explain which payments count. |
| **Settings · Automation** | Expansion mode, pause control, allowed agent roles, and maximum number of new agents per period. Start with approval required for owner funds. |
| **Settings · Spending** | Eligible earnings, pending reservations, reinvestment switch, reinvestment percentage, minimum cash reserve, and per-launch and monthly limits. Default reinvestment to off until you explicitly enable it. |
| **Settings · Notifications** | Approval requests, earnings-funded launch notices, missed goals, and delivery preferences. Keep launch and approval history in Activity even if other notifications are muted. |

Deep-link from the shortfall to **Goals**, from a spending block to **Spending**, and from a launch notice to its Activity entry. Keep one **Save changes** action inside each Settings section and show what was saved. Show **Pause expansion** under Automation and on any pending launch. Keep keyboard focus visible and put errors beside the affected fields. Check at phone width and with a keyboard that you can reach Profile, edit a target, find launch costs, and pause expansion without hunting through an agent's page.

## Delivery order

1. Show the four targets, verified receipts, per-agent projections, and editable target settings on Home.
2. Add the dedicated Profile and Settings routes. Move goal editing to Settings and keep the Home link.
3. Add evidence-backed expansion proposals, owner approval, and a bounded provisioning path. Verify that declining, expiry, and a changed quote create no agent. Repeated approval must produce one launch.
4. Add earnings-funded launches after the payments service supports reservations and a capped cost path. Verify insufficient funds, concurrent requests, notice persistence, and recovery after provisioning is interrupted. An unconfirmed charge must remain reserved until reconciliation.
