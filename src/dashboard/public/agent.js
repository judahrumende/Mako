import { agentIdFromLocation } from "./workspace-agent-id.js";
import { action, meta, stack } from "./workspace-library.js";
import { jobPath, jobStatus, jobTime, proposalPath } from "./workspace-ui.js";
import { executionPresentation } from "./workspace-run-activity.js";
import { copyJob, downloadJob, renderJobDraft, workerProposal } from "./job-export.js";
import { fixNotice, readDashboardAction, setupNotice } from "./fix-guide.js";

const $ = (selector) => document.querySelector(selector);
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const stateLabels = { running: "Running", paused: "Paused", queued: "Queued", idle: "Idle", unavailable: "Unavailable" };
const providerLabels = { openrouter: "OpenRouter", openai: "OpenAI API", chatgpt: "ChatGPT plan" };
const billingLinks = {
  openrouter: "https://openrouter.ai/settings/credits",
  openai: "https://platform.openai.com/usage",
  chatgpt: "https://chatgpt.com/settings/usage",
};
const id = agentIdFromLocation();
const api = `/api/agents/${encodeURIComponent(id ?? "")}`;
let workspacePath = ".";
let workspaceRequest = 0;
const quickDialog = $("#quick-dialog");
const quickInput = $("#quick-value");
const quickSubmit = $("#quick-submit");
const quickStatus = $("#quick-status");
const quickClose = $("#quick-close");
let submitQuickAction;

function openQuickInput({ title, hint, label, submit, type, required, value = "", maxLength = 4096, inputMode = "", action }) {
  $("#quick-title").textContent = title;
  $("#quick-hint").textContent = hint;
  $("#quick-label").textContent = label;
  quickSubmit.textContent = submit;
  quickInput.type = type;
  quickInput.inputMode = inputMode;
  quickInput.min = type === "number" ? "0" : "";
  quickInput.maxLength = maxLength;
  quickInput.required = required;
  quickInput.value = value;
  quickStatus.textContent = "";
  submitQuickAction = action;
  quickDialog.showModal();
}

$("#quick-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (quickSubmit.disabled || !submitQuickAction) return;
  quickSubmit.disabled = true;
  quickClose.disabled = true;
  quickStatus.textContent = "Working…";
  try {
    quickStatus.textContent = await submitQuickAction(quickInput);
  } catch (error) {
    quickStatus.textContent = error.message;
  } finally {
    quickSubmit.disabled = false;
    quickClose.disabled = false;
  }
});
quickClose.addEventListener("click", () => quickDialog.close());
quickDialog.addEventListener("cancel", event => {
  if (quickSubmit.disabled) event.preventDefault();
});
quickDialog.addEventListener("close", () => {
  if (quickDialog.open) return;
  quickInput.value = "";
  submitQuickAction = undefined;
});

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action) {
  const node = element("button", text, "button");
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

async function operation(action, body) {
  const signal = action === "test-key" ? AbortSignal.timeout(12000) : undefined;
  try {
    const { response, result } = await readDashboardAction(`${api}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    }, action);
    if (!response.ok) throw new Error(result.error ?? "This action failed.");
    return result;
  } catch (error) {
    if (signal?.aborted) throw new Error("The key test timed out. Check that Archipelago is running, then try again.");
    throw error;
  }
}

async function browse(path, preview = false, { trigger, returnPath } = {}) {
  const hadFocus = trigger && document.activeElement === trigger;
  const shouldMoveFocus = () => hadFocus && (document.activeElement === trigger
    || (!trigger.isConnected && document.activeElement === document.body));
  const status = $("#workspace-status");
  const contents = $("#workspace-preview");
  const browser = $("#workspace-browser");
  const filename = $("#workspace-filename");
  const selection = $("#workspace-selection");
  const request = ++workspaceRequest;
  const query = new URLSearchParams({ path });
  if (preview) query.set("preview", "1");
  status.textContent = preview ? "Opening file…" : "Loading files…";
  status.hidden = false;
  try {
    const response = await fetch(`${api}/workspace?${query}`, {
      cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (request !== workspaceRequest) return;
    if (!response.ok) throw new Error(data.error);
    if (preview) {
      contents.hidden = false;
      contents.textContent = data.text;
      filename.textContent = path.split("/").at(-1);
      filename.hidden = false;
      selection.hidden = true;
      status.hidden = true;
      for (const entry of $("#workspace-files").querySelectorAll("button")) {
        if (entry.dataset.path === path) entry.setAttribute("aria-current", "true");
        else entry.removeAttribute("aria-current");
      }
      if (shouldMoveFocus()) contents.focus();
      return;
    }
    const moveFocus = shouldMoveFocus();
    workspacePath = path;
    contents.hidden = true;
    contents.textContent = "";
    filename.hidden = true;
    selection.hidden = false;
    $("#workspace-up").hidden = path === ".";
    const pathLabel = $("#workspace-path");
    pathLabel.hidden = path === ".";
    pathLabel.textContent = path;
    $("#workspace-files").replaceChildren(...data.entries.map(entry => {
      const item = element("li");
      const entryPath = path === "." ? entry.name : `${path}/${entry.name}`;
      const open = button(entry.directory ? `${entry.name}/` : entry.name,
        () => browse(entryPath, !entry.directory, { trigger: open }));
      open.dataset.path = entryPath;
      item.append(open);
      return item;
    }));
    browser.hidden = data.entries.length === 0;
    status.hidden = !browser.hidden;
    status.textContent = "No files in this folder";
    if (moveFocus) {
      status.tabIndex = -1;
      const entries = [...$("#workspace-files").querySelectorAll("button")];
      (entries.find(entry => entry.dataset.path === returnPath) ?? entries[0] ?? status).focus();
    }
  } catch {
    if (request !== workspaceRequest) return;
    const notice = element("div", undefined, "fix-notice");
    const retry = button("Try again", () => browse(path, preview, { trigger: retry, returnPath }));
    notice.append(element("p", preview ? "Couldn’t open this file." : "Couldn’t load this folder.", "setup-error"), retry);
    status.replaceChildren(notice);
    if (shouldMoveFocus()) retry.focus();
  }
}

function renderMoney(agent) {
  const billing = $("#provider-billing");
  const link = agent.providerChain.map(provider => billingLinks[provider]).find(Boolean);
  billing.hidden = !link;
  if (link) billing.href = link;
}

function renderProviders(agent) {
  const list = $("#provider-list");
  list.replaceChildren(...agent.providerChain.map(provider => {
    const item = element("li", undefined, "agent-setting");
    const identity = element("div");
    identity.append(element("h3", providerLabels[provider] ?? provider),
      element("p", provider === "chatgpt" ? "Preferred for text replies · Shared ChatGPT plan" : provider === "openai" ? "GPT-6 Luna · capped backup for bounded work" : "GLM 5.3 Flash"));
    if (provider === "openai" && Number.isFinite(agent.monthlyLimitNanos)) {
      identity.append(element("p", `US$${(agent.monthlyLimitNanos / 1_000_000_000).toFixed(2)} per calendar month (UTC) · US$${(agent.maxRequestNanos / 1_000_000_000).toFixed(4)} per request`));
      if (Number.isFinite(agent.approvedPlanLimitNanos)) {
        identity.append(element("p", `Approved business-plan ceiling: US$${(agent.approvedPlanLimitNanos / 1_000_000_000).toFixed(2)}`));
      }
    }
    const credential = agent.credentials.find(item => item.provider === provider);
    item.append(identity);
    if (credential) item.append(providerSettings(credential));
    return item;
  }));

  const usage = $("#provider-usage");
  usage.hidden = agent.providers.length === 0;
  usage.replaceChildren(...agent.providers.map(provider => {
    const row = document.createElement("div");
    row.className = "provider-usage-row";
    const label = document.createElement("strong");
    label.textContent = providerLabels[provider.provider] ?? provider.provider;
    const tokens = document.createElement("span");
    tokens.textContent = `${number.format(provider.inputTokens + provider.outputTokens)} tokens`;
    const cost = document.createElement("span");
    cost.className = "finance-muted";
    cost.textContent = provider.costNanos === null ? provider.provider === "chatgpt" ? "Plan usage · cash charge unconfirmed" : "Provider cost unavailable" : `${provider.provider === "openai" ? "Estimated up to " : ""}${(provider.costNanos / 1_000_000_000).toFixed(4)} USD`;
    row.append(label, tokens, cost);
    return row;
  }));
}

function attemptDetails(attempts) {
  const details = element("details", undefined, "job-attempts");
  const responders = attempts.filter(attempt => attempt.answered === 1);
  const last = responders.at(-1);
  details.append(element("summary", last ? `Response: ${last.provider} · ${last.reportedModel ?? "model not reported"}`
    : `${attempts.length} provider ${attempts.length === 1 ? "attempt" : "attempts"}`));
  const list = element("ol");
  for (const attempt of attempts) {
    const token = value => value === null ? "not reported" : number.format(value);
    const cost = attempt.costNanos === null ? "charge not reported" : `${attempt.provider === "openai" ? "estimated up to " : ""}${attempt.costNanos / 1_000_000_000} USD`;
    const line = element("li", `${attempt.provider} · ${attempt.status} · ${cost}`);
    line.append(element("div", `Requested: ${attempt.requestedModel ?? "not recorded"} · Reported: ${attempt.reportedModel ?? "not reported"}`));
    line.append(element("div", `Tokens: ${token(attempt.inputTokens)} input · ${token(attempt.outputTokens)} output · ${token(attempt.totalTokens)} total reported`));
    if (attempt.fallbackReason) line.append(element("div", `Fallback reason: ${attempt.fallbackReason}`));
    if (attempt.failureReason) line.append(element("div", attempt.failureReason));
    list.append(line);
  }
  details.append(list);
  return details;
}

function jobEntry(job, agent) {
  const item = document.createElement("li");
  item.className = "job-entry";
  const heading = document.createElement("div");
  heading.className = "job-entry-heading";
  const title = document.createElement("strong");
  title.textContent = job.prompt;
  item.dataset.jobKey = `${agent.id}/${job.id}`;
  const state = jobStatus(job);
  const open = element("a", "Open job", "ws-link");
  open.href = jobPath(agent.id, job.id);
  heading.append(title, state, open);
  const meta = document.createElement("p");
  meta.className = "finance-muted";
  meta.textContent = jobTime(job);
  item.append(heading, meta);
  if (job.error) item.append(fixNotice({ error: job.error, agent }));
  if (executionPresentation(job).result.kind === "committed") {
    const details = element("details");
    const draft = element("div", undefined, "workspace-preview job-draft");
    draft.tabIndex = 0;
    draft.setAttribute("aria-label", "Draft text");
    renderJobDraft(draft, job.output);
    details.append(element("summary", "View result"), draft);
    const actions = element("div", undefined, "agent-action");
    const copyStatus = element("span", "", "finance-muted");
    copyStatus.setAttribute("role", "status");
    actions.append(button("Copy result", async () => { copyStatus.textContent = await copyJob(job.output); }),
      button("Download Markdown", () => downloadJob(job.output)), copyStatus);
    if (agent.id === "chief-of-staff" && job.state === "succeeded" && workerProposal(job.output)) {
      const review = element("a", "Review worker setup", "button button-quiet");
      review.href = proposalPath(job.id);
      actions.prepend(review);
    }
    details.append(actions);
    item.append(details);
  }
  if (job.id.startsWith("dashboard-") && job.state === "failed") {
    const link = element("a", "Set up a new run", "agent-text-link");
    link.href = `/jobs/new?agent=${encodeURIComponent(agent.id)}`;
    item.append(link);
  }
  if (job.attempts.length) item.append(attemptDetails(job.attempts));
  return item;
}

const jobEntrySignatures = new WeakMap();
function renderJobs(jobs, agent) {
  const list = $("#job-list");
  $("#no-jobs").hidden = jobs.length > 0;
  list.hidden = jobs.length === 0;
  const existing = new Map([...list.children].map(item => [item.dataset.jobKey, item]));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  let focusTarget = focused;
  for (const [index, job] of jobs.entries()) {
    const key = `${agent.id}/${job.id}`;
    const { checkedAt, ...record } = job;
    const signature = JSON.stringify([record, jobStatus(job).textContent, jobTime(job), agent.providerChain, agent.credentials]);
    let item = existing.get(key);
    existing.delete(key);
    if (!item) item = jobEntry(job, agent);
    else if (jobEntrySignatures.get(item) !== signature) {
      const expanded = new Set([...item.querySelectorAll("details[open]")].map(detail => detail.className));
      const next = jobEntry(job, agent);
      if (focused && item.contains(focused)) {
        focusTarget = [...next.querySelectorAll("a, button, summary, [tabindex]")].find(control =>
          control.tagName === focused.tagName && control.textContent === focused.textContent && control.href === focused.href)
          ?? next.querySelector(".job-entry-heading a");
      }
      item.replaceChildren(...next.childNodes);
      for (const detail of item.querySelectorAll("details")) detail.open = expanded.has(detail.className);
    }
    jobEntrySignatures.set(item, signature);
    if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
  }
  for (const item of existing.values()) item.remove();
  if (focusTarget?.isConnected && document.activeElement !== focusTarget) focusTarget.focus({ preventScroll: true });
}

function providerSettings({ provider, source, configured }) {
  if (provider === "openai" || provider === "chatgpt") {
    const action = element("a", configured ? "Manage connection" : `Connect ${providerLabels[provider]}`, "agent-text-link");
    action.href = "/settings#connections";
    return action;
  }
  const keyAction = (action, title) => {
    const saving = action === "replace-key";
    return button(title, () => openQuickInput({
      title: saving ? `${title} · ${providerLabels[provider]}` : title,
      hint: saving ? "OpenRouter checks the key’s spending cap before Archipelago saves it."
        : action === "test-model" ? "This test may incur a charge." : "Leave blank to test the saved key.",
      label: saving ? "API key" : "API key (optional)",
      submit: saving ? "Save key" : title,
      type: "password",
      required: saving,
      action: async input => {
        const result = await operation(action, { provider, key: input.value });
        input.value = "";
        if (saving) {
          quickDialog.close();
          await loadAgent();
          $("#review-status").textContent = "Key saved";
          return "";
        }
        if (action === "test-model") return `${result.model} responded · ${result.usage.totalTokens} tokens`;
        if (result.checkedAt) return "Saved key checked. The connection step is complete.";
        return "Key accepted.";
      },
    }));
  };
  if (!configured && source === "managed") return keyAction("replace-key", "Add key");
  if (!configured) {
    const link = element("a", "Set up OpenRouter key", "button");
    link.href = "https://openrouter.ai/settings/keys";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }
  const details = element("details", undefined, "provider-key");
  details.append(element("summary", "Manage key"));
  const controls = element("div", undefined, "agent-action");
  controls.append(keyAction("test-key", "Check key"), keyAction("test-model", "Test model (may cost money)"));
  if (source === "managed") controls.append(keyAction("replace-key", "Replace key"));
  details.append(controls);
  return details;
}

async function changeAgent(action, payload) {
  const status = $("#review-status");
  try {
    await operation(action, payload);
    status.textContent = "Saved.";
    await loadAgent();
  } catch (error) {
    status.textContent = error.message;
  }
}

const pauseStatus = meta("");
pauseStatus.setAttribute("role", "status");
const pauseFeedback = meta("");
pauseFeedback.setAttribute("role", "alert");
const agentPause = $("#agent-pause");
const businessPause = action("", () => changePause("business"));
const recovery = action("Resume after review", () => changePause("recovery"));
const controls = element("div", undefined, "ws-actions");
controls.append(agentPause, businessPause, recovery);
$(".agent-page-heading").append(stack(pauseStatus,
  meta("Pausing stops new commitments. Work already underway may finish or incur charges."), controls, pauseFeedback));
let pauses;
let savingPause = false;

function renderPauses(agent) {
  pauses = agent.pauses;
  const reasons = [pauses.fleet && "fleet", pauses.agent && "agent", pauses.business && "Business", pauses.recovery].filter(Boolean);
  pauseStatus.textContent = reasons.length ? `Paused: ${reasons.join(", ")}` : "No active pauses";
  agentPause.textContent = pauses.agent ? "Resume jobs" : "Pause future jobs";
  businessPause.hidden = agent.id === "chief-of-staff";
  businessPause.textContent = pauses.business ? "Resume Business" : "Pause Business";
  recovery.hidden = !pauses.recovery || agent.reviews.length > 0 || agent.unresolvedUsage;
  controls.querySelectorAll("button").forEach(button => button.setAttribute("aria-disabled", String(savingPause)));
}

agentPause.onclick = () => {
  if (!savingPause && (pauses.agent || confirm("Pause future jobs? A job already working may finish and incur a charge."))) {
    void changePause("agent");
  }
};

async function changePause(scope) {
  if (!pauses || savingPause) return;
  const target = !pauses[scope];
  savingPause = true;
  pauseFeedback.textContent = "";
  controls.querySelectorAll("button").forEach(button => button.setAttribute("aria-disabled", "true"));
  try {
    await operation(target ? "pause" : "resume", { scope });
    if (!await loadAgent() || Boolean(pauses[scope]) !== target) throw new Error();
    if (scope === "recovery") agentPause.focus({ preventScroll: true });
  } catch {
    pauseFeedback.textContent = "Pause change unconfirmed. Reload to check the saved state.";
  } finally {
    savingPause = false;
    controls.querySelectorAll("button").forEach(button => button.setAttribute("aria-disabled", "false"));
  }
}

function renderReviews(agent) {
  const list = $("#review-items");
  list.replaceChildren();
  renderPauses(agent);
  for (const job of agent.reviews) {
    const row = element("div");
    row.append(element("strong", job.prompt));
    const detail = element("a", "Open job details", "ws-link");
    detail.href = jobPath(agent.id, job.id);
    row.append(detail);
    if (job.error) row.append(fixNotice({ error: job.error, agent }));
    if (job.attempts.length) row.append(attemptDetails(job.attempts));
    const controls = element("div", undefined, "agent-action");
    for (const state of ["succeeded", "failed"]) {
      controls.append(button(state === "succeeded" ? "Mark finished" : "Mark stopped", () => changeAgent("review", { jobId: job.id, state })));
    }
    row.append(controls);
    list.append(row);
  }
  for (const usage of agent.usageReviews) {
    const row = element("div", undefined, "agent-action");
    const provider = providerLabels[usage.provider] ?? usage.provider;
    row.append(element("strong", provider), button("Check charge", () => openQuickInput({
      title: "Check charge",
      hint: usage.provider === "chatgpt"
        ? "Check ChatGPT usage settings. Enter 0 only if this request used your included allowance without extra credit charges."
        : `Check the actual charge in ${provider}, then enter it in US dollars. Enter 0 only if the provider confirms there was no charge.`,
      label: "Confirmed charge (USD)",
      submit: "Save confirmed charge",
      type: "text",
      inputMode: "decimal",
      maxLength: 15,
      required: true,
      action: async input => {
        const value = input.value.trim();
        if (!/^\d{1,4}(?:\.\d{1,9})?$/u.test(value)) throw new Error("Enter a USD amount with up to 9 decimal places.");
        const [whole, fraction = ""] = value.split(".");
        const costNanos = Number(whole) * 1_000_000_000 + Number(fraction.padEnd(9, "0"));
        await operation("reconcile", { attemptId: usage.attemptId, costNanos });
        quickDialog.close();
        $("#review-status").textContent = "Charge saved";
        await loadAgent();
        $("#agent-pause").focus({ preventScroll: true });
        return "";
      },
    })));
    list.append(row);
  }
  if (!list.childNodes.length) list.append(element("p", "No reviews pending", "agent-empty"));
}

function renderSkills(skills) {
  $("#agent-skills").replaceChildren(...skills.map(skill => {
    const item = element("details");
    const active = !skill.disabled && skill.version === skill.activeVersion;
    item.append(element("summary", `${skill.task} · v${skill.version}${active ? " · active" : ""}`),
      element("p", `${skill.uses} uses · ${skill.passed} verified · artifact: ${skill.artifact}`),
      element("pre", skill.procedure, "workspace-preview"),
      button(active ? "Disable workflow" : "Use this version",
        () => changeAgent("skill", { task: skill.task, version: active ? null : skill.version })));
    return item;
  }));
  if (!skills.length) $("#agent-skills").append(element("p", "No workflows yet", "agent-empty"));
}

let agentLoaded = false;

function showMissingAgent(status) {
  const link = element("a", "Choose an agent", "button");
  link.href = "/agents";
  const notice = element("div", undefined, "fix-notice");
  notice.append(element("h1", "Agent not found"), link);
  status.replaceChildren(notice);
  status.hidden = false;
  $("#agent-content").hidden = true;
  $("#agent-pause").hidden = true;
}

async function loadAgent(checking = false) {
  const status = $("#agent-loading");
  if (!id || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
    showMissingAgent(status);
    return false;
  }
  try {
    const response = await fetch(api, {
      headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) {
      showMissingAgent(status);
      return false;
    }
    if (!response.ok) throw new Error("Could not load this agent.");
    const agent = await response.json();
    document.title = `${agent.name} · Archipelago`;
    $("#page-title").textContent = agent.name;
    renderMoney(agent);
    const state = $("#agent-state");
    state.dataset.state = agent.state;
    state.textContent = stateLabels[agent.state] ?? "Unavailable";
    $("#month-tokens").textContent = number.format(agent.monthTokens);
    $("#today-tokens").textContent = number.format(agent.todayTokens);
    $("#month-calls").textContent = number.format(agent.providers.reduce((sum, provider) => sum + provider.calls, 0));
    $("#usage-warning").hidden = agent.usageReviews.length === 0;
    $("#usage-warning").href = `/agents?agent=${encodeURIComponent(agent.id)}&tab=jobs#reviews`;
    renderProviders(agent);
    renderJobs(agent.jobs, agent);
    renderReviews(agent);
    renderSkills(agent.skills);
    document.dispatchEvent(new CustomEvent("workspace:agent", { detail: agent }));
    $("#agent-content").hidden = false;
    $("#agent-pause").hidden = false;
    status.hidden = true;
    if (!agentLoaded) {
      agentLoaded = true;
      const up = $("#workspace-up");
      up.addEventListener("click", () =>
        browse(workspacePath.split("/").slice(0, -1).join("/") || ".", false, { trigger: up, returnPath: workspacePath }));
      void browse(".");
      if (["#workspace", "#reviews", "#recent-work", "#money", "#providers", "#providers-title"].includes(location.hash)) {
        $(location.hash).scrollIntoView();
      }
    }
    return true;
  } catch {
    if (checking) throw new Error("Still can’t load this agent. Check the dashboard, then try again.");
    status.replaceChildren(setupNotice({
      code: "agent-connection",
      onCheck: () => loadAgent(true),
      onComplete: () => (status.hidden ? $("#page-title") : status.querySelector("a"))?.focus(),
    }));
    status.hidden = false;
    return false;
  }
}

void loadAgent();
