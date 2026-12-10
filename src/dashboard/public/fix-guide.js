const keyUrl = "https://openrouter.ai/settings/keys";
const openRouterError = /^OpenRouter returned HTTP ([1-5]\d{2})\.$/i;

export function diagnose(error, missingProvider) {
  const status = Number(openRouterError.exec(error ?? "")?.[1]);
  const provider = "openrouter";
  if (missingProvider === provider || /^No OpenRouter key\b/i.test(error ?? "")) {
    return { kind: "key", title: "OpenRouter needs an API key", provider };
  }
  if (status === 401) return { kind: "key", title: "OpenRouter rejected the API key (401)", provider };
  if (status === 403) return { kind: "key", title: "OpenRouter denied access (403)", provider };
  if (status === 429) return { kind: "limit", title: "OpenRouter reached its rate limit (429)", provider };
  return { kind: "unknown", title: status ? `OpenRouter couldn't finish the request (${status})` : "This job stopped", provider: null };
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function fixNotice({ error, missingProvider, agent, onFixed }) {
  if (["chatgpt", "openai"].includes(missingProvider) || ["chatgpt", "openai"].includes(agent.providerChain?.[0])) {
    const notice = node("div", "", "fix-notice");
    notice.append(node("p", error || "Connect your AI provider.", "setup-error"));
    const connection = node("a", "Manage connection", "button");
    connection.href = `/agents/${encodeURIComponent(agent.id)}?tab=settings#providers`;
    notice.append(connection);
    return notice;
  }
  const issue = diagnose(error, missingProvider);
  return noticeFor(issue.title, () => openFixGuide(issue, { agent, error, onFixed }));
}

function noticeFor(title, open) {
  const notice = node("div", "", "fix-notice");
  notice.append(node("p", title, "setup-error"));
  const button = node("button", "Fix it", "button");
  button.type = "button";
  button.onclick = open;
  notice.append(button);
  return notice;
}

const setupFields = {
  "agent-name": ["Your agent needs a name", "Enter a short name, like Shop Helper."],
  "planning-budget": ["Enter a planning budget", "Use 0 or a positive USD amount with at most two decimal places, like 104.65."],
  "agent-instructions": ["Your agent needs instructions", "Tell it one thing to do, like Review my storefront."],
  "openrouter-key": ["Check your OpenRouter API key", "Paste the full OpenRouter key without spaces."],
  "agent-id": ["That workspace ID doesn’t work", "Start with a lowercase letter. Use letters, numbers, or hyphens, up to 32 characters."],
};

export function setupNotice({ code, field, onEdit, onCheck, onComplete }) {
  const [title, hint] = code === "id-taken"
    ? ["That workspace ID is taken", "Change the workspace ID. You can keep the display name."]
    : setupFields[field] ?? ({
      storage: ["Archipelago can’t save here", "Check that the Mac has space and can write to its data folder."],
      database: ["The local database couldn’t start", "Open Setup Help.html in the project folder and choose the database fix."],
      connection: ["Can’t reach Archipelago", "On the Mac running Archipelago, open Start Archipelago.command."],
      "fleet-connection": ["Can’t load agents", "On the Mac running Archipelago, open Start Archipelago.command."],
      "agent-connection": ["Can’t load this agent", "On the Mac running Archipelago, open Start Archipelago.command."],
      "save-unconfirmed": ["Couldn’t confirm that the agent was created", "Your answers are still here. Check whether your agent was saved before trying again."],
      "revenue-pause": ["New business workers are paused", "Open Revenue goals to see the missed or unverified USD deadline. Paid work can continue."],
      unknown: ["Couldn’t finish setup", "Open Setup Help.html in the project folder to check what’s blocking setup."],
    })[code] ?? ["Couldn’t finish setup", "Try again. If it still fails, open Setup Help.html."];
  const outcome = { title: "The dashboard is online", hint: code === "connection" ? "You can continue setup."
    : code === "fleet-connection" ? "Your agent list is up to date."
      : "Try saving again to check whether the issue is fixed. Nothing was submitted again.", done: true, onDone: onComplete };
  const steps = field ? [
    { title, hint, button: "Go to field", onDone: onEdit },
  ] : [
    { title, hint, button: "Continue" },
    { title: "Check again", hint: code === "save-unconfirmed" ? "This checks for your agent without creating it again."
       : code === "connection" || code === "agent-connection" || code === "fleet-connection" ? "Check after the dashboard says it’s ready."
        : "Check again after making that change.", button: "Check again", action: async () => {
      const link = await onCheck();
      if (code === "agent-connection") {
        Object.assign(outcome, link
          ? { title: "Agent reconnected", hint: "You’re back on this agent’s page." }
          : { title: "Agent not found", hint: "Choose an agent from Home.", link: "/#agents", linkText: "Choose an agent" });
        return;
      }
      if (code !== "save-unconfirmed") return;
      Object.assign(outcome, link
        ? { title: "An agent with this ID exists", hint: "Open it to confirm it’s yours. Don’t save it again.", link, linkText: "Open agent" }
        : { title: "No matching agent found", hint: "Return to setup and try saving again.", link: null });
    } },
    outcome,
  ];
  const codes = ["id-taken", "storage", "database", "connection", "fleet-connection", "agent-connection", "save-unconfirmed"];
  const safeCode = code === "field" && Object.hasOwn(setupFields, field) ? "setup-field"
    : codes.includes(code) ? code : "setup-unknown";
  return noticeFor(title, () => openSteps(steps, undefined, safeCode));
}

export function providersOffNotice(onCheck) {
  return noticeFor("Provider calls are off", () => openSteps([
    { title: "Choose whether to enable provider calls", hint: "Only enable real runs if you’re comfortable with your provider’s costs.", button: "Continue" },
    { title: "Restart with provider calls enabled", hint: "On the Mac running Archipelago, stop the dashboard. From the project folder, run this command only if you want to enable inference.",
      command: "ARCHIPELAGO_ALLOW_PAID=1 ./scripts/archipelago.sh dashboard", button: "Continue" },
    { title: "Check the dashboard setting", hint: "This checks the setting only. It won’t call your model provider.", button: "Check again", action: onCheck },
    { title: "Provider calls are enabled", hint: "Back in setup, review your job again when you’re ready. Nothing has run.", done: true },
  ], undefined, "providers-off"));
}

export async function readDashboardAction(url, options, action) {
  const testingModel = action === "test-model";
  const unconfirmed = "Couldn’t confirm the model test. Check provider usage before testing again.";
  let response, result;
  try {
    response = await fetch(url, testingModel ? { ...options, signal: AbortSignal.timeout(60000) } : options);
    result = await response.json();
  } catch (error) {
    if (testingModel) throw new Error(unconfirmed);
    throw error;
  }
  if (testingModel && !response.ok && result?.issue === "model-test-unconfirmed") {
    throw new Error(unconfirmed);
  }
  return { response, result };
}

function openFixGuide(issue, { agent, error, onFixed }) {
  const managed = agent.credentials?.some(credential => credential.provider === issue.provider && credential.source === "managed");
  async function check(action, key = "") {
    const { response, result } = await readDashboardAction(`/api/agents/${encodeURIComponent(agent.id)}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: issue.provider, key }),
    }, action);
    if (!response.ok) {
      if (result.error === "Enable paid inference before running a model test.") {
        throw new Error("Enable paid inference to test the model.");
      }
      const code = /HTTP (401|403|429)\b/.exec(result.error ?? "")?.[1];
      if (code) throw new Error(diagnose(`${issue.provider} returned HTTP ${code}.`).title);
      throw new Error("Could not check yet. Try again or check the provider dashboard.");
    }
  }

  const steps = issue.kind === "key" ? [
    { title: "Open OpenRouter", hint: issue.title, link: keyUrl, linkText: "Open API keys", button: "Continue" },
    managed
      ? { title: "Paste a new API key", hint: "Create a key with access to this agent’s model.", input: true, button: "Check and save", action: key => check("replace-key", key) }
      : { title: "Update the saved key", hint: "Replace the key on your server, then check it here.", button: "Check key", action: () => check("test-key") },
    { title: managed ? "New key saved" : "Key accepted", hint: "No job was restarted.", done: true },
  ] : issue.kind === "limit" ? [
    { title: "Check the rate limit", hint: issue.title, link: keyUrl, linkText: "Open OpenRouter", button: "Continue" },
    { title: "Wait for the limit to reset", hint: "When it resets, check the connection. The model test may cost money.", button: "Test model", action: () => check("test-model") },
    { title: "The model responded", hint: "No job was restarted.", done: true },
  ] : [
    { title: issue.title, hint: "See what stopped the job before trying again.", button: "Show details" },
    { title: "Review the error", hint: error || "No extra details were recorded.", done: true },
  ];
  const status = openRouterError.exec(error ?? "")?.[1];
  const safeCode = status ? `openrouter-http-${status}` : issue.kind === "key" ? "provider-key" : "job-stopped";
  openSteps(steps, onFixed, safeCode);
}

function openSteps(steps, onFixed, safeCode) {
  const dialog = node("dialog", "", "agent-dialog cloud-scene fix-dialog");
  const pane = node("div", "", "setup-pane");
  const header = node("header", "", "setup-header");
  const label = node("span", "Fix this error", "brand");
  label.id = "fix-guide-label";
  dialog.setAttribute("aria-labelledby", label.id);
  const cancel = node("button", "Close", "setup-quiet");
  cancel.type = "button";
  cancel.onclick = () => dialog.close();
  header.append(label, cancel);
  const form = node("form", "", "focus-panel");
  const footer = node("div", "", "setup-progress");
  const caption = node("p");
  const progress = node("progress");
  progress.setAttribute("aria-label", "Repair progress");
  footer.append(caption, progress);
  const copy = node("button", "Copy error details", "button button-quiet");
  copy.type = "button";
  const copyStatus = node("p", "", "finance-muted");
  copyStatus.setAttribute("role", "status");
  copy.onclick = async () => {
    const details = `Code: ${safeCode}\nRepair step: ${index + 1} of ${steps.length}`;
    try {
      await navigator.clipboard.writeText(details);
      copyStatus.textContent = "Copied error details.";
    } catch {
      copyStatus.textContent = `Copy these details: ${details}`;
    }
  };
  if (safeCode) footer.append(copy, copyStatus);
  pane.append(header, form, footer);
  dialog.append(pane);

  let index = 0;
  let busy = false;
  function render() {
    const step = steps[index];
    copyStatus.textContent = "";
    caption.textContent = `Step ${index + 1} of ${steps.length}`;
    progress.max = steps.length;
    progress.value = index + 1;
    const section = node("section", "", "setup-page");
    const title = node("h2", step.title);
    title.tabIndex = -1;
    section.append(title, node("p", step.hint));
    if (step.link) {
      const link = node("a", step.linkText, "button");
      link.href = step.link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      section.append(link);
    }
    if (step.command) section.append(node("pre", step.command, "workspace-preview"));
    let input;
    if (step.input) {
      input = node("input");
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = 4096;
      input.required = true;
      input.setAttribute("aria-label", "New API key");
      section.append(input);
    }
    const actions = node("div", "", "setup-actions");
    const next = node("button", step.done ? "Done" : step.button, "button button-primary");
    next.type = "submit";
    actions.append(next);
    if (index && !step.done) {
      const back = node("button", "Back", "setup-quiet");
      back.type = "button";
      back.onclick = () => { index--; render(); };
      actions.append(back);
    }
    const status = node("p", "", "setup-status");
    status.setAttribute("role", "status");
    form.replaceChildren(section, actions, status);
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      if (step.done || step.onDone) {
        dialog.close();
        step.onDone?.();
        return;
      }
      if (step.action) {
        busy = true;
        for (const control of pane.querySelectorAll("button, input")) control.disabled = true;
        status.textContent = "Checking…";
        try {
          await step.action(input?.value.trim());
          if (input) input.value = "";
        } catch (caught) {
          status.textContent = caught?.message || "Could not check yet. Try again.";
          return;
        } finally {
          busy = false;
          for (const control of pane.querySelectorAll("button, input")) control.disabled = false;
        }
      }
      index++;
      render();
      if (step.action) void Promise.resolve(onFixed?.()).catch(() => {});
    };
    title.focus();
  }
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  render();
}
