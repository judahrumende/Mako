import { button, el, link } from "./workspace-ui.js";
import { table } from "./workspace-library.js";

const measures = {
  seed: "Operating funds", reserve: "Protected reserve", pilotCeiling: "Pilot ceiling",
  additionalProfit: "Additional profit", additionalOwnerPayout: "Additional Owner payout",
  spendable: "Spendable funds", customerPayments: "Customer payments", settlement: "Settlement",
  providerCosts: "Model costs", approvedPurchases: "Approved purchases", paidPurchases: "Paid purchases",
  cashExpenses: "Cash expenses", labor: "Labour", holds: "Holds", otherCommitments: "Other commitments",
  profit: "Profit", ownerReceipts: "Verified Owner payouts", weeklyGap: "Weekly gap", monthlyGap: "Monthly gap",
};
const actions = {
  edit_assumptions: "Edit assumptions", prepare_proposal: "Prepare funding proposal",
  recalculate: "Recalculate", refresh: "Refresh", check_status: "Check status",
  review_updated: "Review updated allocation", refresh_review: "Refresh review",
  cancel_read: "Cancel read", view_missing: "View missing records", retry: "Retry",
};
const destinations = {
  open_pay: ["Open Pay", "/pay"], view_finance: ["View Finance", "/finance"],
  view_jobs: ["View Jobs", "/jobs"],
};

export function money(cents, currency) {
  if (!Number.isSafeInteger(cents) || !/^[A-Z]{3}$/.test(currency)) return "Unknown";
  const units = Math.trunc(Math.abs(cents) / 100).toLocaleString("en-AU");
  const fraction = Math.abs(cents % 100);
  const symbol = currency === "AUD" ? "A$" : currency === "USD" ? "US$" : currency + " ";
  return (cents < 0 ? "−" : "") + symbol + units + (fraction ? "." + String(fraction).padStart(2, "0") : "");
}

export function observed(at) {
  if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return null;
  const date = new Date(at);
  const time = el("time", "", date.toLocaleString("en-AU", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Perth",
  }) + " AWST");
  time.dateTime = date.toISOString();
  return time;
}

function identity({ requestId, conversationId, operationId }) {
  return { requestId, conversationId, operationId };
}

// Only the owning feature handles intent. Saved prose and URLs never become commands.
function intent(label, command, detail, notice) {
  const source = Boolean(detail.sourceId);
  const control = button(label, () => {
    notice.hidden = true;
    const unhandled = control.dispatchEvent(new CustomEvent(source ? "command-source" : "command-action", {
      bubbles: true, cancelable: true, detail: { ...identity(command), ...detail },
    }));
    if (unhandled) {
      notice.textContent = source ? "Evidence is unavailable here." : "This action is unavailable here.";
      notice.hidden = false;
    }
  }, "command-link");
  if (source) {
    control.dataset.commandSource = detail.sourceId;
    control.dataset.commandRow = detail.rowKey;
    control.setAttribute("aria-label", "Evidence for " + label);
  }
  return control;
}

function comparison(command, notice) {
  const { rows, currency, assumptions } = command;
  const simulation = command.kind === "simulation";
  const change = assumptions?.additionalOperatingCents;
  const columns = [
    ["recorded", command.kind === "action_preview" ? "Before" : "Recorded"],
    ["calculated", command.kind === "action_preview" ? "After"
      : simulation && Number.isSafeInteger(change) ? "With " + money(change, currency) : "Calculated"],
    ["estimated", "Estimated"],
  ].filter(([key]) => rows.some(row => Object.hasOwn(row, key)));
  const name = simulation ? "Simulation · No changes made"
    : command.kind === "action_preview" ? "Balance before and after" : "Comparison";
  const data = rows.map(row => {
    const label = command.operationType === "portfolio" ? row.businessId || row.key
      : row.label || measures[row.key] || row.key;
    const linked = command.sources?.some(source => source.id === row.source);
    const measure = linked ? intent(label, command, { sourceId: row.source, rowKey: row.key }, notice) : label;
    const reason = row.reason?.replaceAll("_", " ");
    return [
      el("div", "command-measure", measure, reason ? el("span", "command-note", reason) : null),
      ...columns.map(([key, title]) => {
        const missing = !Object.hasOwn(row, key);
        const subcent = row.key === "providerCosts" && key === "recorded" && row.recorded === 0 && row.costNanos > 0;
        const value = missing ? el("span", "visually-hidden", "Not applicable")
          : subcent ? "Under US$0.01" : money(row[key], row.currency ?? currency);
        const label = el("span", "command-column", title);
        label.setAttribute("aria-hidden", "true");
        return el("span", "command-value", label, value, missing ? "—" : null);
      }),
    ];
  });
  const wrapper = table(["Measure", ...columns.map(([, name]) => name)], data, name, { rowHeaders: true });
  wrapper.className = "command-table";
  wrapper.removeAttribute("tabindex");
  wrapper.querySelector("table").className = "";
  return wrapper;
}

function fullTable(title, build) {
  function openTable(restoring) {
    const back = button("Back", () => history.back(), "command-link");
    const notice = el("p", "command-note");
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const dialog = el("dialog", "command-detail",
      el("header", "", back, el("h3", "", title)), build(notice), notice);
    dialog.setAttribute("aria-label", title);
    document.body.append(dialog);
    if (!restoring) history.pushState({ ...history.state, commandTable: true }, "");
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      history.back();
    });
    window.addEventListener("popstate", function dismissTable(event) {
      if (event.state?.commandTable) return;
      window.removeEventListener("popstate", dismissTable);
      dialog.close();
      dialog.remove();
      if (show.isConnected) show.focus({ preventScroll: true });
    });
    dialog.showModal();
  }
  const show = button("View full table", () => openTable(false), "command-link");
  show.addEventListener("restore-command-table", () => openTable(true));
  show.setAttribute("aria-haspopup", "dialog");
  return show;
}

// The shared bar chart accepts only nonnegative series. A signed trend needs a
// common scale, breaks for missing readings, and dashed projected segments.
function trend({ label, points }, currency) {
  const observations = points.map(point => {
    const estimated = Object.hasOwn(point, "estimated");
    const amount = estimated ? point.estimated : point.recorded;
    return { label: point.label, amount, estimated, known: Number.isSafeInteger(amount) };
  });
  const known = observations.filter(item => item.known);
  const values = known.map(item => item.amount);
  const minimum = Math.min(...values);
  const range = Math.max(...values) - minimum;
  const figure = el("figure", "command-trend", el("figcaption", "", label));
  if (known.length > 1) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 360 80");
    svg.setAttribute("aria-hidden", "true");
    const point = (item, index) => [5 + index * 350 / (observations.length - 1),
      range ? 75 - 70 * (item.amount - minimum) / range : 40];
    const draw = (name, attributes) => {
      const node = document.createElementNS(svg.namespaceURI, name);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      svg.append(node);
    };
    observations.forEach((item, i) => {
      if (!item.known) return;
      const [cx, cy] = point(item, i);
      const previous = observations[i - 1];
      if (previous?.known) {
        const [x1, y1] = point(previous, i - 1);
        draw("line", { x1, y1, x2: cx, y2: cy, "stroke-dasharray": item.estimated || previous.estimated ? "5 4" : "none" });
      }
      draw("circle", { cx, cy, r: 2.5, fill: item.estimated ? "var(--cloud-sky)" : "currentColor" });
    });
    figure.append(svg);
    const describe = point => point.label + " · " + money(point.amount, currency);
    figure.append(el("div", "command-note", describe(known[0]), " → ", describe(known.at(-1))),
      known.some(point => point.estimated) ? el("p", "command-note", "Dashed lines show estimates.") : null);
  }
  figure.append(fullTable(label, () => table(["Period", "Value", "Basis"], observations.map(item => [
    item.label, money(item.amount, currency), !item.known ? "Unknown" : item.estimated ? "Estimated" : "Recorded",
  ]), label, { rowHeaders: true })));
  return figure;
}

export function commandAnnouncement(command) {
  if (command.kind === "simulation" && command.state === "completed") return "Simulation ready. No changes made.";
  if (command.kind === "action_preview") return "Review available. Check the terms before confirming.";
  if (command.state === "unconfirmed") return "Outcome unconfirmed. Check status before trying again.";
  if (command.state === "partial") return "Partial results available.";
  return "Chief answer updated.";
}

export function renderCommandAnswer(container, command) {
  const answer = el("section", "command-answer", el("p", "command-lead", command.recommendation || command.output));
  answer.dataset.commandTurn = command.requestId;
  container.replaceChildren(answer);
  if (command.version !== 1) return;
  answer.dataset.state = command.state;
  if (command.state === "conflict") answer.firstElementChild.setAttribute("role", "alert");
  const coverage = command.coverage;
  if (Number.isInteger(coverage?.assessed) && Number.isInteger(coverage.total) && coverage.assessed < coverage.total) {
    const unit = command.operationType === "portfolio" ? "businesses" : "records";
    answer.append(el("p", "command-warning", "Results are available for " + coverage.assessed + " of " + coverage.total + " " + unit + "."));
  }
  const review = command.kind === "action_preview" && command.preview;
  const proposal = command.kind === "proposal" && command.operationType === "wallet_allocation";
  if (review) {
    answer.classList.add("command-review");
    answer.setAttribute("aria-label", "Review budget allocation");
    const amount = money(review.amountCents, command.currency);
    if (amount !== "Unknown" && review.recipientName) {
      answer.append(el("strong", "command-amount", "Allocate " + amount + " to " + review.recipientName));
    }
  }
  const notice = el("p", "command-note");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  if (command.rows?.length) {
    const choices = command.alternatives?.length;
    const inline = choices ? (choices <= 3 ? command : {
      ...command, rows: [...command.rows.slice(0, 3), ...command.rows.slice(choices)],
    }) : command.rows.length <= 6 ? command : { ...command, rows: command.rows.slice(0, 5) };
    answer.append(comparison(inline, notice));
    if (inline !== command) {
      const table = fullTable("Comparison", feedback => comparison(command, feedback));
      table.dataset.commandComparison = "";
      answer.append(table);
    }
  }
  if (command.trend?.points?.length) answer.append(trend(command.trend, command.currency));
  const assumptions = command.assumptions;
  if (!command.limitations?.length && Number.isSafeInteger(assumptions?.additionalOperatingCents)) {
    answer.append(el("p", "command-note", "Assumes " + money(assumptions.additionalOperatingCents, command.currency)
      + " in additional operating funds." + (assumptions.preservePermissions === true ? " Existing permissions stay the same." : "")));
  }
  for (const note of command.limitations ?? []) answer.append(el("p", "command-note", note));
  for (const warning of command.warnings ?? []) answer.append(el("p", "command-warning", warning));
  if (review) {
    const expiry = observed(review.expiresAt);
    if (expiry) answer.append(el("p", "command-note", "Review expiry · ", expiry));
    answer.append(el("p", "command-note",
      command.disabledReason || "This saved review is read-only. Check the latest terms before allocating funds."));
  }
  if (proposal) {
    const slot = el("div", "command-review-controls", el("p", "command-note",
      command.disabledReason || "This proposal needs a current review on your Mac."));
    answer.append(slot);
    // Only the local review owner can fetch current terms and mount a real confirmation.
    slot.dispatchEvent(new CustomEvent("command-review", {
      bubbles: true, detail: { ...identity(command), container: slot },
    }));
  }
  const date = observed(command.observedAt);
  const scope = command.scope?.kind === "portfolio" ? "All businesses" : command.scopeLabel ?? command.scope?.label;
  if (date || scope) answer.append(el("p", "command-note", scope, scope && date ? " · " : null, date));
  const controls = el("div", "command-actions");
  if (!review && !proposal && command.disabledReason) answer.append(el("p", "command-note", command.disabledReason));
  for (const next of command.next ?? []) {
    const action = next === "View Finance" ? "view_finance" : next;
    if (Object.hasOwn(destinations, action)) controls.append(link(...destinations[action], "command-link"));
    else if (Object.hasOwn(actions, action) && (action !== "retry" || command.state === "failed" && command.retryable === true)) {
      controls.append(intent(actions[action], command, { action }, notice));
    }
  }
  if (controls.childNodes.length) answer.append(controls);
  answer.append(notice);
}
