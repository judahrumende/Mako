import { get, jobPath, noAgentsMessage, pendingKey, readAgentJobDraft, readPendingRun, saveAgentJobDraft } from "./workspace-ui.js";
import { providersOffNotice } from "./fix-guide.js";
import { field } from "./workspace-library.js";

const workflows = {
  custom: {
    label: "Write my own task",
    description: "Tell the agent what to deliver and when to ask you.",
    fields: ["What should the agent do?"],
  },
  chief: {
    label: "First Chief of Staff job",
    description: "Review a starter task and change it before starting.",
    fields: ["What should the Chief of Staff do?"],
    starter: "Write a short plan for my next practical business test. Explain the evidence, likely costs, and what remains uncertain. Suggest one next step and tell me what needs my approval. Ask for missing information. Keep all work in a draft for my review.",
  },
  research: {
    label: "Product research brief",
    description: "Turn what you know into a shortlist of ideas to test.",
    fields: ["What product are you considering?", "Who is it for?", "What have you found so far?"],
    sections: "Summary, customer needs, evidence gaps, and three practical tests. Do not invent research, numbers, or citations.",
  },
  critique: {
    label: "Landing page critique",
    description: "Get a prioritized critique of page copy you paste in.",
    fields: ["Who should this page reach?", "What should visitors do?", "Paste the page copy or describe the layout."],
    sections: "What works, the top three problems, revised headline and call to action, and one test. Use only the supplied material.",
  },
  proposal: {
    label: "Client proposal draft",
    description: "Turn a client brief into a draft you can edit and send yourself.",
    fields: ["Who is the client and what do they need?", "What will you deliver?", "What timeline or budget have you agreed on?"],
    sections: "Goal, scope, deliverables, exclusions, and next steps. Label unconfirmed terms; don’t invent fees, guarantees, or deadlines.",
  },
};
const $ = id => document.getElementById(id);
const form = $("run-form");
const workflowSelect = $("run-workflow");
const agentSelect = $("run-agent");
const answers = $("run-answers");
const review = $("run-review");
const confirmation = $("run-confirm");
const result = $("run-result");
const params = new URLSearchParams(location.search);
const drafts = new Map();
const draftAgent = params.get("draft") === "1" && /^[a-z][a-z0-9-]{0,31}$/.test(params.get("agent") ?? "") ? params.get("agent") : null;
if (draftAgent) drafts.set("custom", [readAgentJobDraft(draftAgent)]);
let checkingAvailability = false;
let availability = "checking";
let request;
function setPending(active) {
  try {
    if (active) sessionStorage.setItem(pendingKey, JSON.stringify({ agent: active.agent, requestId: active.requestId }));
    else sessionStorage.removeItem(pendingKey);
  } catch {}
}
let currentWorkflow = workflowSelect.value;
let runtimeMode;
let taskStep = false;
const workflow = () => workflows[workflowSelect.value];

function updateReview() {
  const canRun = availability === "available";
  const editing = canRun && taskStep && Boolean(agentSelect.value);
  review.textContent = editing ? "Review job" : "Continue to task";
  review.hidden = !canRun;
  answers.hidden = !editing;
  for (const input of answers.querySelectorAll("textarea")) input.disabled = !editing;
  review.disabled = !canRun || !agentSelect.value;
  $("run-agent-row").hidden = !canRun || editing;
  $("run-task-heading").hidden = !editing;
  $("run-template").hidden = !editing;
  $("run-step-caption").hidden = !canRun;
  $("run-step-caption").textContent = editing ? `Step 2 of 3 · ${agentSelect.selectedOptions[0].text}` : "Step 1 of 3 · Pick an agent";
}

function rememberAnswers() {
  drafts.set(currentWorkflow, [...answers.querySelectorAll("textarea")].map(input => input.value));
}

function renderWorkflow() {
  currentWorkflow = workflowSelect.value;
  $("run-description").textContent = workflow().description;
  answers.replaceChildren(...workflow().fields.map((text, index) => {
    const label = field(text, { type: "textarea", value: drafts.get(currentWorkflow)?.[index] ?? workflow().starter ?? "" });
    label.classList.add("run-field");
    const input = label.querySelector("textarea");
    input.rows = workflow().fields.length === 1 ? 6 : index === 2 ? 4 : 2;
    input.maxLength = ["custom", "chief"].includes(currentWorkflow) ? 4000 : 1000;
    input.required = true;
    return label;
  }));
  syncMode();
}

function syncMode() {
  const messages = {
    checking: "Checking job availability…",
    off: "Real jobs are off.",
    empty: noAgentsMessage,
    failed: "Couldn’t check real jobs.",
    available: runtimeMode === "fixture" ? "This workspace uses a test fixture."
      : "Uses the agent’s approved spending policy. Bounded jobs use the capped API; subscription-only agents can run manual text drafts under their ChatGPT plan.",
  };
  $("run-mode-hint").textContent = messages[availability];
  $("run-agent-status").textContent = availability === "available" && !agentSelect.value ? "Choose an agent to enter your task." : "";
  $("run-readiness-actions").hidden = availability === "available";
  $("run-create").hidden = availability !== "empty";
  $("run-enable").hidden = availability !== "off";
  const retry = $("run-reload");
  retry.hidden = availability !== "failed" && retry !== document.activeElement;
  if (retry.hidden) retry.removeAttribute("aria-disabled");
  updateReview();
}

async function loadAvailability() {
  if (checkingAvailability) return;
  checkingAvailability = true;
  availability = "checking";
  const retry = $("run-reload");
  const retryFocused = retry === document.activeElement;
  retry.setAttribute("aria-disabled", "true");
  syncMode();
  try {
    const { agents } = await get("/api/agents", { signal: AbortSignal.timeout(8000) });
    if (!agents.length) {
      availability = "empty";
      return;
    }
    const { mode } = await get("/api/workspace-readiness", { signal: AbortSignal.timeout(8000) });
    runtimeMode = mode;
    if (mode === "off") {
      availability = "off";
    } else if (mode === "real" || mode === "fixture") {
      const preferred = agentSelect.value || params.get("agent");
      agentSelect.replaceChildren(new Option("Choose an agent", ""), ...agents.map(agent => new Option(agent.name, agent.id)));
      if (agents.some(agent => agent.id === preferred)) agentSelect.value = preferred;
      availability = "available";
      taskStep = Boolean(agentSelect.value && params.get("agent") === agentSelect.value);
    } else {
      availability = "failed";
    }
  } catch {
    availability = "failed";
  } finally {
    checkingAvailability = false;
    syncMode();
    if (retryFocused && availability !== "failed" && (retry === document.activeElement || document.activeElement === document.body)) {
      const next = { available: taskStep ? $("run-task-heading").querySelector("h2") : agentSelect, empty: $("run-create"), off: $("run-enable") };
      next[availability]?.focus({ preventScroll: true });
    }
    retry.hidden = availability !== "failed";
    retry.removeAttribute("aria-disabled");
  }
}

function showResult(title, message, { busy = false, check = false } = {}) {
  form.hidden = confirmation.hidden = true;
  result.hidden = false;
  $("run-result-title").textContent = title;
  $("run-status").textContent = message;
  $("run-help").hidden = true;
  $("run-help").replaceChildren();
  $("run-new").hidden = busy || check;
  $("run-check").hidden = !check;
  $("run-history").hidden = !request;
  if (request) $("run-history").href = jobPath(request.agent, `dashboard-${request.requestId}`);
}

function makePrompt() {
  if (["custom", "chief"].includes(workflowSelect.value)) return answers.querySelector("textarea").value.trim();
  return `Workflow: ${workflow().label}\nDeliver: ${workflow().sections}\n\n` +
    [...answers.querySelectorAll("label")].map(label => `${label.firstChild.textContent}\n${label.querySelector("textarea").value.trim()}`).join("\n\n");
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (availability !== "available" || !agentSelect.value) return;
  if (!taskStep) {
    taskStep = true;
    syncMode();
    $("run-task-heading").querySelector("h2").focus();
    return;
  }
  const entered = [...answers.querySelectorAll("textarea")];
  const empty = entered.find(input => !input.value.trim());
  if (empty) {
    empty.setCustomValidity("Enter an answer.");
    empty.reportValidity();
    return;
  }
  request = { agent: agentSelect.value, requestId: crypto.randomUUID(), prompt: makePrompt() };
  if (request.prompt.length > 4000) {
    entered.at(-1).setCustomValidity("Shorten your answers to fit the 4,000-character job limit.");
    entered.at(-1).reportValidity();
    return;
  }
  $("run-cost-note").textContent = runtimeMode === "fixture"
    ? "This job runs against a test fixture."
    : "Starting this job may incur a provider charge. You can review the result before using it.";
  $("run-send").disabled = runtimeMode === "off";
  $("run-confirm-summary").textContent = `${workflow().label} · ${agentSelect.selectedOptions[0].text}`;
  $("run-preview").textContent = request.prompt;
  form.hidden = true;
  confirmation.hidden = false;
  $("run-confirm-title").focus();
});

async function readRun(active) {
  try {
    return await get(`/api${jobPath(active.agent, `dashboard-${active.requestId}`)}`);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

function showJob(job) {
  if (job) {
    if (draftAgent === job.agentId && job.prompt === readAgentJobDraft(draftAgent).trim()) saveAgentJobDraft(draftAgent, "");
    setPending(null);
    location.assign(jobPath(job.agentId, job.id));
  } else {
    showResult("Run not confirmed", "No matching job could be confirmed. Check status before starting another.", { check: true });
  }
}

$("run-send").addEventListener("click", async () => {
  if (!request || availability !== "available") return;
  const active = request;
  setPending(active);
  showResult("Running job", "Waiting for your local agent…", { busy: true });
  $("run-result-title").focus();
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(active.agent)}/run`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: active.requestId, prompt: active.prompt }), signal: AbortSignal.timeout(120000),
    });
    const body = await response.json();
    if (!response.ok && response.status < 500 && body.issue !== "run-unconfirmed") {
      setPending(null);
      showResult("Job didn’t start", body.issue === "providers-off" ? "Real jobs are off." : body.error || "Check job history before retrying.");
      if (body.issue === "providers-off") {
        const help = $("run-help");
        help.append(providersOffNotice(async () => {
          const ready = await fetch("/api/run-readiness", { cache: "no-store", signal: AbortSignal.timeout(8000) });
          if (!ready.ok) throw new Error("Couldn’t check the dashboard setting. Try again.");
          if (!(await ready.json()).enabled) throw new Error("Provider calls are still off. Restart the dashboard and check again.");
        }));
        help.hidden = false;
        void loadAvailability();
      }
      return;
    }
    if (response.ok && body.id === `dashboard-${active.requestId}`) {
      if (draftAgent === active.agent && active.prompt === readAgentJobDraft(draftAgent).trim()) saveAgentJobDraft(draftAgent, "");
      setPending(null);
      location.assign(jobPath(active.agent, body.id));
      return;
    }
    showJob(await readRun(active));
  } catch {
    showResult("Run not confirmed", "The server may still be working. Check status before starting again.", { check: true });
  }
});
$("run-check").addEventListener("click", async () => {
  if (!request) return;
  const active = request;
  $("run-check").disabled = true;
  try { showJob(await readRun(active)); }
  catch { showResult("Run not confirmed", "Couldn’t check the job. Try again when Mako is back.", { check: true }); }
  finally {
    $("run-check").disabled = false;
    $("run-result-title").focus();
  }
});
function backToForm() {
  confirmation.hidden = result.hidden = true;
  form.hidden = false;
  review.focus();
}
$("run-back").addEventListener("click", backToForm);
$("run-change-agent").addEventListener("click", () => {
  taskStep = false;
  syncMode();
  agentSelect.focus();
});
$("run-new").addEventListener("click", backToForm);
$("run-reload").parentElement.addEventListener("action", event => event.detail.waitUntil(loadAvailability()));
agentSelect.addEventListener("change", syncMode);
workflowSelect.addEventListener("change", () => { rememberAnswers(); renderWorkflow(); });
answers.addEventListener("input", event => {
  event.target.setCustomValidity("");
  if (draftAgent === agentSelect.value && workflowSelect.value === "custom") saveAgentJobDraft(draftAgent, event.target.value);
});
if (params.get("first") === "1" && params.get("agent") === "chief-of-staff") {
  $("run-first-option").hidden = false;
  workflowSelect.value = "chief";
}
renderWorkflow();

const recovered = readPendingRun();
if (recovered) {
  request = recovered;
  showResult("Check your last run", "This tab was refreshed. Check status to find the original run.", { check: true });
}

if (!recovered && params.get("mode") === "demo") location.replace("/jobs/practice");
else void loadAvailability();
