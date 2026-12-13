import { aud, el, get, link } from "./workspace-ui.js";
import { action, label, meta, status as badge } from "./workspace-library.js";
import { amountCents, chiefMission, investmentForecast, recommendedFunds } from "./chief-forecast.js";
import { audNumber } from "./workspace-numbers.js";
import { ownerCapability, ownerTools } from "./workspace-owner-tools.js";
import { mandatePanel } from "./workspace-mandate.js";

const stages = ["connect", "invest", "enable", "launch"];
const draftKey = `archipelago.setup-draft:${location.pathname}`;
const chiefId = "chief-of-staff";
const chiefName = "Chief of Staff";
const launchPath = "/chief?launch=1";
const $ = id => document.getElementById(id);
const post = (path, body, timeout = 20_000) => get(path, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
});
const amount = cents => (cents / 100).toFixed(2);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const policy = budget => ({
  seedCents: budget.seedCents, reserveCents: budget.reserveCents,
  reinvestPercent: budget.reinvestPercent, minimumReturnPercent: budget.minimumReturnPercent,
});
const financeVersion = finance => ({ ...policy(finance.budget), configured: finance.budget.configured });
const bankLabel = bank => bank ? `Saved · account ending ${bank.accountNumber.slice(-4)}` : "Not set up";

function loadDraft() {
  try { return JSON.parse(sessionStorage.getItem(draftKey)); } catch { return null; }
}

function clearDraft() {
  try { sessionStorage.removeItem(draftKey); } catch {}
}

function stylesheet(href) {
  return new Promise((resolve, reject) => {
    const style = el("link");
    style.rel = "stylesheet";
    style.href = href;
    style.onload = resolve;
    style.onerror = () => { style.remove(); reject(new Error("Could not load setup styles.")); };
    document.head.append(style);
  });
}

function existingChief(fleet) {
  return fleet.agents.find(agent => agent.id === chiefId);
}

export async function mountOwnerSetup({ gmailNotice, showPlan }) {
  const draft = loadDraft();
  const fleet = await get("/api/agents");
  const pendingDraft = draft?.uncertainId === chiefId;
  const existing = existingChief(fleet);
  if (existing) {
    if (existing.state === "unavailable") throw new Error("Chief of Staff is present but could not be checked.");
    clearDraft();
    location.replace(pendingDraft ? launchPath : "/chief");
    return;
  }
  const [initialFinance] = await Promise.all([get("/api/payments"), stylesheet("/workspace-owner-setup.css")]);
  let finance = initialFinance;
  let chat;
  let api;
  let sales;
  let current = "connect";
  let busy = false;
  let pending = pendingDraft;
  let navigating = false;
  let launchReview;
  let displayedCapability;
  let renderForecast;
  let forecastLoading;
  let illustrationLoading;

  const layout = $("setup-layout");
  $("agent-form").replaceWith($("owner-setup-template").content.cloneNode(true));
  let mandateDraft = draft?.mandate;
  function onDraft(value) {
    mandateDraft = value;
    saveDraft();
  }
  let mandate = mandatePanel({ draft: mandateDraft, onDraft });
  $("owner-tools").before(el("section", "ws-panel ws-stack-small", el("h3", "", "Operating mandate"),
    el("p", "", "Confirmation saves separately, even if you exit setup. You can also review these terms in Settings."), mandate));
  $("setup-stages").classList.add("owner-setup-stages");
  const form = $("owner-setup-form");
  let pointerNavigation = false;
  form.addEventListener("click", event => { pointerNavigation = event.detail > 0; }, true);
  form.addEventListener("keydown", () => { pointerNavigation = false; });
  const next = $("owner-next");
  const back = $("owner-back");
  const status = $("owner-setup-status");
  const issue = $("owner-setup-error");
  const discard = $("owner-discard");
  const funds = $("owner-funds");
  const reserve = $("owner-reserve");
  const recommended = document.createElement("span");
  $("owner-recommended").append("Recommended ", recommended);
  const reinvest = $("owner-reinvest");
  const minimumReturn = $("owner-return");
  const fields = { investment: funds, reserve, reinvest, minimumReturn };
  const bankFields = { name: $("owner-bank-name"), bsb: $("owner-bank-bsb"), accountNumber: $("owner-bank-number") };
  const pages = new Map([...form.querySelectorAll("[data-owner-page]")].map(page => [page.dataset.ownerPage, page]));
  const tools = ownerTools($("owner-tools"), {
    onUpdate: state => { sales = state; updateCapability(); },
    onBusy: setBusy, saveDraft, gmailNotice,
  });

  $("setup-title").textContent = "Set up your Chief of Staff";
  document.title = "Set up your Chief of Staff · Archipelago";
  $("setup-back-link").textContent = "Exit setup";

  function fillFunds() {
    const budget = finance.budget;
    funds.value = amount(budget.configured || budget.seedCents > 0 ? budget.seedCents : recommendedFunds(budget.reserveCents));
    reserve.value = amount(budget.reserveCents);
    reinvest.value = String(budget.reinvestPercent);
    minimumReturn.value = String(budget.minimumReturnPercent);
    refreshForecast();
  }

  function saveDraft() {
    const values = Object.fromEntries(Object.entries(fields).map(([field, control]) => [field, control.value]));
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({
        version: 2, step: current, values, financeVersion: financeVersion(finance),
        mandate: mandateDraft,
        uncertainId: pending ? chiefId : undefined,
      }));
    } catch {}
    discard.hidden = current === "connect" || pending;
  }

  function showIssue(message, action) {
    issue.replaceChildren(el("p", "", message), action ?? null);
    issue.hidden = false;
  }

  function setBusy(value) {
    busy = value;
    updateControls();
  }

  function updateControls() {
    back.hidden = current === "connect";
    back.disabled = busy || pending;
    discard.disabled = busy || pending;
    next.disabled = busy || pending || navigating;
    next.textContent = ({
      connect: "Continue to invest", invest: "Save and continue",
      enable: ownerCapability(sales, prospectiveBank()).ready ? "Review launch" : "Continue with research only",
      launch: "Launch Archipelago",
    })[current];
  }

  function clearSecrets() {
    for (const control of form.querySelectorAll("[data-owner-secret], [data-connector-secret]")) control.value = "";
  }

  function selectStep(step, focus = true) {
    const index = stages.indexOf(step);
    const moving = pointerNavigation && current !== step;
    const direction = index > stages.indexOf(current) ? "forward" : "back";
    form.dataset.direction = moving ? direction : "instant";
    if (current !== step) clearSecrets();
    for (const [name, page] of pages) {
      page.toggleAttribute("data-leaving", moving && name === current);
      page.inert = name !== step;
      page.hidden = name !== step;
    }
    current = step;
    showPlan(stages, step, index);
    $("owner-step-caption").textContent = `Step ${index + 1} of ${stages.length}`;
    $("owner-progress").value = index;
    updateControls();
    if (step === "invest") refreshForecast();
    if (step === "enable") updateCapability();
    if (step === "launch") renderReview();
    if (focus) {
      pages.get(step).querySelector("h2").focus({ preventScroll: true });
      form.querySelector(".owner-setup-content").scrollTop = 0;
      document.body.scrollTop = 0;
    }
    saveDraft();
  }

  function providerBadge(control, value) {
    control.replaceChildren(!value ? badge("Unavailable", "failed")
      : value.connected ? badge("Connected", "success") : badge("Not connected", "attention"));
  }

  function paintConnections() {
    providerBadge($("owner-chat-badge"), chat);
    providerBadge($("owner-api-badge"), api);
    $("owner-chat-status").textContent = !chat ? "ChatGPT status could not be checked." : chat.connected
      ? `Connected as ${chat.email}${chat.model ? ` · ${chat.model}` : " · No eligible ChatGPT text model"}` : "";
    $("owner-chat-connect").textContent = chat?.connected ? "Reconnect ChatGPT" : "Continue with ChatGPT";
    $("owner-chat-connect").classList.toggle("button-quiet", chat?.connected === true);
    $("owner-api-status").textContent = !api ? "OpenAI API status could not be checked." : api.connected
      ? "GPT-6 Luna access checked." : "";
    const editor = $("owner-api-editor");
    editor.querySelector("summary").textContent = api?.connected ? "Replace saved API key" : "OpenAI API key";
    $("owner-api-save").textContent = api?.connected ? "Check and replace API key" : "Check and save API key";
    editor.open = !api?.connected;
  }

  async function refreshConnections() {
    [chat, api] = await Promise.all([get("/api/chatgpt").catch(() => null), get("/api/openai").catch(() => null)]);
    paintConnections();
    return Boolean(chat?.connected && api?.connected && !chat.fixture);
  }

  function refreshForecast() {
    const seedCents = amountCents(funds.value);
    const reserveCents = amountCents(reserve.value);
    audNumber(reserveCents === null ? null : recommendedFunds(reserveCents), recommended);
    $("owner-policy-summary").textContent = `${reserveCents === null ? "Invalid reserve" : aud(reserveCents) + " reserve"} · ${reinvest.value || "—"}% reinvest · ${minimumReturn.value || "—"}% return`;
    if (seedCents === null || reserveCents === null) {
      $("owner-forecast-summary").textContent = "Enter valid AUD amounts to estimate the scenario.";
      $("owner-forecast-visual").hidden = true;
      return;
    }
    const estimate = investmentForecast(seedCents, reserveCents);
    $("owner-forecast-summary").textContent = estimate.capacity
      ? `If ${estimate.capacity} hypothetical paid ${estimate.capacity === 1 ? "audit closes" : "audits close"}, up to ${aud(estimate.receipts)} in receipts. With no sales: ${aud(0)}.`
      : `No full audit allowance remains after the cash reserve. With no sales: ${aud(0)}.`;
    $("owner-forecast-visual").hidden = false;
    renderForecast?.(estimate);
  }

  function validatedPolicy() {
    for (const control of [funds, reserve]) control.setCustomValidity(amountCents(control.value) === null
      ? "Enter an AUD amount up to 1,000,000, with no more than two decimals." : "");
    for (const control of Object.values(fields)) {
      if (!control.checkValidity()) {
        const details = control.closest("details");
        if (details) details.open = true;
        control.reportValidity();
        control.focus();
        return null;
      }
    }
    return { seedCents: amountCents(funds.value), reserveCents: amountCents(reserve.value),
      reinvestPercent: Number(reinvest.value), minimumReturnPercent: Number(minimumReturn.value) };
  }

  function prospectiveBank() {
    const entries = Object.fromEntries(Object.entries(bankFields).map(([key, input]) => [key, input.value.trim()]));
    if (Object.values(entries).every(Boolean)) return entries;
    return finance.bank;
  }

  function bankInput() {
    const entries = Object.fromEntries(Object.entries(bankFields).map(([key, input]) => [key, input.value.trim()]));
    if (!Object.values(entries).some(Boolean)) return finance.bank;
    for (const [name, control] of Object.entries(bankFields)) {
      control.required = true;
      control.value = entries[name];
      if (!control.checkValidity()) {
        $("owner-bank-editor").open = true;
        control.reportValidity();
        control.focus();
        throw new Error("Enter all three valid bank details, or leave them blank to keep the saved details.");
      }
    }
    return { ...entries, bsb: entries.bsb.replace("-", "") };
  }

  function updateCapability() {
    const capability = ownerCapability(sales, prospectiveBank());
    $("owner-bank-status").textContent = bankLabel(finance.bank);
    $("owner-bank-status").dataset.tone = finance.bank ? "success" : "warn";
    $("owner-bank-editor").querySelector("summary").textContent = finance.bank ? "Edit receiving details" : "Add receiving details";
    if (!same(displayedCapability, capability)) {
      displayedCapability = capability;
      $("owner-capability").replaceChildren(
        badge(capability.ready ? "Business operations configured" : "Research-only launch", capability.ready ? "success" : "neutral"),
        el("p", "ws-meta", capability.ready
          ? "You still approve each commercial action."
          : "Your Chief can review local records and run authorized research."),
        capability.blockers.length ? el("ul", "owner-blockers", ...capability.blockers.map(blocker => el("li", "", blocker))) : null);
    }
    updateControls();
  }

  async function saveFinance(section, payload) {
    if (!payload) return;
    const matches = record => section === "budget"
      ? record.budget.configured && same(policy(record.budget), payload)
      : same(record.bank, payload);
    if (matches(finance)) return;
    let error;
    try { await post("/api/payments", { action: section, ...payload }); } catch (failure) { error = failure; }
    finance = await get("/api/payments");
    if (!matches(finance)) throw error ?? new Error("The saved settings could not be confirmed. Check them again before continuing.");
  }

  function reviewSnapshot() {
    return { policy: financeVersion(finance), bank: finance.bank, chat: chat?.connected ? { email: chat.email, model: chat.model } : null,
      api: api?.connected === true, capability: ownerCapability(sales, finance.bank),
      business: sales?.business?.connected ? { email: sales.business.email, active: sales.business.mailboxActive,
        allowed: sales.business.allowanceMills, reserved: sales.business.reservedMills, enabled: sales.business.enabled } : null,
      brave: sales?.brave?.state ?? null, gmail: sales?.gmailConnection?.state ?? null };
  }

  function row(name, value, step) {
    const edit = action("Edit", () => { void navigateTo(step); }, "quiet");
    edit.setAttribute("aria-label", `Edit ${name.toLowerCase()}`);
    return el("div", "owner-review-row",
      el("div", "", label(name), meta(value)),
      edit);
  }

  function renderReview() {
    launchReview = reviewSnapshot();
    const { seedCents, reserveCents, reinvestPercent, minimumReturnPercent } = finance.budget;
    const { capability, business } = launchReview;
    $("owner-review").replaceChildren(
      row("AI connections", `${chat?.connected ? `ChatGPT · ${chat.email}` : "ChatGPT not confirmed"}; ${api?.connected ? "GPT-6 Luna connected" : "OpenAI API not confirmed"}`, "connect"),
      row("Starting funds", `${aud(seedCents)} · ${aud(reserveCents)} protected reserve`, "invest"),
      row("Operating limits", `${reinvestPercent}% reinvestment · ${minimumReturnPercent}% minimum estimated return · US$10/month, US$0.02/request per agent`, "invest"),
      row("Business tools", business ? `Composio connected · US$${(business.allowed / 1000).toFixed(2)} total approved allowance${business.active ? ` · ${business.email}` : " · Inbox not active"}`
        : sales ? `Composio not connected · Brave ${launchReview.brave} · Gmail ${launchReview.gmail}` : "Status unavailable", "enable"),
      row("Receiving payments", bankLabel(finance.bank), "enable"),
      el("div", "ws-stack-small owner-review-capability", el("strong", "", capability.ready ? "Business operations configured" : "Research only"),
        capability.blockers.length ? el("ul", "owner-blockers", ...capability.blockers.map(blocker => el("li", "", blocker))) : null));
    $("owner-launch-note").textContent = capability.ready
      ? "Your Chief will review business records and the approved sales plan."
      : "Your Chief will research first and flag missing information or permissions.";
  }

  async function navigateTo(step) {
    if (busy || pending) return;
    setBusy(true);
    issue.hidden = true;
    try {
      if (step === "connect") await refreshConnections();
      if (step === "invest" && current === "launch") fillFunds();
      if (step === "enable") await tools.refresh();
      selectStep(step);
    } catch (error) { showIssue(error.message); }
    finally { setBusy(false); }
  }

  async function checkCreation() {
    setBusy(true);
    status.textContent = "Checking the saved Chief of Staff…";
    try {
      const found = existingChief(await get("/api/agents"));
      if (found?.state === "unavailable") throw new Error("The Chief record exists, but its current state could not be checked. Do not create another agent.");
      if (found) {
        navigating = true;
        clearDraft();
        location.replace(launchPath);
        return;
      }
      pending = false;
      saveDraft();
      showIssue("No Chief of Staff has been confirmed. You can retry the same setup.");
    } catch (error) {
      showRecovery(error.message);
    } finally {
      status.textContent = "";
      setBusy(false);
    }
  }

  function showRecovery(message = "Creation could not be confirmed. Check the saved Chief before retrying.") {
    pending = true;
    saveDraft();
    showIssue(message, action("Check creation", checkCreation));
    updateControls();
  }

  async function launch() {
    const reviewed = launchReview;
    const [connected, latestFinance, existingFleet] = await Promise.all([
      refreshConnections(), get("/api/payments"), get("/api/agents"), tools.refresh({ render: false }),
    ]);
    finance = latestFinance;
    const found = existingChief(existingFleet);
    if (found) {
      if (found.state === "unavailable") { showRecovery("The Chief record exists, but its current state is unavailable. Check creation before doing anything else."); return; }
      navigating = true;
      clearDraft();
      location.replace(launchPath);
      return;
    }
    if (!connected) {
      selectStep("connect");
      showIssue("Both ChatGPT and GPT-6 Luna API access are required before launch.");
      return;
    }
    if (!finance.budget.configured) {
      fillFunds();
      selectStep("invest");
      showIssue("Save your starting funds and operating limits before launch.");
      return;
    }
    renderReview();
    if (!same(reviewed, launchReview)) {
      showIssue("Saved settings or capabilities changed. Review the updated launch details before continuing.");
      return;
    }
    const { seedCents, reserveCents, reinvestPercent, minimumReturnPercent } = finance.budget;
    const instructions = chiefMission(seedCents, reserveCents, reinvestPercent, minimumReturnPercent) +
      "\n\nIf the tools, demand test, invoice identity or payment route are not ready, use the initial review to evaluate available evidence and identify the missing authorization. Treat the launch as research only while those prerequisites are missing. Do not manufacture customer evidence or spend beyond approved limits.";
    pending = true;
    saveDraft();
    status.textContent = "Creating Chief of Staff and queuing its first review…";
    try {
      const created = await post("/api/agents", { id: chiefId, name: chiefName, instructions, provider: "openai", launchAutopilot: true }, 12_000);
      if (created.id !== chiefId) throw new Error("The response did not confirm the Chief's identity.");
      navigating = true;
      clearDraft();
      location.assign(launchPath);
    } catch (error) {
      if (error.rejection) {
        pending = false;
        if (error.issue === "budget") {
          finance = await get("/api/payments");
          fillFunds();
          selectStep("invest");
        } else {
          await refreshConnections();
          selectStep("connect");
        }
        showIssue(error.message);
      } else if (!error.status || error.status >= 500 || error.status === 409) showRecovery();
      else {
        pending = false;
        saveDraft();
        showIssue(error.message);
      }
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || pending || navigating) return;
    const investment = current === "invest" ? validatedPolicy() : null;
    if (current === "invest" && !investment) return;
    if (current === "enable") {
      try { bankInput(); } catch (error) { showIssue(error.message); return; }
    }
    setBusy(true);
    pages.get(current).inert = true;
    const page = pages.get(current);
    status.textContent = current === "launch" ? "Checking launch settings…" : "Checking and saving setup…";
    issue.hidden = true;
    try {
      if (current === "connect") {
        if (!await refreshConnections()) {
          showIssue("Connect both ChatGPT and the capped OpenAI API before continuing.");
          return;
        }
        selectStep("invest");
      } else if (current === "invest") {
        await saveFinance("budget", investment);
        fillFunds();
        await tools.refresh();
        selectStep("enable");
      } else if (current === "enable") {
        await saveFinance("bank", bankInput());
        await tools.refresh({ render: false });
        selectStep("launch");
      } else await launch();
    } catch (error) { showIssue(error.message); }
    finally {
      page.inert = page.hidden;
      status.textContent = "";
      setBusy(false);
      if (!navigating) saveDraft();
    }
  });

  back.addEventListener("click", () => navigateTo(stages[stages.indexOf(current) - 1]));
  discard.addEventListener("click", () => {
    if (busy || pending) return;
    clearDraft();
    mandateDraft = undefined;
    const replacement = mandatePanel({ onDraft });
    mandate.replaceWith(replacement);
    mandate = replacement;
    clearSecrets();
    fillFunds();
    issue.hidden = true;
    selectStep("connect");
  });

  $("owner-provider-refresh").addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try { await refreshConnections(); } finally { setBusy(false); }
  });
  $("owner-chat-connect").addEventListener("click", async event => {
    if (busy) return;
    const control = event.currentTarget;
    control.disabled = true;
    setBusy(true);
    saveDraft();
    try {
      const result = await post("/api/chatgpt/sign-in", { returnPath: location.pathname });
      location.assign(result.url);
    } catch (error) {
      showIssue(error.message);
      control.disabled = false;
      setBusy(false);
    }
  });
  const apiKey = $("owner-api-key");
  const apiSave = $("owner-api-save");
  apiSave.addEventListener("click", async () => {
    if (busy) return;
    if (!apiKey.value.trim()) { apiKey.focus(); return; }
    const candidate = apiKey.value;
    apiKey.value = "";
    apiSave.disabled = apiKey.disabled = true;
    setBusy(true);
    $("owner-api-status").textContent = "Checking GPT-6 Luna access…";
    try {
      await post("/api/openai", { key: candidate });
      await refreshConnections();
    } catch (error) {
      await refreshConnections();
      showIssue(error.message);
    } finally {
      apiSave.disabled = apiKey.disabled = false;
      setBusy(false);
    }
  });
  apiKey.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); apiSave.click(); }
  });

  $("owner-use-recommendation").addEventListener("click", () => {
    funds.value = amount(recommendedFunds(amountCents(reserve.value) ?? finance.budget.reserveCents));
    refreshForecast();
    saveDraft();
  });
  form.addEventListener("input", event => {
    if (Object.values(fields).includes(event.target)) {
      refreshForecast();
      saveDraft();
    }
    if (Object.values(bankFields).includes(event.target)) updateCapability();
  });
  $("owner-forecast").addEventListener("toggle", () => {
    if (!$("owner-forecast").open || forecastLoading) return;
    forecastLoading = Promise.all([import("./chief-forecast-visual.js"), stylesheet("/chief-forecast-visual.css")])
      .then(([module]) => { renderForecast = module.mountForecast($("owner-forecast-visual")); refreshForecast(); })
      .catch(() => { forecastLoading = undefined; });
  });
  $("owner-illustration").addEventListener("toggle", () => {
    if (!$("owner-illustration").open || illustrationLoading) return;
    illustrationLoading = Promise.all([import("./owner-operating-model.js"), stylesheet("/kit/owner-operating-model.css"),
      stylesheet("/owner-operating-model-scene.css")])
      .then(([module]) => {
        const replay = module.mountOperatingModel($("owner-operating-model"));
        $("owner-replay").hidden = false;
        $("owner-replay").addEventListener("click", replay);
      })
      .catch(() => { illustrationLoading = undefined; });
  });
  addEventListener("pagehide", clearSecrets);
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    navigating = false;
    setBusy(false);
    $("owner-chat-connect").disabled = false;
    if (pending) void checkCreation();
    else void refreshConnections();
  });

  fillFunds();
  const migrated = { name: "connect", connection: "connect", investment: "invest", spending: "invest",
    bank: "enable", "optional-connections": "enable", review: "launch" };
  const restoredStep = stages.includes(draft?.step) ? draft.step : migrated[draft?.step];
  const compatibleDraft = draft?.version === 2 ? same(draft.financeVersion, financeVersion(finance)) : !finance.budget.configured;
  if (compatibleDraft) {
    for (const [field, control] of Object.entries(fields)) {
      if (typeof draft?.values?.[field] === "string") control.value = draft.values[field];
    }
    refreshForecast();
  }
  const connected = await refreshConnections();
  let step = !connected ? "connect" : restoredStep ?? "connect";
  if (!finance.budget.configured && ["enable", "launch"].includes(step)) step = "invest";
  if (pending) step = "launch";
  if (["enable", "launch"].includes(step)) await tools.refresh();
  if (!finance.bank) $("owner-bank-editor").open = true;
  $("setup-loading").hidden = true;
  layout.hidden = false;
  selectStep(step, false);
  if (pending) showRecovery();
}
