import { comparisonBar, el } from "./workspace-ui.js";

const list = document.querySelector("#revenue-milestones");
const status = document.querySelector("#revenue-status");
const basis = document.querySelector("#revenue-basis");
const settings = document.querySelector("#revenue-settings");
const form = document.querySelector("#revenue-settings-form");
const fields = form.querySelectorAll("input");
const save = form.querySelector("button");
const saveStatus = document.querySelector("#revenue-save-status");
const dollars = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code", maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const states = {
  waiting: "Not started",
  "insufficient-data": "Not enough data",
  "on-track": "On track",
  behind: "Projected shortfall",
  met: "Goal met",
  missed: "Goal missed",
};
const rows = new Map();
let request = 0;
let editing = false;
let saving = false;

function setStatus(message) {
  if (status.textContent !== message) status.textContent = message;
}

function textElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function amount(value) {
  return value === null ? "Unavailable" : dollars.format(value);
}

function goalBar(collected, target) {
  if (!Number.isFinite(collected) || collected < 0 || !(target > 0)) return null;
  return comparisonBar(collected, Math.max(collected, target), target);
}

function renderMilestone(milestone, waiting, confirmed) {
  let row = rows.get(milestone.id);
  if (!row) {
    const item = document.createElement("li");
    const title = textElement("h3", milestone.label);
    const due = document.createElement("p");
    const state = document.createElement("p");
    const amounts = textElement("strong", "");
    const heading = el("div", "ws-goal-heading", title, amounts);
    const breakdown = el("details", "", textElement("summary", "Forecast details"));
    const forecast = textElement("p", "");
    const byAgent = document.createElement("ul");
    breakdown.append(forecast, byAgent);
    const visual = textElement("div", "");
    item.append(heading, visual, el("div", "ws-goal-context", due, state), breakdown);
    list.append(item);
    row = { due, state, amounts, visual, breakdown, forecast, byAgent, last: "" };
    rows.set(milestone.id, row);
  }
  const due = milestone.deadline === null ? "Starts with your first agent" : `Due ${dates.format(milestone.deadline)} UTC`;
  const values = [milestone.targetAud, milestone.collectedAud, milestone.projectedAud, milestone.gapAud].map(amount);
  const agentLines = milestone.agents.map(agent => `${agent.id}: ${amount(agent.projectedAud)} projected`);
  const snapshot = JSON.stringify([waiting, confirmed, due, milestone.status, values, agentLines]);
  if (snapshot === row.last) return;
  row.last = snapshot;
  row.due.hidden = waiting;
  row.state.hidden = waiting || milestone.status === "insufficient-data";
  row.due.textContent = due;
  row.state.textContent = states[milestone.status];
  row.state.dataset.state = milestone.status;
  row.amounts.textContent = waiting ? `${values[0]} target` : `${values[1]} of ${values[0]}`;
  row.amounts.setAttribute("aria-label", waiting ? `Target ${values[0]}` : `Collected ${values[1]}; target ${values[0]}`);
  const progress = !waiting && confirmed ? goalBar(milestone.collectedAud, milestone.targetAud) : null;
  row.visual.replaceChildren(...(progress ? [progress] : []));
  const knownForecast = milestone.projectedAud !== null || milestone.gapAud !== null;
  row.breakdown.hidden = !knownForecast;
  row.forecast.textContent = `Projected ${values[2]} · Shortfall ${values[3]}`;
  row.byAgent.replaceChildren(...(knownForecast ? agentLines : []).map(line => textElement("li", line)));
}

export async function loadRevenueGoals() {
  if (document.querySelector("#usd-goal-list")) void loadUsdGoals();
  const version = ++request;
  try {
    const response = await fetch("/api/revenue-goals", { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Could not load revenue goals.");
    const data = await response.json();
    if (version !== request) return;
    if (data.startedAt === null) setStatus("Set up your first agent to start the clock.");
    else if (!data.historyComplete) {
      setStatus("Some revenue records could not be read. Complete forecasts are unavailable.");
    } else {
      const unavailable = data.milestones.some(milestone => milestone.status === "insufficient-data");
      setStatus(`Tracking since ${dates.format(data.startedAt)} UTC.${unavailable ? " Forecasts are unavailable for some targets. They need at least three days of history and payments on two different days." : ""}`);
    }
    for (const milestone of data.milestones) renderMilestone(milestone, data.startedAt === null && milestone.deadline === null, data.historyComplete);
    if (!editing && !saving) for (const field of fields) field.value = data.targets[field.name];
    list.hidden = basis.hidden = settings.hidden = false;
  } catch {
    if (version !== request) return;
    setStatus("Revenue goals could not refresh. The dashboard will retry.");
    if (!rows.size) list.hidden = basis.hidden = true;
  }
}

let usdRequest = 0;
let usdStarting = false;
const usdForm = document.querySelector("#usd-goal-start");
const usdMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", currencyDisplay: "code" });
const usdAmount = cents => usdMoney.format(cents / 100);

async function loadUsdGoals(start = false) {
  if (usdStarting && !start) return;
  const version = ++usdRequest;
  const notice = document.querySelector("#usd-goal-status");
  const pipeline = document.querySelector("#usd-goal-pipeline");
  try {
    const response = await fetch("/api/usd-revenue-goals", start ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmStart: true }),
      signal: AbortSignal.timeout(8000),
    } : { signal: AbortSignal.timeout(8000) });
    const data = await response.json();
    if (version !== usdRequest) return;
    if (!response.ok) throw new Error(data.error);
    notice.textContent = data.startedAt === null ? "The clock has not started." :
      data.expansionPaused ? "Expansion and new discretionary purchases are paused. Paid work can continue." :
        `Tracking since ${dates.format(data.startedAt)} UTC. These deadlines cannot be edited.`;
    usdForm.hidden = data.startedAt !== null;
    document.querySelector("#usd-goal-list").replaceChildren(...data.milestones.map(goal => {
      const item = textElement("li", "");
      const name = { waiting: "Not started", open: "Open", met: "Met", missed: "Missed", unverified: "Cannot verify" };
      const amount = textElement("strong", goal.collectedCents === null
        ? `${usdAmount(goal.cents)} target`
        : `${usdAmount(goal.collectedCents)} of ${usdAmount(goal.cents)}`);
      amount.setAttribute("aria-label", goal.collectedCents === null ? `Target ${usdAmount(goal.cents)}` :
        `Confirmed by cutoff ${usdAmount(goal.collectedCents)}; target ${usdAmount(goal.cents)}`);
      item.append(el("div", "ws-goal-heading", textElement("h4", goal.label), amount));
      if (goal.collectedCents !== null) {
        const progress = goalBar(goal.collectedCents, goal.cents);
        if (progress) item.append(progress);
        const details = el("details", "", textElement("summary", "Goal details"),
          textElement("p", `Confirmed by cutoff ${usdAmount(goal.collectedCents)}. Shortfall ${usdAmount(goal.gapCents)}.`));
        if (goal.correctedCents !== goal.collectedCents) {
          details.append(textElement("p", `After later confirmations and adjustments ${usdAmount(goal.correctedCents)}.`));
        }
        if (goal.ordersAtExamplePrice > 0) {
          const count = goal.ordersAtExamplePrice;
          details.append(textElement("p", `${count} more paid ${count === 1 ? "audit" : "audits"} at USD $299 would close the gap.`));
        }
        item.append(details);
      }
      const deadline = goal.dueAt === null ? name[goal.status] :
        `${name[goal.status]} · ${new Date(goal.dueAt).toISOString().replace("T", " ").slice(0, 16)} UTC`;
      if (goal.dueAt !== null || goal.status !== "waiting") item.insertBefore(textElement("p", deadline), item.querySelector("details"));
      return item;
    }));
    const p = data.pipeline;
    if (!p) pipeline.textContent = "";
    else {
      const next = p.paymentIssues ? "Review payment issues first." : p.awaitingDelivery ? "Deliver the verified reports for paid orders." :
        p.awaitingPayment ? "Check orders waiting for payment." : "Waiting for buyers with eligible orders.";
      pipeline.textContent = `${next} ${p.awaitingPayment} unpaid audit quotes (${usdAmount(p.awaitingPaymentCents)} quoted, not collected) · ` +
        `${p.awaitingDelivery} waiting for delivery · ${p.delivered} delivered · ${p.paidRepeats} paid repeats.`;
    }
  } catch {
    if (version === usdRequest) notice.textContent = "Could not check USD goals. Refresh to confirm their state.";
  }
}

usdForm?.addEventListener("submit", async event => {
  event.preventDefault();
  if (usdStarting) return;
  usdStarting = true;
  const control = usdForm.querySelector("button");
  control.disabled = true;
  try {
    await loadUsdGoals(true);
  } finally {
    control.disabled = usdStarting = false;
  }
});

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
