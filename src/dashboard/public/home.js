import { fixNotice, setupNotice } from "./fix-guide.js";
import { loadRevenueGoals } from "./revenue-goals.js";

const $ = (selector) => document.querySelector(selector);
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const calendarMonthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const amount = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 9 });
const WORKSPACE_SIZE = 5;
const today = new Date();
let visibleMonth = new Date(today.getFullYear(), today.getMonth(), 1);
let officePage = 0;
let officeDirection = 1;
let officeAgents = [];
let fleetRequest = 0;
let renderedFleet;
let lastFleetUpdate;
const taskCard = $("#office-task");
let taskAgent;
let taskRequest = 0;
let savingTask = false;
const uncertainTaskSaves = new Map();
const statusLabels = {
  running: "Running",
  paused: "Paused",
  queued: "Queued",
  idle: "Idle",
  unavailable: "Unavailable",
};
function officeState(agent) {
  return agent.state === "running" && agent.fresh !== true ? "unavailable" : agent.state;
}
function officeStatus(agent) {
  return agent.state === "running" && agent.fresh !== true ? "Execution unconfirmed" : statusLabels[agent.state] ?? statusLabels.unavailable;
}
const providerLabels = {
  openrouter: "OpenRouter",
  openai: "OpenAI API",
  chatgpt: "ChatGPT plan",
};
const sidebar = $("#agent-sidebar");
const launcher = $("#open-sidebar");
const closeSidebar = $("#close-sidebar");
const officePager = $("#office-pages");
const previousOffice = $("#workspace-prev");
const nextOffice = $("#workspace-next");
const narrow = matchMedia("(max-width: 960px)");

function agentUrl(id) {
  return `/agents?${new URLSearchParams({ agent: id })}`;
}

function taskElement(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function taskButton(label, action, type = "button") {
  const button = taskElement("button", label, "button");
  button.type = type;
  if (action) button.addEventListener("click", action);
  return button;
}

function taskForm(label, buttonLabel, type, action) {
  const form = taskElement("form", "", "office-task-form");
  const field = taskElement("label", label);
  const input = taskElement("input");
  input.type = type;
  input.required = true;
  input.autocomplete = "off";
  if (type === "password") input.maxLength = 4096;
  else {
    input.inputMode = "decimal";
    input.pattern = "[0-9]{1,4}(\\.[0-9]{1,9})?";
  }
  field.append(input);
  form.append(field, taskButton(buttonLabel, null, "submit"));
  form.addEventListener("submit", event => {
    event.preventDefault();
    action(input.value.trim());
  });
  return form;
}

function paintOfficeSave(message) {
  const unresolved = taskAgent && uncertainTaskSaves.has(taskAgent.id);
  $("#office-task-save").hidden = !unresolved;
  $("#office-task-save-status").textContent = unresolved
    ? message ?? "Couldn’t confirm the save. Check its status before trying again." : "";
  for (const control of $("#office-task-items").querySelectorAll("button, input")) control.disabled = !!unresolved || savingTask;
}

async function checkOfficeSave() {
  const id = taskAgent.id;
  const pending = uncertainTaskSaves.get(id);
  if (!pending) return;
  const button = $("#office-task-check");
  button.disabled = true;
  const params = new URLSearchParams(pending);
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(id)}/office-save?${params}`,
      { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error();
    const { status } = await response.json();
    if (status === "saved" || status === "pending") uncertainTaskSaves.delete(id);
    if (taskAgent?.id !== id) return;
    if (status === "saved") {
      await loadOfficeTasks();
      if (taskAgent?.id !== id) return;
      paintOfficeSave();
      $("#office-task-status").textContent = "Save confirmed.";
      void loadHome();
      $("#office-task-close").focus();
    } else if (status === "pending") {
      paintOfficeSave();
      $("#office-task-status").textContent = "The change isn’t saved yet. You can submit it manually.";
      $("#office-task-items").querySelector("button, input")?.focus();
    } else paintOfficeSave("The save is still unconfirmed. Check again or open this agent.");
  } catch {
    if (taskAgent?.id === id) paintOfficeSave("Couldn’t check the save. Try again when Archipelago is back.");
  } finally {
    button.disabled = false;
  }
}
$("#office-task-check").addEventListener("click", checkOfficeSave);

async function resolveTask(action, body) {
  if (savingTask || !taskAgent || uncertainTaskSaves.has(taskAgent.id)) return;
  const id = taskAgent.id;
  savingTask = true;
  paintOfficeSave();
  const close = $("#office-task-close");
  const status = $("#office-task-status");
  close.disabled = true;
  status.textContent = "Saving…";
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(id)}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (response.status >= 500) throw new Error();
    if (!response.ok) status.textContent = result.error ?? "Could not save.";
    else {
      await loadOfficeTasks();
      void loadHome();
    }
  } catch {
    uncertainTaskSaves.set(id, { action, target: body.jobId ?? body.attemptId, expected: body.state ?? body.costNanos });
    status.textContent = "";
  } finally {
    savingTask = false;
    close.disabled = false;
    paintOfficeSave();
    if (uncertainTaskSaves.has(id)) $("#office-task-check").focus();
  }
}

async function loadOfficeTasks() {
  const request = ++taskRequest;
  const list = $("#office-task-items");
  const status = $("#office-task-status");
  const retry = $("#office-task-retry");
  const retryFocused = document.activeElement === retry;
  retry.hidden = true;
  status.textContent = "Loading tasks…";
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(taskAgent.id)}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Could not load tasks.");
    const agent = await response.json();
    if (request !== taskRequest) return;
    const reviewInputs = new Map([...list.querySelectorAll("[data-attempt]")].map(input => [input.dataset.attempt, input.value]));
    const items = [];
    for (const job of agent.reviews) {
      const item = taskElement("section", "", "office-task-item");
      item.append(taskElement("h3", "Review job"), taskElement("p", job.prompt));
      if (job.error) item.append(fixNotice({ error: job.error, agent, onFixed: loadOfficeTasks }));
      const buttons = taskElement("div", "", "agent-action");
      for (const [state, label] of [["succeeded", "Mark complete"], ["failed", "Mark failed"]]) {
        buttons.append(taskButton(label, () => resolveTask("review", { jobId: job.id, state })));
      }
      item.append(buttons);
      items.push(item);
    }
    for (const usage of agent.usageReviews) {
      const item = taskElement("section", "", "office-task-item");
      item.append(taskElement("h3", `Confirm ${providerLabels[usage.provider] ?? usage.provider} charge`),
        taskForm("Charge in USD", "Save charge", "text", value => {
          const [whole, fraction = ""] = value.split(".");
          const costNanos = Number(whole) * 1_000_000_000 + Number(fraction.padEnd(9, "0"));
          void resolveTask("reconcile", { attemptId: usage.attemptId, costNanos });
        }));
      const input = item.querySelector("input");
      input.dataset.attempt = usage.attemptId;
      input.value = reviewInputs.get(usage.attemptId) ?? "";
      items.push(item);
    }
    if (agent.missingPrimaryKey) {
      const item = taskElement("section", "", "office-task-item");
      item.append(fixNotice({ missingProvider: agent.missingPrimaryKey, agent, onFixed: async () => {
        await loadHome();
        await loadOfficeTasks();
      } }));
      items.push(item);
    }
    list.replaceChildren(...items);
    paintOfficeSave();
    status.textContent = items.length ? "" : "All caught up";
    if (retryFocused && (document.activeElement === document.body || document.activeElement === retry)) {
      (list.querySelector("button:not(:disabled), input:not(:disabled)") ?? $("#office-task-close")).focus();
    }
  } catch {
    if (request === taskRequest) {
      status.textContent = "Could not load tasks";
      retry.hidden = false;
      if (retryFocused && (document.activeElement === document.body || document.activeElement === retry)) retry.focus();
    }
  }
}

$("#office-task-retry").addEventListener("click", loadOfficeTasks);

function openOfficeTasks(agent) {
  taskAgent = agent;
  $("#office-task-title").textContent = agent.name;
  $("#office-task-agent").href = agentUrl(agent.id);
  $("#office-task-items").replaceChildren();
  $("#office-task-status").textContent = "Loading tasks…";
  paintOfficeSave();
  taskCard.showModal();
  void loadOfficeTasks();
}

$("#office-task-close").addEventListener("click", () => taskCard.close());
taskCard.addEventListener("cancel", event => {
  if (savingTask) event.preventDefault();
});
taskCard.addEventListener("close", () => {
  ++taskRequest;
  const trigger = [...$("#workspace-agents").querySelectorAll("a")].find(link => link.dataset.agentId === taskAgent?.id);
  trigger?.focus({ preventScroll: true });
  taskAgent = undefined;
});

function agentRow(agent) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.className = "agent-row";
  link.href = agentUrl(agent.id);

  const identity = document.createElement("span");
  identity.className = "agent-identity";
  const name = document.createElement("strong");
  name.className = "agent-name";
  name.textContent = agent.name;
  const id = document.createElement("span");
  id.className = "agent-focus";
  id.textContent = agent.id;
  identity.append(name, id);

  const status = document.createElement("span");
  status.className = "state-pill";
  status.dataset.state = officeState(agent);
  status.textContent = officeStatus(agent);

  const providers = document.createElement("span");
  providers.className = "agent-providers";
  providers.textContent = agent.providerChain.map(provider => providerLabels[provider] ?? provider).join(" · ") || "Provider setup needed";

  const usage = document.createElement("span");
  usage.className = "agent-usage";
  const usageLabel = document.createElement("span");
  usageLabel.className = "finance-muted";
  usageLabel.textContent = "Tokens this month";
  const usageValue = document.createElement("strong");
  usageValue.textContent = number.format(agent.monthTokens);
  usage.append(usageLabel, usageValue);

  const detail = document.createElement("span");
  detail.className = "agent-next";
  if (agent.usageReviewCount > 0) {
    detail.textContent = "Usage needs review";
    detail.classList.add("attention-text");
  } else if (agent.nextJobAt) {
    detail.textContent = `Next job ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(agent.nextJobAt))}`;
  } else if (agent.lastJobState) {
    detail.textContent = `Last job ${agent.lastJobState.replaceAll("_", " ")}`;
  } else {
    detail.textContent = "No jobs queued";
  }

  link.append(identity, status, providers, usage, detail);
  item.append(link);
  return item;
}

function sidebarRow(agent) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.href = agentUrl(agent.id);

  const dot = document.createElement("span");
  dot.className = "earnings-dot";
  dot.dataset.earnings = agent.earnings;
  dot.setAttribute("aria-hidden", "true");

  const identity = document.createElement("span");
  const name = document.createElement("strong");
  name.textContent = agent.name;
  const status = document.createElement("small");
  status.textContent = {
    earning: "Earnings recorded",
    "not-earning": "No earnings recorded",
    unavailable: "Earnings unavailable",
  }[agent.earnings] ?? "Earnings unavailable";
  identity.append(name, status);
  link.append(dot, identity);
  item.append(link);
  return item;
}

function officeAgent(agent) {
  const item = document.createElement("li");
  item.className = "cloud-agent";
  item.dataset.state = officeState(agent);
  const needsAttention = agent.attentionCount > 0;
  item.toggleAttribute("data-attention", needsAttention);

  const link = document.createElement("a");
  link.className = "office-agent-link";
  link.href = agentUrl(agent.id);
  link.dataset.agentId = agent.id;
  link.setAttribute("aria-label", needsAttention ? `${agent.name}, needs attention. Review tasks`
    : `${agent.name}, ${officeStatus(agent)}. Open agent`);
  if (needsAttention) {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openOfficeTasks(agent);
    });
  }

  const tag = document.createElement("span");
  tag.className = "office-name-tag";
  const name = document.createElement("strong");
  name.textContent = agent.name;
  const state = document.createElement("span");
  state.className = "office-state";
  state.textContent = needsAttention ? "Needs attention" : officeStatus(agent);
  tag.append(name, state);

  const svgNamespace = "http://www.w3.org/2000/svg";
  const figure = document.createElementNS(svgNamespace, "svg");
  figure.classList.add("office-figure");
  figure.setAttribute("viewBox", "0 0 24 35");
  figure.setAttribute("aria-hidden", "true");
  const sprite = document.createElementNS(svgNamespace, "use");
  let appearance = 0;
  for (const character of agent.id) appearance = (appearance * 31 + character.codePointAt(0)) % 5;
  sprite.setAttribute("href", `#office-agent-${appearance}`);
  figure.append(sprite);
  link.append(tag, figure);
  if (needsAttention) {
    const mark = taskElement("span", "!", "office-attention-mark");
    mark.setAttribute("aria-hidden", "true");
    link.append(mark);
  }
  item.append(link);
  return item;
}

function renderOffice(agents, pagerOrigin = document.activeElement) {
  const wasPaging = officePager.contains(pagerOrigin);
  const pageCount = Math.ceil(agents.length / WORKSPACE_SIZE);
  officePage = Math.min(officePage, Math.max(0, pageCount - 1));
  const displayedAgents = agents.slice(officePage * WORKSPACE_SIZE, officePage * WORKSPACE_SIZE + WORKSPACE_SIZE);
  const scene = $("#workspace-scene");
  scene.dataset.direction = officeDirection > 0 ? "next" : "previous";
  $("#workspace-agents").replaceChildren(...displayedAgents.map(officeAgent));
  $("#office-empty").hidden = agents.length > 0;
  officePager.hidden = pageCount <= 1;
  previousOffice.hidden = officePage === 0;
  nextOffice.hidden = officePage >= pageCount - 1;
  $("#workspace-page-status").textContent = pageCount > 1 ? `Office ${officePage + 1} of ${pageCount}` : "";
  if (wasPaging && (officePager.hidden || pagerOrigin.hidden)) {
    const target = officePager.hidden
      ? $("#workspace-agents a") ?? $("#office-empty [data-action=setup]")
      : previousOffice.hidden ? nextOffice : previousOffice;
    target.focus({ preventScroll: true });
  }
}

function moveOfficePage(offset, control) {
  officeDirection = offset;
  officePage += offset;
  renderOffice(officeAgents, control);
}

function openSidebar() {
  if (narrow.matches) sidebar.showModal();
  else sidebar.show();
  launcher.setAttribute("aria-expanded", "true");
  closeSidebar.focus({ preventScroll: true });
}

function renderFinances({ grossCents, netCents, spentCents, paidCount }) {
  const format = value => `A$${amount.format(value / 100)}`;
  $("#earnings-amount").textContent = grossCents === null ? "—" : format(grossCents);
  $("#profit-amount").textContent = netCents === null ? "—" : format(netCents);
  $("#earnings-caption").textContent = paidCount === null ? "Ledger unavailable"
    : paidCount === 0 ? "No confirmed bank deposits"
      : `${number.format(paidCount)} paid ${paidCount === 1 ? "invoice" : "invoices"}`;
  $("#profit-caption").textContent = spentCents === null ? "Totals unavailable"
    : `${format(spentCents)} in recorded purchases. Excludes model-provider bills.`;
}

function renderFleet({ agents, totals, finances }) {
  $("#first-audit").hidden = agents.length > 0;
  const agentRows = agents.map(agentRow);
  const sidebarRows = agents.map(sidebarRow);
  const officeChanged = agents.length !== officeAgents.length || agents.some((agent, index) => {
    const previous = officeAgents[index];
    return agent.id !== previous.id || agent.name !== previous.name || agent.state !== previous.state || agent.fresh !== previous.fresh ||
      (agent.attentionCount > 0) !== (previous.attentionCount > 0);
  });
  officeAgents = agents;
  if (officeChanged || !renderedFleet) renderOffice(agents);
  $("#total-agents").textContent = number.format(totals.count);
  $("#total-running").textContent = number.format(totals.running);
  $("#total-queued").textContent = number.format(totals.queued);
  $("#total-tokens").textContent = number.format(totals.monthTokens);
  $("#agent-count").textContent = `${number.format(agents.length)} ${agents.length === 1 ? "agent" : "agents"}`;
  $("#agent-list").replaceChildren(...agentRows);
  $("#empty-state").hidden = agents.length > 0;
  $("#agent-list").hidden = agents.length === 0;
  $("#sidebar-agents").replaceChildren(...sidebarRows);
  renderFinances(finances);
}

function renderFinanceCalendar() {
  const first = visibleMonth;
  const mondayOffset = (first.getDay() + 6) % 7;
  const days = $("#finance-calendar-days");
  $("#finance-month").textContent = calendarMonthLabel.format(first);
  days.replaceChildren(...Array.from({ length: 42 }, (_, index) => {
    const date = new Date(first);
    date.setDate(index - mondayOffset + 1);
    const cell = document.createElement("span");
    cell.className = "finance-calendar-day";
    cell.textContent = String(date.getDate());
    if (date.getMonth() !== first.getMonth()) cell.classList.add("outside");
    else if (date.toDateString() === today.toDateString()) cell.classList.add("today");
    return cell;
  }));
}

function moveMonth(offset) {
  visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + offset, 1);
  renderFinanceCalendar();
}

async function loadHome() {
  const status = $("#portfolio-status");
  const connection = $("#office-connection");
  const freshness = $("#fleet-freshness");
  const drawerStatus = $("#sidebar-status");
  const request = ++fleetRequest;
  try {
    const response = await fetch("/api/agents", {
      cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Fleet request failed.");
    const fleet = await response.json();
    if (request !== fleetRequest) return;
    const snapshot = JSON.stringify(fleet);
    if (snapshot !== renderedFleet) {
      const focusedLink = document.activeElement.closest("#workspace-agents a, #agent-list a, #sidebar-agents a");
      const href = focusedLink?.href;
      const list = focusedLink?.closest("ul");
      const fallback = list?.id === "sidebar-agents" ? closeSidebar
        : list?.id === "agent-list" ? $("#directory-create") : null;
      const linkIndex = fallback ? [...list.querySelectorAll("a")].indexOf(focusedLink) : -1;
      renderFleet(fleet);
      renderedFleet = snapshot;
      if (list && !focusedLink.isConnected) {
        const links = [...list.querySelectorAll("a")];
        const replacement = links.find(link => link.href === href)
          ?? (linkIndex >= 0 ? links[Math.min(linkIndex, links.length - 1)] ?? fallback : null);
        replacement?.focus({ preventScroll: true });
      }
    }
    lastFleetUpdate = Date.now();
    connection.hidden = freshness.hidden = true;
    drawerStatus.textContent = fleet.agents.length ? "" : "No agents yet";
    const wasHidden = $("#portfolio-content").hidden;
    $("#portfolio-content").hidden = false;
    status.hidden = true;
    if (wasHidden) {
      const destination = document.getElementById(location.hash.slice(1));
      if (destination?.closest("#portfolio-content")) destination.scrollIntoView();
    }
    void loadRevenueGoals();
    return true;
  } catch {
    if (request !== fleetRequest) return false;
    if (!drawerStatus.firstElementChild) {
      drawerStatus.replaceChildren(setupNotice({
        code: "fleet-connection", onCheck: checkDashboard,
        onComplete: () => closeSidebar.focus({ preventScroll: true }),
      }));
    }
    if (lastFleetUpdate !== undefined) {
      const minutes = Math.max(0, Math.floor((Date.now() - lastFleetUpdate) / 60_000));
      const age = minutes === 0 ? "less than a minute ago" : `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
      const message = `Showing older dashboard data. Last updated ${age}.`;
      if (freshness.textContent !== message) freshness.textContent = message;
      freshness.hidden = false;
      if (!connection.firstChild) connection.append(setupNotice({ code: "connection", onCheck: checkDashboard }));
      connection.hidden = false;
      return false;
    }
    if (!status.querySelector(".fix-notice")) {
      status.replaceChildren(setupNotice({ code: "fleet-connection", onCheck: checkDashboard }));
    }
    return false;
  }
}

async function checkDashboard() {
  if (!await loadHome()) throw new Error("Still can’t connect. Check the launcher, then try again.");
}

launcher.addEventListener("click", () => {
  if (sidebar.open) sidebar.close();
  else openSidebar();
});
closeSidebar.addEventListener("click", () => sidebar.close());
narrow.addEventListener("change", () => {
  if (sidebar.open) {
    sidebar.close();
    openSidebar();
  }
});
sidebar.addEventListener("close", () => {
  if (sidebar.open) return;
  launcher.setAttribute("aria-expanded", "false");
  launcher.focus({ preventScroll: true });
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !event.defaultPrevented && sidebar.open && !narrow.matches &&
      !document.querySelector("dialog:modal")) sidebar.close();
});
$("#finance-prev").addEventListener("click", () => moveMonth(-1));
$("#finance-next").addEventListener("click", () => moveMonth(1));
const homeTab = $('.top-nav [href="/"]');
const agentsTab = $('.top-nav [href="#agents"]');
const goalsTab = $('.top-nav [href="#revenue-goals"]');
function updateCurrentTab() {
  const current = [agentsTab, goalsTab].find(tab => tab.hash === location.hash) ?? homeTab;
  for (const tab of [homeTab, agentsTab, goalsTab]) tab.removeAttribute("aria-current");
  current.setAttribute("aria-current", current === homeTab ? "page" : "location");
}
window.addEventListener("hashchange", updateCurrentTab);
updateCurrentTab();
previousOffice.addEventListener("click", () => moveOfficePage(-1, previousOffice));
nextOffice.addEventListener("click", () => moveOfficePage(1, nextOffice));
renderFinanceCalendar();
async function keepFleetCurrent() {
  if (!document.hidden) await loadHome();
  window.setTimeout(keepFleetCurrent, 5000);
}
void keepFleetCurrent();
