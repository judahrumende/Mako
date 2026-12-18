# Cloud UI migration checklist

The [route inventory](design-system-implementation.md) supplies the actions and recovery requirements. Checks below track implementation. See the verification scope below for the scenarios exercised.

- [x] Shared window, rail, shortcuts, pins, recents, command search, mobile drawer, profile, theme, notifications, review links, dialogs and toasts.
- [x] `/`, `/workspace`, `/live`, Business selection, watchlist, comparison, ledger markers, feed, Working now, fullscreen.
- [x] `/chief`, launch, Work sessions, `/agents`, Worker conversations, hierarchy, inspector, `/agents/:id`, `?agent`, profile and files.
- [x] Composer, account-specific model picker, previews, settings, file actions, public processing, steps, response, citations, recovery, copy, destructive hold and undo.
- [x] `/agents/new`, `/agents/new/chief-of-staff`, Connect, Invest, Enable, Launch, Worker creation and `/inbox/worker-proposals/:id`.
- [x] `/jobs`, `/jobs/new`, `/run`, `/jobs/:agent/:id`, `/jobs/walkthrough`, `/work`, sample, comparisons, reports, `/sandbox-checkout`.
- [x] `/work?view=sales`, customers, business tools, inbox connections, `/inbox`, approvals.
- [x] `/finance`, revenue, purchases, requests, invoices, model usage, banking, budgets, goals, growth, checkout, OnlinePay walkthrough.
- [x] `/settings`, providers, appearance, `/settings/owner-checkout`, reader, review and receipt, `/help`, `/classic`.
- [x] Shared buttons, form fields, switches, sliders, tabs, menus, tooltips, tables, graphs, code, badges and timelines.
- [x] Compare disposable fresh and populated runs, mobile and desktop, both engines, long agent identity, theme and enlarged text.

## Verification scope

[98 paired screenshots](../artifacts/cloud/index.html) compare Chromium routes and fixture workflows. `scripts/cloud-gallery.mjs BEFORE_DIR AFTER_DIR` takes the two evidence directories printed by `verify-dashboard-audit.mjs`. Each image opens at original resolution.

Under Node 22, run `pnpm build:workspace`, then `node --import tsx scripts/verify-cloud.mjs after` and repeat with `PLAYWRIGHT_ENGINE=webkit`. The [Chromium](../artifacts/cloud/chromium/after/audit.json) and [WebKit](../artifacts/cloud/webkit/after/audit.json) reports each cover 26 page states × 10 viewport sizes × 2 themes. Both passed cloud artwork, horizontal overflow and browser error checks. The demo printed a receipt without a mutation request.

`verify-dashboard-audit.mjs` checked setup, recovery, job dispatch to a local fixture, conversation surfaces, drafts, reduced motion, System theme, mobile navigation, practice and finance. `verify-workspace-command.mjs` checked keyboard search, pinned records, cancelled and completed holds and undo in both engines. Additional checks covered Worker retry and isolation, file previews and downloads, notifications, Live selection and a failed Inbox read followed by a successful retry.

These are local fixture checks. They do not cover every permission combination, live Worker proposal, external sign-in, merchant settlement or physical device.
