# Dashboard audit follow-up

- [x] Read the audit, the Foundable Workspace Extension contract, and the dashboard route, form, and run implementations.
- [x] Reproduce stale save feedback and capture the three served routes before changing them.
- [x] Fix Revenue Goals feedback. Confirm edits stay local until save, persist on success, and survive a failed save.
- [x] Hold a loopback inference response across a reload. Recover the same run, show its result, and verify one persisted job and one inference request. Fix only failures the check establishes.
- [x] Apply Workspace Extension tokens to the shared shell, Home, Agent and Run, including setup, finance, and overlays. Use Access-style field geometry within the setup flow. Keep the fixed Archipelago scene outside the reflowing workspace.
- [x] Verify desktop and phone layouts, visible keyboard focus, disclosure and dialog behavior, reduced motion, and a representative busy or error state against the served dashboard.

The attached Foundable spec supersedes the older warm-paper, serif, and berry direction in `DESIGN.md`. The local launcher help is a separate document; its controls should follow the same material and focus rules. The unserved `public/index.html` is not a user-facing route.

The prior audit found no CLI defect. Repeat the fixture-backed CLI and dashboard checks without live credentials, paid services, or external effects. Full malformed-input coverage and live service actions remain outside this follow-up.

## Results

- The API and database use AUD. Home now uses the same currency label.
- Refresh recovery passed with the provider response held open. The first status check failed when its request was interrupted. The retry found the pending job, then returned its original result after the fixture replied. The job history contained one job and the fixture received one request. No recovery source change was needed.
- The browser checked Home, Agent, and Run at 1363 × 936, 390 × 844, 667 × 375, and 360 × 800. The first landscape check caught the Create agent button outside the viewport. The masthead now wraps at a wider breakpoint. The browser also paged the office with six agents and checked keyboard focus in both directions.
- The verification captures include keyboard focus, the open setup, both Agents drawer modes, a pending run, the retry error, the recovered run, and the standalone help. Captures are in `/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/archipelago-dashboard-proof-WinmkK`.
- The keyboard check opened Revenue Goal Settings, tabbed into its fields, and verified the fields leave the tab order when closed. The drawer check kept Home navigation usable on desktop, then checked modality, reduced motion, and Escape focus return after resizing to phone width.
- The mechanical detector used regex fallback on this system. It did not compute selector matches or contrast. Browser verification used desktop Chrome with viewport changes; it did not cover other browser engines, physical phones, or system screen readers.
- The legacy trend chart is not rendered by the served routes. Its series styling is outside these results.

Run the browser checks from the repository root with Node.js 22, Chrome, and Playwright:

```sh
node --import tsx scripts/verify-dashboard-audit.mjs
```

If Playwright is installed with the verification CLI rather than in this repository, set `PLAYWRIGHT_MODULE` to the absolute path to its `playwright/index.mjs` file. The script starts its own loopback dashboard and fixture, removes its disposable fleet, and prints the screenshot directory.

`pnpm build`, `pnpm test`, `node scripts/verify-standalone.mjs --fleet --reports`, and `node scripts/verify-commercial-pilot.mjs` passed under Node.js 22.
