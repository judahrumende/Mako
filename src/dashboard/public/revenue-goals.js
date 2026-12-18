import { comparisonBar, el } from "./workspace-ui.js";
import { action, disclosure, grow, label, meta, row } from "./workspace-library.js";

const list = document.querySelector("#revenue-milestones");
const status = document.querySelector("#revenue-status");
const basis = document.querySelector("#revenue-basis");
const settings = document.querySelector("#revenue-settings");
const form = document.querySelector("#revenue-settings-form");
const fields = form.querySelectorAll("input");
const save = form.querySelector("button");
const saveStatus = document.querySelector("#revenue-save-status");
const dollars = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" });
const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const states = {
  waiting: "Not started",
  "insufficient-data": "Not enough data",
  "on-track": "On track",
  behind: "Projected shortfall",
  met: "Goal met",
  missed: "Goal missed",
};
const amount = value => Number.isFinite(value) ? dollars.format(value) : "Unavailable";
const cents = value => Number.isFinite(value) ? amount(value / 100) : "Unavailable";
const detail = el("section", "goal-detail ar-stack");
detail.id = "goal-detail";
detail.hidden = true;
detail.setAttribute("aria-live", "polite");
list.after(detail);
const ambition = el("section", "goal-detail ar-stack");
ambition.hidden = true;
list.parentElement.append(ambition);

function showAmbition(gap) {
  if (!gap) return;
  const metric = (name, value) => el("div", "", meta(name), el("strong", "", value));
  const values = el("div", "goal-values",
    metric("Verified paid and accepted", cents(gap.verifiedCents)),
    metric("Remaining target", cents(gap.remainingCents)),
    metric("Required per day", cents(gap.requiredCentsPerDay)),
    metric("Observed pace scenario", cents(gap.forecastCents)));
  const pipeline = gap.pipeline
    ? `${gap.pipeline.offers} current permissioned offers · ${cents(gap.pipeline.quotedCents)} quoted`
    : "Pipeline evidence unavailable";
  const scenarios = el("details", "", el("summary", "", "Sales volume scenarios"),
    ...gap.scenarios.map(s => el("p", "finance-muted",
      `${cents(s.priceCents)} per order · ${s.orders.toLocaleString()} orders · ${s.opportunitiesAtAssumedTwoPercent.toLocaleString()} opportunities at an assumed 2% conversion`)));
  ambition.replaceChildren(el("h3", "", "Ambitious first-month revenue target"),
    el("p", "", `${cents(gap.targetCents)} · ${gap.status}${gap.deadline ? ` · Due ${dates.format(gap.deadline)} UTC` : ""}`),
    el("p", "", gap.feasibility), values,
    el("p", "finance-muted", pipeline),
    el("p", "finance-muted", `Host dispatch slots: ${gap.hostSlots}. ${gap.hostReason ?? ""} ` +
      (gap.observedOrdersPerDay === null ? "Delivery rate is unverified." :
        `Observed accepted orders per day: ${gap.observedOrdersPerDay.toFixed(2)}.`) +
      (gap.requiredOrdersPerDayAt299 === null ? "" :
        ` Required at AUD 299: ${gap.requiredOrdersPerDayAt299.toFixed(2)} orders per day.`)),
    el("p", "", gap.recommendation), el("p", "finance-muted", gap.uncertainty), scenarios);
  ambition.hidden = false;
}
let selectedId = new URLSearchParams(location.search).get("goal");
let signature;
let request = 0;
let editing = false;
let saving = false;

function showGoal(goal, complete) {
  const { targetAud, collectedAud, projectedAud, gapAud, deadline } = goal;
  const waiting = deadline === null;
  const confirmed = complete && Number.isFinite(collectedAud);
  const heading = row(grow(label(`${goal.label} · ${amount(targetAud)} target`),
    meta(waiting ? "Starts with your first agent" : `Due ${dates.format(deadline)} UTC`)),
    waiting ? null : meta(complete ? states[goal.status] : "Incomplete records"),
    action("Edit target", () => {
      settings.open = true;
      form.elements.namedItem(goal.id).focus();
    }, "secondary", "sliders-horizontal"));
  if (waiting) {
    detail.replaceChildren(heading);
    return;
  }
  const metric = (name, value) => el("div", "", meta(name), el("strong", "", value));
  const values = el("div", "goal-values",
    metric("Confirmed receipts", amount(collectedAud)),
    metric("Remaining to target", confirmed ? amount(Math.max(0, targetAud - collectedAud)) : "Unavailable"),
    metric("Forecast", amount(projectedAud)));
  const body = [heading];
  if (confirmed && collectedAud >= 0 && targetAud > 0) {
    body.push(comparisonBar(collectedAud, Math.max(collectedAud, targetAud), targetAud));
  }
  body.push(values);
  if (projectedAud !== null || gapAud !== null) {
    const breakdown = disclosure("Forecast details", meta(`Projected shortfall: ${amount(gapAud)}`),
      ...goal.agents.map(agent => meta(`${agent.id}: ${amount(agent.projectedAud)} projected`)));
    breakdown.open = detail.querySelector("details")?.open ?? false;
    body.push(breakdown);
  }
  detail.replaceChildren(...body);
}

function renderTimeline({ milestones, historyComplete }) {
  const next = JSON.stringify([milestones, historyComplete]);
  if (signature === next) return;
  const focused = list.contains(document.activeElement);
  const detailFocus = detail.contains(document.activeElement) ? document.activeElement.tagName : null;
  const buttons = milestones.map((goal, index) => {
    const button = action("", () => select(index), "milestone");
    button.append(label(goal.label), meta(amount(goal.targetAud)));
    button.setAttribute("aria-controls", detail.id);
    button.addEventListener("keydown", event => {
      const position = {
        ArrowLeft: index - 1, ArrowUp: index - 1,
        ArrowRight: index + 1, ArrowDown: index + 1,
        Home: 0, End: milestones.length - 1,
      }[event.key];
      if (position === undefined) return;
      event.preventDefault();
      if (buttons[position]) {
        select(position);
        buttons[position].focus();
      }
    });
    return button;
  });
  function select(index) {
    selectedId = milestones[index].id;
    buttons.forEach((button, i) => {
      button.tabIndex = i === index ? 0 : -1;
      button.setAttribute("aria-pressed", String(i === index));
    });
    showGoal(milestones[index], historyComplete);
  }
  list.replaceChildren(...buttons.map(button => el("li", "", button)));
  const saved = milestones.findIndex(goal => goal.id === selectedId);
  const upcoming = milestones.findIndex(goal => !["met", "missed"].includes(goal.status));
  const index = saved >= 0 ? saved : upcoming >= 0 ? upcoming : milestones.length - 1;
  select(index);
  if (focused || detailFocus) {
    const target = detailFocus && detail.querySelector(detailFocus);
    (target || buttons[index]).focus({ preventScroll: true });
  }
  signature = next;
}

export async function loadRevenueGoals() {
  const version = ++request;
  try {
    const response = await fetch("/api/revenue-goals", { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Could not load revenue goals.");
    const data = await response.json();
    if (version !== request) return;
    if (!data.milestones.length) throw new Error("Missing goals");
    renderTimeline(data);
    showAmbition(data.ambition);
    const message = data.startedAt === null ? "Set up your first agent to start the clock."
      : !data.historyComplete ? "Some revenue records could not be read. Complete forecasts are unavailable."
      : `Tracking since ${dates.format(data.startedAt)} UTC.` +
        (data.milestones.some(goal => goal.status === "insufficient-data")
          ? " Forecasts need at least three days of history and payments on two different days." : "");
    if (status.textContent !== message) status.textContent = message;
    if (!editing && !saving) for (const field of fields) field.value = data.targets[field.name];
    list.hidden = detail.hidden = basis.hidden = settings.hidden = false;
  } catch {
    if (version !== request) return;
    status.textContent = signature ? "Showing last confirmed goals. Refresh to try again." : "Could not load goals. Refresh to try again.";
  }
}

function showSaveStatus(message, state) {
  if (saveStatus.textContent === message) return;
  saveStatus.dataset.state = state;
  saveStatus.textContent = message;
}

form.addEventListener("input", () => {
  editing = true;
  showSaveStatus("Unsaved changes.", "draft");
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (saving) return;
  saving = true;
  ++request;
  const targets = Object.fromEntries([...fields].map(field => [field.name, field.valueAsNumber]));
  const controls = form.querySelector("fieldset");
  save.disabled = controls.disabled = true;
  showSaveStatus("Saving targets…", "busy");
  try {
    const response = await fetch("/api/revenue-goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(targets),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const { error } = await response.json();
      showSaveStatus(error, "error");
      return;
    }
    editing = false;
    showSaveStatus("Targets saved.", "success");
  } catch {
    showSaveStatus("Save could not be confirmed. Reload to check your targets or save them again.", "error");
  } finally {
    saving = false;
    save.disabled = controls.disabled = false;
    if (!editing) void loadRevenueGoals();
  }
});
