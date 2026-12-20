import { setupNotice } from "./fix-guide.js";
import { agentPath, aud, el, get, jobPath, link } from "./workspace-ui.js";
import { action, meta, status } from "./workspace-library.js";
import { amountCents, chiefMission, investmentForecast, recommendedFunds } from "./chief-forecast.js";
import { braveConnectionPanel, braveStatusLabel, gmailConnectionPanel, gmailReturnNotice, gmailStatusLabel } from "./workspace-connectors.js";

const $ = id => document.getElementById(id);
const form = $("agent-form");
const steps = new Map([...form.querySelectorAll("[data-step]")].map(step => [step.dataset.step, step]));
const name = $("agent-name");
const instructions = $("agent-instructions");
const key = $("openrouter-key");
const id = $("agent-id");
const budget = $("planning-budget");
const next = $("next-step");
const back = $("previous-step");
const issue = $("agent-form-error");
const discard = $("discard-setup-draft");
const draftKey = `archipelago.setup-draft:${location.pathname}`;
const investment = $("chief-investment");
const investmentSlider = $("chief-investment-slider");
const bankFields = { name: $("setup-bank-name"), bsb: $("setup-bank-bsb"), accountNumber: $("setup-bank-number") };
const spendingFields = { seedCents: $("setup-seed"), reserveCents: $("setup-reserve"),
  reinvestPercent: $("setup-reinvest"), minimumReturnPercent: $("setup-return") };
const chief = location.pathname.endsWith("/chief-of-staff");
const draftFields = chief ? { name, id, investment, reserve: spendingFields.reserveCents,
  reinvest: spendingFields.reinvestPercent, minimumReturn: spendingFields.minimumReturnPercent }
  : { name, instructions, id, budget };
const proposalId = location.pathname.startsWith("/inbox/worker-proposals/") ? location.pathname.split("/").at(-1) : null;
const tasks = {
  prices: { label: "Compare supplier prices", name: "Price checker",
    instructions: "Compare two owner-approved supplier price files. Show prices that changed, items added, and items missing. Use the given currency and exact amounts. Ask before spending money, contacting anyone, or publishing." },
  planning: { label: "Plan my work", name: "Work planner",
    instructions: "Turn the owner's goal into a short plan with a clear first step. Say what information is missing. Ask before spending money, contacting anyone, or publishing." },
  custom: { label: "Write my own task", name: "", instructions: "" },
};
const nextLabels = { task: "Use this job", proposal: "Use this plan", instructions: "Use these instructions", investment: "Continue with this amount",
  name: chief ? "Continue" : "Continue to connection", bank: "Save and continue",
  spending: "Save and continue", connection: chief ? "Continue to shared tools" : "Review setup",
  "optional-connections": "Skip for now", review: chief ? "Create Chief of Staff" : "Create agent" };
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 });
let current;
let selectedTask = "prices";
let returnToReview = false;
let idEdited = chief;
let saving = false;
let uncertainId;
let activeBusinessReview;
let recordedApproval;
let savedFinance;
let renderForecast;
let loadingForecast;
let legacyConnection = false;
let legacyProposal = false;
let planOnly = false;
let chatGptConnection = { connected: false };
let openAiConnection = { connected: false };
let sharedToolsRead = 0;
let braveConnection;
let gmailConnection;
let gmailNotice = gmailReturnNotice();
const missionIdeas = [
  {
    label: "Catalog comparison", allowance: 0, quote: 0,
    prompt: "Use only owner-approved before and after catalog files with sku and unit_price columns in USD. Compare changed, added, and missing SKUs and draft a report for my review. Ask me before spending money or contacting buyers.",
  },
  {
    label: "Price audit", allowance: 10465, quote: 29900,
    prompt: "Draft a paid price audit for one supplier. Ask me for two approved sku,unit_price exports in matching USD units and a due date. Compare changed, added, and missing SKUs. Wait for approval before spending or contacting buyers, and confirm payment before releasing a report.",
  },
  {
    label: "Repeat report", allowance: 6965, quote: 19900, needsPriorBuyer: true,
    prompt: "Plan a follow-up comparison for a buyer with a prior paid audit. Ask me for the original order reference and two new approved exports using the same supplier, SKU mapping, and USD unit basis. Draft a separate linked order. Ask me before spending or contacting the buyer.",
  },
  {
    label: "NetSuite setup", allowance: 26250, quote: 75000,
    prompt: "Scope a funded milestone for one read-only NetSuite saved-search export. Ask me for the approved supplier filter, USD unit basis, and two example sku,unit_price exports. Draft the mapping and a handoff test that reproduces the comparison. Don’t write to NetSuite. Ask me before spending or contacting buyers.",
  },
];

function renderBusinessReview(review) {
  activeBusinessReview = review;
  const panel = $("business-plan-review");
  const select = $("business-plan-choice");
  const summary = $("business-plan-summary");
  const details = $("business-plan-details");
  const sourceList = $("business-plan-sources");
  const lessons = $("business-plan-lessons");
  panel.hidden = false;
  summary.textContent = review.chiefChargeUsdCents === null
    ? "The Chief of Staff's provider charge is unresolved. Plans cannot be ranked until it is reconciled."
    : `Confirmed Chief of Staff provider cost: $${(review.chiefChargeUsdCents / 100).toFixed(2)}. Available budget: $${(review.availableBudget / 100).toFixed(2)}.`;
  select.replaceChildren();
  for (const plan of review.plans) {
    const option = document.createElement("option");
    option.value = `${plan.method}:${plan.plan}`;
    option.textContent = `${plan.method}. ${plan.methodName}, plan ${plan.plan}: ${plan.title}`;
    option.disabled = plan.blockers.length > 0;
    if (review.recommended?.method === plan.method && review.recommended?.plan === plan.plan) option.selected = true;
    select.append(option);
  }
  if (!review.recommended) {
    const unavailable = document.createElement("option");
    unavailable.textContent = "No plan is currently eligible";
    unavailable.selected = true;
    unavailable.disabled = true;
    select.prepend(unavailable);
  }
  function updatePlan() {
    const [method, plan] = select.value.split(":").map(Number);
    const selected = review.plans.find(item => item.method === method && item.plan === plan);
    if (!selected) {
      details.replaceChildren(status("The proposal needs current buyer evidence, reconciled costs, or an approved budget before a worker can be assigned.", "attention"));
      lessons.replaceChildren();
      sourceList.replaceChildren();
      return;
    }
    details.textContent = [
      `Buyer evidence: ${selected.evidence} (${selected.assessedOn}), reference ${selected.evidenceRef}.`,
      `Expected receipts: $${(selected.expectedReceipts / 100).toFixed(2)}. Downside receipts: $${(selected.downsideReceipts / 100).toFixed(2)}.`,
      `Expected net after estimated costs and this Chief of Staff charge: ${selected.expectedNet === null ? "unknown" : `$${(selected.expectedNet / 100).toFixed(2)}`}.`,
      `Downside net: ${selected.downsideNet === null ? "unknown" : `$${(selected.downsideNet / 100).toFixed(2)}`}.`,
      `Maximum spend $${(selected.maxSpend / 100).toFixed(2)}. ${selected.workerCap === 0 ? "ChatGPT plan allowance." : `Worker API cap $${(selected.workerCap / 100).toFixed(2)}.`} Expected time to cash ${selected.daysToCash} days.`,
      `Owner-approved maximum loss: $${(review.maxLoss / 100).toFixed(2)}.`,
      `Estimated costs: ${Object.entries(selected.costs).map(([category, cents]) => `${category} $${(cents / 100).toFixed(2)}`).join(", ")}.`,
      ...selected.blockers,
    ].join("\n");
    sourceList.replaceChildren();
    for (const source of selected.sources) {
      const item = document.createElement("li");
      item.textContent = `${source.takeaway} `;
      const link = document.createElement("a");
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Source";
      item.append(link);
      sourceList.append(item);
    }
    lessons.replaceChildren();
    const applicable = review.lessons.filter(item => item.method === method);
    for (const lesson of applicable) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = lesson.id;
      checkbox.checked = lesson.previouslyApproved;
      checkbox.addEventListener("change", () => {
        const selected = [...lessons.querySelectorAll('input[type="checkbox"]:checked')];
        if (selected.length > 8) checkbox.checked = false;
      });
      const text = document.createElement("span");
      text.textContent = `${lesson.source}: ${lesson.challenge}. ${lesson.improvement} Check: ${lesson.verification}`;
      label.append(checkbox, text);
      lessons.append(label);
    }
  }
  select.addEventListener("change", updatePlan, { once: false });
  updatePlan();
}


let defaults;

function readDraft() {
  try {
    return JSON.parse(sessionStorage.getItem(draftKey));
  } catch {
    return null;
  }
}

function clearDraft() {
  try { sessionStorage.removeItem(draftKey); } catch {}
  discard.hidden = true;
}

function saveDraft() {
  if (!defaults || recordedApproval) return;
  const values = Object.fromEntries(Object.entries(draftFields).map(([field, input]) => [field, input.value]));
  if (!uncertainId && current === flow()[0] && selectedTask === "prices" &&
      form.elements.task.value === "prices" && Object.entries(values).every(([field, value]) => defaults[field] === value)) {
    clearDraft();
    return;
  }
  discard.hidden = Boolean(uncertainId);
  try {
    sessionStorage.setItem(draftKey, JSON.stringify({ values, step: current,
      task: selectedTask, choice: form.elements.task.value, idEdited, uncertainId }));
  } catch {}
}

function flow() {
  if (recordedApproval) return ["connection", "review"];
  if (chief) return ["name", "investment", "bank", "spending", "connection", "optional-connections", "review"];
  if (proposalId) return ["proposal", "name", "connection", "review"];
  return ["task", ...(selectedTask === "custom" ? ["instructions"] : []), "name", "connection", "review"];
}

async function loadOptionalConnections() {
  const panel = $("setup-optional-connections");
  const request = ++sharedToolsRead;
  const update = () => {
    if (request !== sharedToolsRead) return;
    if (current === "optional-connections") {
      next.textContent = returnToReview ? "Save and return to review"
        : [braveConnection, gmailConnection].some(connection => connection?.state === "connected") ? "Review setup" : "Skip for now";
    }
  };
  panel.replaceChildren(el("p", "ws-meta", "Checking shared connections…"));
  try {
    const connections = await get("/api/connectors");
    if (request !== sharedToolsRead) return;
    braveConnection = connections.brave;
    gmailConnection = connections.gmail;
    panel.replaceChildren(braveConnectionPanel(braveConnection, connection => {
      if (request !== sharedToolsRead) return;
      braveConnection = connection;
      update();
    }), gmailConnectionPanel(gmailConnection, { destination: "setup", notice: gmailNotice, onAuthorize: () => {
      if (current !== "optional-connections" || request !== sharedToolsRead) return false;
      saveDraft();
    },
      onUpdate: connection => {
        if (request !== sharedToolsRead) return;
        gmailConnection = connection;
        update();
      } }));
    gmailNotice = "";
    update();
  } catch {
    if (request !== sharedToolsRead) return;
    braveConnection = undefined;
    gmailConnection = undefined;
    panel.replaceChildren(status("Shared connection status unavailable.", "failed"),
      action("Try again", loadOptionalConnections));
  }
}

const stageLabels = {
  connect: "Connect", invest: "Invest", enable: "Enable", launch: "Launch",
  task: "Choose a task", instructions: "Instructions", name: "Name", proposal: "Suggested plan",
  investment: "Investment", bank: "Banking", spending: "Spending limits",
  connection: "Connect", "optional-connections": "Shared tools", review: "Review",
};

function showPlan(path, step, completed) {
  $("setup-stages").replaceChildren(...path.map((key, index) => {
    const marker = $("setup-marker").content.firstElementChild.cloneNode(true);
    const item = el("li", "", marker, stageLabels[key]);
    const glyph = marker.querySelector("path");
    if (key === step) {
      item.setAttribute("aria-current", "step");
      glyph.setAttribute("d", "M4 20v-8m5 8V5m6 15V9m5 11V3");
    } else if (index < completed) {
      glyph.setAttribute("d", "m5 12 4 4 10-10");
      item.dataset.completed = "true";
      marker.setAttribute("role", "img");
      marker.setAttribute("aria-label", "Completed");
    } else glyph.setAttribute("d", "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0");
    return item;
  }));
}

function selectStep(step, focus = true) {
  if (current === "optional-connections") {
    for (const input of form.querySelectorAll("[data-connector-secret]")) input.value = "";
  }
  current = step;
  for (const [key, page] of steps) page.hidden = key !== step;
  const path = flow();
  const position = path.indexOf(step);
  const completed = returnToReview || position < 0 ? path.length - 1 : position;
  showPlan(position < 0 ? [...path.slice(0, -1), step, "review"] : path, step, completed);
  $("step-caption").textContent = returnToReview ? "Editing setup · Return to review"
    : `Step ${position + 1} of ${path.length} · ${completed} done`;
  $("setup-progress").max = path.length;
  $("setup-progress").value = completed;
  back.hidden = position === 0 && !returnToReview;
  next.textContent = returnToReview ? "Save and return to review"
    : recordedApproval && step === "review" ? "Resume approved setup" : nextLabels[step];
  if (step === "optional-connections") void loadOptionalConnections();
  if (step === "investment") {
    refreshForecast();
    if (!loadingForecast) {
      const stylesheet = el("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = "/chief-forecast-visual.css";
      const styled = new Promise((resolve, reject) => {
        stylesheet.onload = resolve;
        stylesheet.onerror = reject;
        document.head.append(stylesheet);
      });
      loadingForecast = Promise.all([import("./chief-forecast-visual.js"), styled]).then(([module]) => {
        renderForecast = module.mountForecast($("chief-forecast-visual"));
        refreshForecast();
      }).catch(() => { stylesheet.remove(); loadingForecast = undefined; });
    }
  }
  if (step === "spending" && chief) updateSeedHint();
  if (step === "review") {
    $("review-name").textContent = name.value.trim();
    $("review-task").textContent = chief ? "Chief of Staff" : proposalId ? "Suggested plan"
      : tasks[selectedTask].label;
    if (chief) {
      $("review-optional-connections").hidden = false;
      $("review-optional-status").replaceChildren(
        el("span", "", `Brave Search · ${braveStatusLabel(braveConnection?.state)}`), el("br"),
        el("span", "", `Gmail · ${gmailStatusLabel(gmailConnection?.state)}`));
      const { seedCents, reserveCents, reinvestPercent, minimumReturnPercent } = savedFinance.budget;
      instructions.value = chiefMission(seedCents, reserveCents, reinvestPercent, minimumReturnPercent);
    }
    const mission = instructions.value.trim();
    $("review-mission").textContent = chief
      ? "Find evidence-backed business opportunities, protect your budget and coordinate workers for your review."
      : mission.length > 240 ? mission.slice(0, 240) + "…" : mission;
    $("review-instructions").textContent = mission;
    $("review-full-instructions").hidden = chief || mission.length <= 240;
    $("review-connection").textContent = legacyConnection ? "OpenRouter key entered" : planOnly
      ? `ChatGPT connected · ${chatGptConnection.email ?? ""} · No paid API authority` : `ChatGPT preferred · GPT-6 Luna backup ${openAiConnection.connected ? "connected" : "not connected"} · Up to US$10/month and US$0.02/request${proposalId ? " within the approved business-plan ceiling" : ""}`;
    $("review-start").textContent = legacyConnection || planOnly ? "Creating the agent saves its setup. You choose when its first job starts."
      : `${openAiConnection.connected ? "Its first bounded job will start automatically." : "Its first bounded job waits until you connect the OpenAI API backup in Settings. Text replies are ready now."} Purchases and external actions still require your approval.`;
    if (chief) {
      const estimate = investmentForecast(savedFinance.budget.seedCents, savedFinance.budget.reserveCents);
      $("review-investment").textContent = `${aud(savedFinance.budget.seedCents)} starting investment · up to ${aud(estimate.receipts)} illustrative 90-day receipts`;
      $("review-bank").textContent = savedFinance.bank
        ? `Westpac receiving details saved · ending ${savedFinance.bank.accountNumber.slice(-4)}` : "Banking not set up";
      $("review-spending").textContent = `${aud(savedFinance.budget.seedCents)} starting funds · ${aud(savedFinance.budget.reserveCents)} reserve · ${savedFinance.budget.reinvestPercent}% reinvestment · ${savedFinance.budget.minimumReturnPercent}% minimum return`;
    }
  }
  if (focus) {
    steps.get(step).querySelector("h2").focus({ preventScroll: true });
    document.body.scrollTop = 0;
  }
}

function chooseTask() {
  const choice = form.elements.task.value;
  if (choice !== selectedTask || !instructions.value.trim()) {
    const previous = tasks[selectedTask];
    const task = tasks[choice];
    if (!name.value || name.value === previous.name) {
      name.value = task.name;
      updateId();
    }
    instructions.value = task.instructions;
  }
  selectedTask = choice;
}

function updateId() {
  if (idEdited) return;
  const slug = name.value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  id.value = (/^[a-z]/.test(slug) ? slug : slug ? `agent-${slug}` : "").slice(0, 32).replace(/-+$/g, "");
}

function showIssue(code, fieldId) {
  const target = fieldId && $(fieldId);
  issue.replaceChildren(setupNotice({
    code, field: fieldId,
    onEdit: target ? () => {
      returnToReview = current === "review";
      selectStep(target.closest("[data-step]").dataset.step);
      if (target.closest("details")) target.closest("details").open = true;
      target.focus();
    } : undefined,
    onCheck: uncertainId ? async () => {
      if (proposalId) {
        const record = await get(`/api/playbook-proposals/${encodeURIComponent(proposalId)}`);
        if (record.kind === "creation" && record.state === "created") {
          clearDraft();
          return agentPath(record.id);
        }
        location.reload();
        return null;
      }
      try {
        const found = await get(`/api/agents/${encodeURIComponent(uncertainId)}`);
        if (found.id === uncertainId) {
          clearDraft();
          return agentPath(found.id);
        }
      } catch (error) {
        if (error.status !== 404) throw error;
        uncertainId = undefined;
        next.disabled = false;
        saveDraft();
        return null;
      }
      return null;
    } : () => get("/api/agents"),
  }));
  issue.hidden = false;
}

function clearIssue() {
  if (!uncertainId) issue.hidden = true;
}

function applyIdeas() {
  const allowance = budget.checkValidity() ? Math.round(Number(budget.value || 0) * 100) : 0;
  const top = missionIdeas.filter(idea => !idea.needsPriorBuyer && idea.allowance <= allowance)
    .sort((a, b) => (b.quote - b.allowance) - (a.quote - a.allowance))[0];
  $("ideas-hint").textContent = top.quote ? "The highlighted idea fits the planning budget." : "A catalog comparison fits this budget.";
  $("idea-chips").replaceChildren(...[top, ...missionIdeas.filter(idea => idea !== top)].map(idea => {
    return action(idea.label, () => {
      const nextDraft = instructions.value.trim() ? instructions.value.trim() + "\n\n" + idea.prompt : idea.prompt;
      $("idea-error").hidden = nextDraft.length <= instructions.maxLength;
      $("idea-error").textContent = "Shorten the instructions to make room for this idea.";
      if (nextDraft.length <= instructions.maxLength) {
        instructions.value = nextDraft;
        saveDraft();
        $("idea-announcement").textContent = "Idea added to instructions.";
      }
    }, idea === top ? "secondary" : "quiet");
  }));
}

function validateKey(showEmpty = false) {
  const value = key.value.trim();
  const valid = /^[\x21-\x7e]{1,4096}$/.test(value);
  const message = $("openrouter-key-error");
  const show = !valid && (showEmpty || Boolean(value));
  if (show) key.setAttribute("aria-invalid", "true");
  else key.removeAttribute("aria-invalid");
  message.textContent = show
    ? value ? "Paste the full OpenRouter key without spaces." : "Enter an OpenRouter API key."
    : "";
  message.hidden = !show;
  return valid;
}

function checkFields(step) {
  if (step === "optional-connections") return true;
  if (step === "connection" && !legacyConnection) {
    if (chatGptConnection.connected) return true;
    $("chatgpt-connection-status").textContent = "Connect your ChatGPT account before continuing.";
    $("chatgpt-sign-in").focus();
    return false;
  }
  if (step === "bank") {
    const fields = Object.values(bankFields);
    const filled = fields.some(input => input.value.trim()) || Boolean(savedFinance.bank);
    for (const input of fields) input.required = filled;
  }
  const fields = steps.get(step).querySelectorAll("input:not([type=checkbox],[type=radio]),textarea");
  for (const input of fields) {
    input.value = input.value.trim();
    if (input === investment || input === spendingFields.seedCents || input === spendingFields.reserveCents) {
      input.setCustomValidity(amountCents(input.value) === null ? "Enter a valid AUD amount up to 1,000,000." : "");
    }
    const fieldValid = input === key ? validateKey(true) : input.checkValidity();
    if (fieldValid) continue;
    const box = input.closest("details");
    if (box) box.open = true;
    if (step === "bank" || step === "spending" || step === "investment") input.reportValidity();
    else if (input !== key) showIssue("field", input.id);
    input.focus();
    return false;
  }
  if (step !== "proposal" || !activeBusinessReview) return true;
  const [method, plan] = $("business-plan-choice").value.split(":").map(Number);
  const candidate = activeBusinessReview.plans.find(item => item.method === method && item.plan === plan);
  if (candidate && !candidate.blockers.length && activeBusinessReview.fingerprint) return true;
  $("business-plan-details").textContent = "Choose an eligible plan before continuing.";
  $("business-plan-choice").focus();
  return false;
}

function fillFinanceFields() {
  for (const [field, input] of Object.entries(bankFields)) input.value = savedFinance.bank?.[field] ?? "";
  for (const [field, input] of Object.entries(spendingFields)) {
    input.value = field.endsWith("Cents") ? (savedFinance.budget[field] / 100).toFixed(2) : savedFinance.budget[field];
  }
  if (chief) {
    const selected = savedFinance.budget.configured || savedFinance.budget.seedCents > 0
      ? savedFinance.budget.seedCents : recommendedFunds(savedFinance.budget.reserveCents);
    investment.value = spendingFields.seedCents.value = (selected / 100).toFixed(2);
  }
}

function updateSeedHint() {
  const reserve = amountCents(spendingFields.reserveCents.value) ?? savedFinance.budget.reserveCents;
  $("setup-seed-hint").textContent = `Recommended ${aud(recommendedFunds(reserve))} for one illustrative audit and your cash reserve. You can change it.`;
  $("setup-seed-hint").hidden = false;
}

function refreshForecast() {
  if (!chief || !savedFinance) return;
  const reserve = amountCents(spendingFields.reserveCents.value) ?? savedFinance.budget.reserveCents;
  const recommended = recommendedFunds(reserve);
  $("chief-recommended").textContent = `Recommended ${aud(recommended)} · includes ${aud(reserve)} cash reserve`;
  const selected = amountCents(investment.value);
  investment.setCustomValidity(selected === null ? "Enter a valid AUD amount up to 1,000,000." : "");
  if (selected === null) {
    $("chief-forecast-summary").textContent = "Enter an amount to update the estimate.";
    return;
  }
  investmentSlider.max = String(Math.max(50, Math.ceil(recommended / 100) + 30, Math.ceil(selected / 100)));
  investmentSlider.value = String(selected / 100);
  investmentSlider.setAttribute("aria-valuetext", aud(selected));
  $("chief-investment-max").textContent = aud(Number(investmentSlider.max) * 100);
  const estimate = investmentForecast(selected, reserve);
  $("chief-forecast-total").textContent = aud(estimate.receipts);
  $("chief-forecast-costs").textContent = `${aud(estimate.costs)} direct-cost allowance · ${aud(estimate.contribution)} potential contribution`;
  $("chief-forecast-summary").textContent = estimate.capacity
    ? `If ${estimate.capacity} paid ${estimate.capacity === 1 ? "audit closes" : "audits close"}: up to ${aud(estimate.receipts)} in receipts. With no sales: AUD 0.00.`
    : "This amount does not cover a full audit allowance after the reserve. Start with free discovery; projected receipts are zero.";
  if (renderForecast) {
    renderForecast(estimate);
    $("chief-forecast-fallback").hidden = true;
  }
}

function setInvestment(value) {
  investment.value = value;
  if (amountCents(value) !== null) spendingFields.seedCents.value = value;
  refreshForecast();
  saveDraft();
}

async function saveFinanceStep(step) {
  const bankStep = step === "bank";
  const section = bankStep ? "bank" : "budget";
  const fields = bankStep ? bankFields : spendingFields;
  const values = Object.fromEntries(Object.entries(fields).map(([field, input]) => [field, input.value.trim()]));
  if (bankStep && Object.values(values).every(value => !value)) return;
  const payload = bankStep ? { ...values, bsb: values.bsb.replace("-", "") } : {
    seedCents: Math.round(Number(values.seedCents) * 100),
    reserveCents: Math.round(Number(values.reserveCents) * 100),
    reinvestPercent: Number(values.reinvestPercent),
    minimumReturnPercent: Number(values.minimumReturnPercent),
  };
  if (Object.entries(payload).every(([field, value]) => savedFinance[section]?.[field] === value) &&
      (section !== "budget" || savedFinance.budget.configured)) return;
  const changedBudget = section === "budget" && savedFinance.budget.configured;
  if (changedBudget && !confirm("Change the saved spending limits for the entire workspace?")) throw new Error("Spending limits were not changed.");
  saving = next.disabled = back.disabled = true;
  $("create-status").textContent = "Saving workspace settings…";
  try {
    await get("/api/payments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: section, ...payload, ...(changedBudget ? { confirmed: true } : {}) }),
    });
    savedFinance[section] = section === "budget" ? { ...payload, configured: true } : payload;
    if (section === "budget" && chief) investment.value = (payload.seedCents / 100).toFixed(2);
  } finally {
    saving = next.disabled = back.disabled = false;
    $("create-status").textContent = "";
  }
}

async function submit(event) {
  event.preventDefault();
  if (saving || uncertainId || !checkFields(current)) return;
  clearIssue();
  if (current !== "review") {
    if (current === "task") chooseTask();
    if (current === "bank" || current === "spending" || (current === "investment" && returnToReview)) {
      try {
        if (current === "investment" && !checkFields("spending")) return;
        await saveFinanceStep(current === "investment" ? "spending" : current);
      } catch (error) {
        issue.textContent = error.message;
        issue.hidden = false;
        return;
      }
    }
    const path = flow();
    const step = returnToReview ? "review" : path[path.indexOf(current) + 1];
    returnToReview = false;
    selectStep(step);
    saveDraft();
    return;
  }
  for (const step of ["instructions", "name", "connection"]) {
    const usable = step === "instructions" ? instructions.value.trim()
      : step === "name" ? name.value.trim() : legacyConnection ? validateKey()
        : chatGptConnection.connected;
    if (usable) continue;
    returnToReview = true;
    selectStep(step);
    checkFields(step);
    return;
  }
  const payload = Object.fromEntries(new FormData(form));
  delete payload.task;
  if (!legacyConnection) {
    delete payload.openRouterKey;
    payload.provider = planOnly ? "chatgpt" : "openai";
  }
  if (recordedApproval) {
    payload.proposalApproval = recordedApproval.approval;
    payload.provider = recordedApproval.provider;
  } else if (activeBusinessReview) {
    const [method, plan] = $("business-plan-choice").value.split(":").map(Number);
    payload.proposalApproval = {
      jobId: activeBusinessReview.jobId, fingerprint: activeBusinessReview.fingerprint, method, plan,
      lessonIds: [...$("business-plan-lessons").querySelectorAll("input[type=checkbox]:checked")].map(input => input.value),
    };
  }
  saving = next.disabled = back.disabled = true;
  uncertainId = payload.id;
  saveDraft();
  $("create-status").textContent = "Creating agent…";
  let responseSaved = false;
  try {
    const response = await fetch("/api/agents", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    if (response.status >= 500) throw new Error("Save could not be confirmed");
    uncertainId = undefined;
    if (!response.ok) {
      if (result.issue === "proposal-save") {
        issue.replaceChildren(result.error, el("p", "", link("Return to Chief of Staff", "/chief")));
        issue.hidden = false;
        return;
      }
      if (result.field === key.id) {
        returnToReview = true;
        selectStep("connection", false);
        key.setAttribute("aria-invalid", "true");
        const message = $("openrouter-key-error");
        message.textContent = "Check the OpenRouter key and try again.";
        message.hidden = false;
        key.focus();
        return;
      }
      showIssue(result.issue ?? "unknown", result.field);
      if (proposalId && response.status === 400 && !result.field) {
        issue.append(el("p", "", link("Reload the proposal", location.pathname)));
      }
      return;
    }
    key.value = "";
    responseSaved = true;
    clearDraft();
    const returnChat = new URLSearchParams(location.search).get("chat");
    const chiefPath = returnChat && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(returnChat) ? `/chief?chat=${encodeURIComponent(returnChat)}` : "/chief";
    const fromChief = new URLSearchParams(location.search).get("from") === "chief" || !!returnChat;
    location.assign(result.id === "chief-of-staff" ? "/chief" : proposalId && fromChief ? chiefPath : `${agentPath(result.id)}?created=1`);
  } catch {
    uncertainId = payload.id;
    showIssue("save-unconfirmed");
  } finally {
    saving = back.disabled = false;
    next.disabled = Boolean(uncertainId);
    $("create-status").textContent = "";
    if (!responseSaved) saveDraft();
  }
}

function renderSetupConnection() {
  $("legacy-connection").hidden = !legacyConnection;
  $("openai-connection").hidden = legacyConnection || planOnly;
  $("chatgpt-connection").hidden = legacyConnection;
  key.disabled = !legacyConnection;
  $("connection-title").textContent = legacyConnection ? "Connect OpenRouter" : "Connect ChatGPT";
  if (openAiConnection.connected) $("openai-connection-status").textContent = "GPT-6 Luna access checked.";
  $("review-edit-key").textContent = legacyConnection ? "Edit key" : "Edit connection";
  if (chatGptConnection.connected) {
    $("chatgpt-connection-status").textContent = `Connected as ${chatGptConnection.email} · ${chatGptConnection.model}`;
    $("chatgpt-sign-in").textContent = "Reconnect ChatGPT";
  } else if (!legacyConnection) {
    $("chatgpt-connection-status").textContent = "Not connected";
  }
}

function retirementControl(onError) {
  const retire = action("Retire unpublished approval", async () => {
    if (!confirm("Confirm no Worker was published. Retire this approval and release its unused reservation?")) return;
    retire.disabled = true;
    try {
      await get(`/api/playbook-proposals/${encodeURIComponent(proposalId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retire", approved: true }),
      });
      location.reload();
    } catch (error) {
      onError(error.message);
    } finally { retire.disabled = false; }
  }, "danger");
  return retire;
}

function showApprovalReview(message, canRetire, legacy) {
  const loading = $("setup-loading");
  loading.replaceChildren(message, " ", link("Open originating job", jobPath("chief-of-staff", proposalId)));
  if (canRetire) {
    loading.append(el("br"), meta(legacy
      ? "Retire the unused reservation, then ask the Chief of Staff for a new proposal if you still need this Worker."
      : "If you decide not to resume this unpublished setup, you can retire its saved approval."),
      el("br"), retirementControl(message => loading.append(el("br"), el("span", "", message))));
  } else if (legacy) {
    loading.append(el("br"), link("Review funding in Finance", "/finance?tab=growth"));
  }
}

async function init() {
  try {
    [chatGptConnection, openAiConnection] = await Promise.all([get("/api/chatgpt"), get("/api/openai")]);
    legacyConnection = chatGptConnection.fixture;
    if (proposalId) {
      const chiefAgent = await get("/api/agents/chief-of-staff");
      legacyProposal = chiefAgent.providerChain.includes("openrouter") && !chatGptConnection.fixture;
      legacyConnection = chatGptConnection.fixture && chiefAgent.providerChain.includes("openrouter");
      planOnly = chiefAgent.providerChain.includes("chatgpt") && !chiefAgent.providerChain.includes("openai");
    }
  } catch {
    $("chatgpt-connection-status").textContent = "Couldn’t check your connection. Reload this page to try again.";
  }
  if (chief && !legacyConnection) {
    try {
      const { mountOwnerSetup } = await import("./workspace-owner-setup.js");
      await mountOwnerSetup({ gmailNotice, showPlan });
    } catch {
      $("setup-layout").hidden = true;
      $("setup-loading").hidden = false;
      $("setup-loading").replaceChildren("Couldn’t load Chief of Staff setup. ", link("Try again", location.pathname));
    }
    return;
  }
  renderSetupConnection();
  if (!chief && !proposalId) {
    $("setup-layout").hidden = true;
    $("setup-loading").hidden = false;
    $("setup-loading").textContent = "Checking workspace…";
    try {
      const fleet = await get("/api/agents");
      if (!fleet.agents.length) {
        location.replace("/agents/new/chief-of-staff");
        return;
      }
    } catch {
      $("setup-loading").replaceChildren("Couldn’t check the workspace. ", link("Try again", location.pathname));
      return;
    }
    $("setup-loading").hidden = true;
    $("setup-layout").hidden = false;
  }
  if (chief) {
    $("setup-title").textContent = "Set up Chief of Staff";
    $("chief-mission").hidden = false;
    name.value = "Chief of Staff";
    id.value = "chief-of-staff";
    id.readOnly = true;
    instructions.readOnly = true;
    $("review-edit-instructions").hidden = true;
    $("review-money").hidden = false;
    $("setup-layout").hidden = true;
    $("setup-loading").hidden = false;
    $("setup-loading").textContent = "Loading workspace settings…";
    try {
      savedFinance = await get("/api/payments");
      fillFinanceFields();
      const { seedCents, reserveCents, reinvestPercent, minimumReturnPercent } = savedFinance.budget;
      instructions.value = chiefMission(seedCents, reserveCents, reinvestPercent, minimumReturnPercent);
    } catch {
      $("setup-loading").replaceChildren("Couldn’t load banking and spending settings. ", link("Try again", location.pathname));
      return;
    }
    $("setup-loading").hidden = true;
    $("setup-layout").hidden = false;
  }
  $("setup-back-link").textContent = "Exit setup";
  const practice = new URLSearchParams({ from: chief ? "chief" : proposalId ? "proposal" : "setup" });
  if (proposalId) practice.set("job", proposalId);
  for (const link of document.querySelectorAll("[data-setup-practice]")) link.href = `/jobs/practice?${practice}`;
  if (proposalId) {
    $("setup-title").textContent = "Review suggested agent";
    $("proposal-task").textContent = "The Chief of Staff suggested this agent. Review the plan before setup.";
    $("setup-back-link").href = "/inbox?group=proposals";
    $("setup-back-link").textContent = "Back to Inbox";
    $("setup-layout").hidden = true;
    $("setup-loading").hidden = false;
    $("setup-loading").textContent = "Loading proposal…";
    try {
      const proposal = await get(`/api/playbook-proposals/${encodeURIComponent(proposalId)}`);
      if (proposal.kind === "creation") {
        clearDraft();
        if (proposal.state === "created") {
          $("setup-loading").replaceChildren("This agent was already created. ", link("Open agent", agentPath(proposal.id)));
          return;
        }
        if (proposal.state === "retired") {
          $("setup-loading").replaceChildren("This Worker approval was retired. ",
            link("Open originating job", jobPath("chief-of-staff", proposalId)), " ",
            link("Return to Inbox", "/inbox?group=proposals"));
          return;
        }
        if (proposal.state === "needs_review") {
          const legacy = proposal.reason === "legacy_commitment";
          showApprovalReview(legacy
            ? `This older approval is missing the exact setup and can’t be resumed.${proposal.canRetire
              ? "" : " Check the originating job and the Worker’s funding before taking further action."}`
            : "The recorded Worker approval needs your review before setup can continue.", proposal.canRetire, legacy);
          return;
        }
        recordedApproval = proposal.request;
        if (recordedApproval.provider === "openrouter" && !chatGptConnection.fixture) {
          showApprovalReview("This recorded approval uses a legacy provider. Review a plan under the current spending policy.", proposal.canRetire);
          return;
        }
        legacyConnection = recordedApproval.provider === "openrouter" && chatGptConnection.fixture;
        planOnly = recordedApproval.provider === "chatgpt";
        renderSetupConnection();
        name.value = recordedApproval.name;
        id.value = recordedApproval.id;
        instructions.value = recordedApproval.instructions;
        name.readOnly = id.readOnly = instructions.readOnly = true;
        $("review-edit-instructions").hidden = $("review-edit-name").hidden = true;
        $("setup-title").textContent = "Resume approved agent setup";
        $("setup-layout").hidden = false;
        $("setup-loading").hidden = true;
        if (proposal.canRetire) discard.before(retirementControl(message => {
          issue.textContent = message;
          issue.hidden = false;
        }));
        selectStep("connection", false);
        return;
      }
      if (proposal.kind === "business" && legacyProposal) {
        $("setup-loading").replaceChildren("This plan used a legacy provider. New workers need a plan reviewed under the current spending policy. ",
          link("Open the originating job", jobPath("chief-of-staff", proposalId)));
        return;
      }
      name.value = proposal.name;
      instructions.value = proposal.instructions;
      updateId();
      if (proposal.kind === "business") renderBusinessReview({ ...proposal, jobId: proposalId });
      $("proposal-job-link").replaceChildren(link("Open the originating job", jobPath("chief-of-staff", proposalId)));
      $("proposal-job-link").hidden = false;
      $("setup-layout").hidden = false;
      $("setup-loading").hidden = true;
    } catch {
      $("setup-loading").replaceChildren("Couldn’t load the suggestion. ", link("Open its job", jobPath("chief-of-staff", proposalId)));
    }
  }
  defaults = Object.fromEntries(Object.entries(draftFields).map(([field, input]) => [field, input.value]));
  const draft = readDraft();
  for (const [field, input] of Object.entries(draftFields)) {
    const value = draft?.values?.[field];
    if (!input.readOnly && typeof value === "string") input.value = value;
  }
  if (chief) {
    if (amountCents(investment.value) === null) investment.value = defaults.investment;
    spendingFields.seedCents.value = investment.value;
  }
  idEdited = chief || draft?.idEdited === true;
  if (Object.hasOwn(tasks, draft?.task)) selectedTask = draft.task;
  else if (!chief && !proposalId && draft?.values?.instructions) selectedTask = "custom";
  form.elements.task.value = Object.hasOwn(tasks, draft?.choice) ? draft.choice : selectedTask;
  uncertainId = typeof draft?.uncertainId === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(draft.uncertainId)
    ? draft.uncertainId : undefined;
  key.value = "";
  const path = flow();
  const savedStep = draft?.step === "review" || Number(draft?.step) > 0 ? "connection"
    : chief && draft?.step === "instructions" ? "investment" : draft?.step;
  selectStep(!proposalId && path.includes(savedStep) ? savedStep : path[0], false);
  applyIdeas();
  if (uncertainId) {
    next.disabled = true;
    showIssue("save-unconfirmed");
  }
  saveDraft();
}

document.title = `${chief ? "Set up Chief of Staff" : proposalId ? "Review suggested agent" : "Create agent"} · Mako`;
$("idea-costs").append(...missionIdeas.filter(item => item.quote).map(item => el("li", "",
  `${item.label}: ${dollars.format(item.allowance / 100)} allowance, ${dollars.format(item.quote / 100)} example quote.`)));
budget.addEventListener("input", applyIdeas);
if (chief) {
  investment.addEventListener("input", () => setInvestment(investment.value));
  investmentSlider.addEventListener("input", () => setInvestment(Number(investmentSlider.value).toFixed(2)));
  $("chief-use-recommendation").addEventListener("click", () => {
    const reserve = amountCents(spendingFields.reserveCents.value) ?? savedFinance.budget.reserveCents;
    setInvestment((recommendedFunds(reserve) / 100).toFixed(2));
  });
  spendingFields.seedCents.addEventListener("input", () => {
    if (amountCents(spendingFields.seedCents.value) !== null) investment.value = spendingFields.seedCents.value;
    saveDraft();
  });
  spendingFields.reserveCents.addEventListener("input", updateSeedHint);
}
name.addEventListener("input", updateId);
id.addEventListener("input", () => { idEdited = true; });
form.addEventListener("input", event => {
  clearIssue();
  if (event.target.name === "task" || Object.values(draftFields).includes(event.target)) saveDraft();
});
key.addEventListener("blur", () => validateKey(key.getAttribute("aria-invalid") === "true"));
key.addEventListener("input", () => {
  if (key.getAttribute("aria-invalid") === "true") validateKey(true);
});
for (const [control, step] of [["review-edit-instructions", "instructions"], ["review-edit-name", "name"], ["review-edit-key", "connection"], ["review-edit-bank", "bank"], ["review-edit-spending", "spending"], ["review-edit-investment", "investment"]]) {
  $(control).addEventListener("click", () => {
    returnToReview = true;
    selectStep(step);
    ({ instructions, investment, name, connection: legacyConnection ? key : $("chatgpt-sign-in"), bank: bankFields.name, spending: spendingFields.seedCents })[step].focus();
  });
}
form.addEventListener("submit", submit);
form.noValidate = true;
back.addEventListener("click", () => {
  const path = flow();
  const previous = returnToReview ? "review" : path[path.indexOf(current) - 1];
  if (chief && returnToReview && ["investment", "spending"].includes(current)) fillFinanceFields();
  returnToReview = false;
  if (previous) selectStep(previous);
  saveDraft();
});
discard.addEventListener("click", () => {
  if (saving || uncertainId) return;
  for (const [field, input] of Object.entries(draftFields)) input.value = defaults[field];
  if (chief) fillFinanceFields();
  idEdited = chief;
  selectedTask = "prices";
  form.elements.task.value = selectedTask;
  returnToReview = false;
  key.value = "";
  key.type = "password";
  $("show-key").textContent = "Show key";
  $("show-key").setAttribute("aria-pressed", "false");
  validateKey();
  clearIssue();
  clearDraft();
  selectStep(flow()[0]);
  applyIdeas();
});
$("show-key").addEventListener("click", event => {
  const show = key.type === "password";
  key.type = show ? "text" : "password";
  event.currentTarget.textContent = show ? "Hide key" : "Show key";
  event.currentTarget.setAttribute("aria-pressed", String(show));
});
$("review-edit-connectors").addEventListener("click", () => {
  returnToReview = true;
  selectStep("optional-connections");
});
$("chatgpt-sign-in").addEventListener("click", async () => {
  saveDraft();
  const button = $("chatgpt-sign-in");
  button.disabled = true;
  try {
    const response = await fetch("/api/chatgpt/sign-in", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ returnPath: location.pathname }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    location.assign(result.url);
  } catch {
    $("chatgpt-connection-status").textContent = "Couldn’t start ChatGPT sign-in. Please try again.";
    button.disabled = false;
  }
});
addEventListener("pagehide", () => {
  key.value = "";
  for (const input of form.querySelectorAll("[data-connector-secret]")) input.value = "";
});
addEventListener("pageshow", event => {
  if (event.persisted && current === "review" && legacyConnection && !key.value && !uncertainId) {
    returnToReview = true;
    selectStep("connection");
  }
});
void init();
