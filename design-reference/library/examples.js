// Each recipe is self-contained so the exact running source can be copied.
export const examples = [
  [
    "Work",
    "Composer",
    "Choose a model. Hover for benchmarks or open Compare & configure for keyboard and touch access. Local preview only.",
    () => composerUI.mount("Composer"),
  ],
  [
    "Work",
    "Job timeline",
    "Use public operations and recorded outcomes. Keep an unapproved step visibly separate from completed work.",
    (ui) => {
      const plan = ui.card(
        ui.row(
          ui.grow(ui.label("Catalogue audit")),
          ui.status("Working", "working"),
        ),
        ui.timeline([
          ["Read supplier files", "success", "2 CSV exports · 418 rows"],
          ["Match products", "success", "406 matching SKUs"],
          ["Compare prices", "working", "Checking 12 exceptions"],
          ["Prepare report", "neutral", "Queued"],
          ["Send to customer", "waiting", "Owner approval required"],
        ]),
      );
      plan.classList.add("cloud-plan");
      return plan;
    },
  ],
  [
    "Data",
    "Activity chart",
    "Plot additive counts on a shared zero baseline. Use the data table for exact values. Exclude incomplete periods.",
    (ui) => {
      const series = ["Reads", "Writes", "Tools", "Search", "Files"];
      const days = Array.from({ length: 20 }, (_, i) => [
        String(i + 1) + " Dec",
        ...[4, 7, 5, 3, 2].map(
          (n, j) => 1 + (((i + 3) * (j + 7) + i * i) % (n + 1)),
        ),
      ]);
      const body = ui.stack();
      function render(range) {
        const rows = range === "20d" ? days : days.slice(-7);
        const sum = rows.reduce(
          (n, [, ...v]) => n + v.reduce((a, b) => a + b),
          0,
        );
        body.replaceChildren(
          ui.metric(sum, "operations"),
          ui.chart(series, rows),
        );
      }
      render("20d");
      return ui.card(
        ui.row(
          ui.grow(ui.label("Agent activity"), ui.meta("December · UTC")),
          ui.segments("Window", ["7d", "20d"], "20d", render),
        ),
        body,
      );
    },
  ],
  [
    "Work",
    "Agent picker",
    "Filter visible activity by agent ID. A selection grants no permissions and dispatches no work.",
    (ui) => {
      const people = [
        { id: "chief", name: "Coral", role: "Chief of Staff", art: "coral" },
        { id: "scout", name: "Scout", role: "Research", art: "scout" },
        { id: "ledger", name: "Ledger", role: "Finance", art: "ledger" },
        { id: "brief", name: "Brief", role: "Reports", art: "brief" },
      ];
      const count = ui.meta("2 selected");
      return ui.card(
        ui.row(ui.grow(ui.label("Agents")), count),
        ui.roster(
          people,
          ["chief", "scout"],
          (ids) => (count.textContent = ids.length + " selected"),
        ),
      );
    },
  ],
  [
    "Data",
    "Owner checkout",
    "Owner subscription demo. Swipe between saved cards or use the arrow buttons. Drag a card to the reader or tap it to play the supplied animation. No money moves.",
    () => composerUI.mount("Owner checkout"),
  ],
  [
    "Work",
    "Conversation",
    "Keep the owner message aligned to the end. Use a single provisional answer slot until the job commits.",
    (ui) =>
      ui.stack(
        ui.message("What changed in the latest export?", true),
        ui.disclosure(
          "Worked for 32s",
          ui.meta("Read two files and compared 406 matching SKUs."),
        ),
        ui.message(
          "12 prices changed. The largest increase was AUD 8.00 for the linen tote.",
        ),
      ),
  ],
  [
    "Feedback",
    "Settlement notice",
    "A card capture alone cannot release a paid report. Keep the receipt requirement visible.",
    (ui) =>
      ui.notice(
        "Awaiting settlement",
        "Payment captured. Report delivery is on hold.",
        "attention",
        ui.action("Details", () =>
          ui.dialog(
            "Payment evidence",
            ui.label("Card captured · AUD 299"),
            ui.meta(
              "Bank receipt unconfirmed. Verify settlement before delivery.",
            ),
          ),
        ),
      ),
  ],
  [
    "Data",
    "Context meter",
    "Show measured usage and the actual model limit. A missing limit is unknown. A zero limit remains zero.",
    (ui) =>
      ui.card(
        ui.label("Context"),
        ui.allocation(
          200000,
          [
            ["Chat", 84000],
            ["Files", 54000],
            ["Tools", 24000],
            ["Other", 8000],
          ],
          "tokens",
        ),
      ),
  ],
  [
    "Controls",
    "Tactile button",
    "Use a short press for reversible actions.",
    () => composerUI.mount("Tactile button"),
  ],
  [
    "Controls",
    "Hold to delete",
    "Hold for 1.6 seconds with a pointer, Enter or Space. Undo is available for five seconds.",
    () => composerUI.mount("Hold to delete"),
  ],
  [
    "Data",
    "Receipt metric",
    "Count only confirmed, unreversed receipts. Label the currency and period. Never add model charges in USD.",
    (ui) =>
      ui.card(
        ui.label("Confirmed receipts"),
        ui.metric(
          "$1,196.00",
          "AUD",
          ui.status("4 receipts this month", "success"),
        ),
        ui.meta("1–20 December · UTC"),
      ),
  ],
  [
    "Work",
    "Report file",
    "Verify file scope and current contents before opening a real artifact. Use an explicit preview for examples.",
    (ui) =>
      ui.card(
        ui.row(
          ui.icon("file-csv"),
          ui.grow(ui.label("price-changes.csv"), ui.meta("2 rows · CSV")),
          ui.action("Preview", () =>
            ui.dialog(
              "price-changes.csv",
              ui.table(
                ["SKU", "Before", "After"],
                [
                  ["TT-04", "24.00", "32.00"],
                  ["LN-12", "19.00", "18.50"],
                ],
                "Supplier prices · AUD",
              ),
            ),
          ),
        ),
      ),
  ],
  [
    "Controls",
    "Buttons",
    "Use one primary action per decision. Keep unavailable actions disabled and explain the dependency.",
    (ui) => {
      const result = ui.meta("Connect both AI providers to enable Launch.");
      return ui.card(
        ui.row(
          ui.action(
            "Continue",
            () => (result.textContent = "Preview continued"),
            "primary",
          ),
          ui.action("Back", () => (result.textContent = "Previous step")),
          ui.action(
            "Cancel",
            () => (result.textContent = "Preview cancelled"),
            "quiet",
          ),
        ),
        ui.row(ui.action("Launch", null)),
        result,
      );
    },
  ],
  [
    "Controls",
    "Text and selection",
    "Use persistent labels. Explain units before entry and identify the calendar for recurring caps.",
    (ui) =>
      ui.card(
        ui.field("Business", { value: "North Coast Supply" }),
        ui.field("Review period", { options: ["7 days", "30 days"] }),
        ui.field("Monthly model limit (USD)", {
          type: "number",
          value: "10",
          hint: "Resets each calendar month in UTC.",
        }),
      ),
  ],
  [
    "Controls",
    "Validation",
    "Preserve the entered value. State how to resolve the problem without implying that a save succeeded.",
    (ui) =>
      ui.card(
        ui.field("Starting funds (AUD)", {
          value: "-5",
          error: "Enter zero or a positive amount.",
        }),
        ui.action("Save funds", null, "primary"),
      ),
  ],
  [
    "Controls",
    "Preferences",
    "Use a switch for immediate reversible preferences and a checkbox for independent selection.",
    (ui) => {
      const note = ui.meta("Showing public activity");
      return ui.card(
        ui.toggle(
          "Show activity",
          true,
          (on) =>
            (note.textContent = on
              ? "Showing public activity"
              : "Activity hidden"),
          "switch",
        ),
        note,
        ui.toggle("Include finished jobs", false, () => {}),
      );
    },
  ],
  [
    "Controls",
    "Segmented filter",
    "Keep options mutually exclusive. Preserve focus on the active button when results update.",
    (ui) => {
      const body = ui.meta("8 jobs");
      return ui.card(
        ui.segments(
          "Jobs",
          ["All", "Active", "Done"],
          "All",
          (key) =>
            (body.textContent = { All: 8, Active: 2, Done: 6 }[key] + " jobs"),
        ),
        body,
      );
    },
  ],
  [
    "Controls",
    "Confirmation dialog",
    "Keep the choice explicit and reversible in previews. Escape cancels. Return focus to the trigger.",
    (ui) => {
      const result = ui.meta("Draft retained");
      return ui.card(
        result,
        ui.action("Review draft example", () => {
          const modal = ui.dialog(
            "Continue this draft?",
            ui.meta("This affects only the local example."),
            ui.row(
              ui.action("Cancel", () => modal.close()),
              ui.action(
                "Continue",
                () => {
                  result.textContent = "Draft continued";
                  modal.close();
                },
                "primary",
              ),
            ),
          );
        }),
      );
    },
  ],
  [
    "Work",
    "Owner decision",
    "Show the exact recipient and message. Opening a review never sends mail. Check permission and version again at approval.",
    (ui) =>
      ui.card(
        ui.status("Needs review", "attention"),
        ui.label("Reply to a buyer"),
        ui.meta("To buyer@example.invalid"),
        ui.action(
          "Review draft",
          () =>
            ui.dialog(
              "Review email",
              ui.meta("To buyer@example.invalid"),
              ui.label("Catalogue comparison"),
              ui.message("Could you confirm the dates of the two exports?"),
              ui.action("Approve and send", null),
              ui.meta("Sending is disabled in this preview."),
            ),
          "primary",
        ),
      ),
  ],
  [
    "Work",
    "Setup progress",
    "Name the current step. Advance only after the actual save or connection is confirmed.",
    (ui) =>
      ui.card(
        ui.progress("Invest", 2, 4),
        ui.meta("Connect › Invest › Enable › Launch"),
        ui.field("Starting funds (AUD)", {
          value: "20",
          type: "number",
          hint: "Illustrative amount · no transfer",
        }),
      ),
  ],
  [
    "Work",
    "Provider readiness",
    "Distinguish a text connection from capped API access. Keep secrets outside the component tree.",
    (ui) =>
      ui.card(
        ui.row(ui.grow(ui.label("ChatGPT")), ui.status("Connected", "success")),
        ui.row(
          ui.grow(ui.label("OpenAI API")),
          ui.status("Required", "attention"),
        ),
        ui.meta(
          "Text replies available. Autonomous jobs need a capped API connection.",
        ),
      ),
  ],
  [
    "Work",
    "Delegation",
    "Show the parent and scoped Worker outcome. Keep temporary helpers inside the same limits.",
    (ui) =>
      ui.card(
        ui.agent("Coral", "Chief of Staff", "coral"),
        ui.disclosure(
          "1 delegated job",
          ui.agent("Scout", "Supplier review", "scout"),
          ui.status("Waiting for files", "waiting"),
        ),
      ),
  ],
  [
    "Work",
    "Source evidence",
    "Distinguish discovery from an actual read. Show a citation only when the answer cites a verified source.",
    (ui) =>
      ui.card(
        ui.label("Sources"),
        ui.disclosure(
          "Supplier catalogue",
          ui.status("File read", "success"),
          ui.meta("supplier-dec.csv · 418 rows"),
        ),
        ui.disclosure(
          "Vendor directory",
          ui.meta("Search result only · page unread"),
        ),
      ),
  ],
  [
    "Data",
    "Supplier comparison",
    "Use the same currency for all columns. Keep missing products distinct from zero prices.",
    (ui) =>
      ui.card(
        ui.table(
          ["SKU", "Before", "After", "Change"],
          [
            ["TT-04", "24.00", "32.00", "+8.00"],
            ["LN-12", "19.00", "18.50", "−0.50"],
            ["PK-19", "7.00", "—", "Missing"],
          ],
          "Price changes · AUD",
        ),
      ),
  ],
  [
    "Data",
    "Model allowance",
    "Separate reservations from recorded charges. An unconfirmed charge is never represented as free usage.",
    (ui) =>
      ui.card(
        ui.label("Monthly API allowance"),
        ui.allocation(
          1000,
          [
            ["Charged", 328],
            ["Reserved", 12],
          ],
          "US cents",
        ),
        ui.meta("UTC calendar month · USD 0.02 request cap"),
      ),
  ],
  [
    "Feedback",
    "Status vocabulary",
    "Pair every color with a glyph and a label. A paused schedule does not imply a running job stopped.",
    (ui) =>
      ui.card(
        ...[
          ["Working", "working"],
          ["Waiting", "waiting"],
          ["Needs approval", "attention"],
          ["Completed", "success"],
          ["Failed", "failed"],
          ["Unknown", "neutral"],
        ].map(([text, state]) => ui.status(text, state)),
      ),
  ],
  [
    "Feedback",
    "Empty fleet",
    "Only after a successful empty read. In the workspace link to /agents/new.",
    (ui) =>
      ui.card(
        ui.label("You don’t have any agents yet."),
        ui.action(
          "Set up an agent",
          () =>
            ui.dialog(
              "Setup preview",
              ui.progress("Connect", 1, 4),
              ui.meta("Guided setup opens at /agents/new."),
            ),
          "primary",
          "plus",
        ),
      ),
  ],
  [
    "Feedback",
    "Partial availability",
    "Keep the last confirmed scope and timestamp on screen. Retry a read without reissuing a job.",
    (ui) => {
      const body = ui.stack();
      const retry = ui.action("Retry", () =>
        body.replaceChildren(ui.status("Updated · 10:45 UTC", "success")),
      );
      body.append(
        ui.row(ui.grow(ui.status("Updates unavailable", "failed")), retry),
      );
      return ui.card(
        ui.agent("Ledger", "Last confirmed at 10:42 UTC", "ledger"),
        body,
      );
    },
  ],
  [
    "Feedback",
    "Loading and filtered results",
    "Use scoped loading text. Clear a filter locally without resetting other workspace state.",
    (ui) => {
      const result = ui.meta("No jobs match this filter.");
      return ui.card(
        result,
        ui.action("Clear filter", (event) => {
          event.currentTarget.disabled = true;
          result.textContent = "Loading jobs…";
          setTimeout(() => (result.textContent = "2 completed jobs"), 650);
        }),
      );
    },
  ],
  [
    "Feedback",
    "Unresolved submission",
    "Check the receipt before offering retry. Preserve the request identity and never automatically repeat a paid action.",
    (ui) =>
      ui.notice(
        "Submission unconfirmed",
        "Checking the original message receipt. Your draft is saved in this tab.",
        "waiting",
      ),
  ],
  [
    "Controls",
    "Navigation",
    "Use fixed, local destinations. The preview intercepts these links. Keep the product shell responsible for rails, drawers and focus.",
    (ui) => {
      const nav = ui.navigation(
        "Workspace",
        [
          ["Home", "/workspace", "house"],
          ["Chief of Staff", "/chief", "chats"],
          ["Agents", "/agents", "squares-four"],
          ["Finance", "/finance", "wave-sine"],
          ["Settings", "/settings", "gear"],
        ],
        "/workspace",
      );
      const path = ui.meta("/workspace");
      nav.onclick = (event) => {
        const link = event.target.closest("a");
        if (!link) return;
        event.preventDefault();
        nav.querySelector("[aria-current]")?.removeAttribute("aria-current");
        link.setAttribute("aria-current", "page");
        path.textContent = link.getAttribute("href");
      };
      return ui.card(nav, path);
    },
  ],
  [
    "Controls",
    "Actions popover",
    "Use a small native disclosure for secondary actions. Tab moves between buttons and Escape closes.",
    (ui) => {
      const result = ui.meta("No filters");
      return ui.card(
        ui.popover(
          "Filter jobs",
          ...["Working", "Completed", "All jobs"].map((name) =>
            ui.action(name, () => (result.textContent = name), "quiet"),
          ),
        ),
        result,
      );
    },
  ],
  [
    "Work",
    "Work session",
    "Show the scope above the job. Keep historical evidence inside the active Business.",
    (ui) =>
      ui.card(
        ui.breadcrumb("Work session", ["Chief", "Scout", "Audit"]),
        ui.label("Match the December exports"),
        ui.meta("Session 04 · 10:42 UTC"),
        ui.status("Completed", "success"),
      ),
  ],
  [
    "Feedback",
    "Dismissible notice",
    "Allow dismissal for routine updates. Never hide an unresolved owner decision behind a transient notice.",
    (ui) => {
      const slot = ui.stack();
      const show = () =>
        slot.replaceChildren(
          ui.notification(
            "Report saved",
            "The CSV is available in this job.",
            "success",
            () => slot.append(ui.action("Show again", show)),
          ),
        );
      show();
      return slot;
    },
  ],
];
