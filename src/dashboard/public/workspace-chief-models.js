import { button, el, get, workspaceIcon as glyph } from "./workspace-ui.js";

const preferenceKey = "archipelago.chief.model-selection.v1";
const returnKey = "archipelago.chief.model-picker.return";
const names = { openrouter: "OpenRouter", openai: "OpenAI API", chatgpt: "ChatGPT" };
const sameChoice = (a, b) => a?.provider === b?.provider && a?.model === b?.model;

function modelName(model) {
  if (!model) return "Model unavailable";
  if (model === "z-ai/glm-5.3-flash") return "GLM 5.3 Flash";
  return model.startsWith("gpt-")
    ? model.replace(/^gpt-/, "GPT-").replace(/-([a-z][a-z0-9]*)/g, (_, word) => ` ${word[0].toUpperCase()}${word.slice(1)}`)
    : model;
}

function effortName(option) {
  return option?.effort === "none" ? "None" : "Default";
}

function mark(provider) {
  const node = el("span", "chief-model-mark");
  node.dataset.provider = provider || "unknown";
  node.setAttribute("aria-hidden", "true");
  return node;
}

function readSelection() {
  try {
    const value = JSON.parse(sessionStorage.getItem(preferenceKey) ?? "null");
    if (value && Object.hasOwn(names, value.provider) && typeof value.model === "string") {
      return { provider: value.provider, model: value.model };
    }
  } catch {}
  return undefined;
}

export function createChiefModelPicker({ trigger, dialog, onChange, onRefresh, returnPath }) {
  const list = dialog.querySelector(".chief-model-options");
  const notice = dialog.querySelector(".chief-model-notice");
  const close = dialog.querySelector("[data-model-close]");
  let selection = readSelection();
  let catalog;
  let pending;
  let locked = true;
  let workMode = "text";
  let signature;
  let connecting = false;
  let refreshing = false;
  let modelRefreshFailed = false;

  const selectedOption = () => {
    const choice = pending ? pending.modelSelection : selection;
    if (choice) return catalog?.options.find(option => sameChoice(option, choice));
    if (workMode === "files" && catalog?.defaultProvider === "chatgpt" && catalog.canAuthorizeWork) {
      return catalog.options.find(option => option.provider === "openai" && option.state === "available");
    }
    const preferred = catalog?.options.find(option => option.provider === catalog.defaultProvider && option.model === catalog.defaultModel);
    return preferred?.state === "available" || !catalog?.fallbackAvailable ? preferred
      : catalog.options.find(option => option.provider === "openai" && option.state === "available");
  };

  function available() {
    const option = selectedOption();
    if (option?.state === "available") return true;
    return !(pending ? pending.modelSelection : selection) && catalog?.defaultProvider === "chatgpt" &&
      catalog.fallbackAvailable;
  }

  function renderTrigger() {
    const choice = pending ? pending.modelSelection : selection;
    const option = selectedOption();
    const provider = option?.provider ?? choice?.provider;
    const model = option?.model ?? choice?.model;
    const label = modelName(model);
    const effort = catalog && !available() ? "Unavailable" : option ? effortName(option) : "";
    const summary = provider ? `${names[provider]} · ${label}${effort ? ` · ${effort}` : ""}` : "Models unavailable";
    if (trigger.dataset.summary !== summary) {
      trigger.dataset.summary = summary;
      const chevron = glyph("next");
      chevron.classList.add("chief-model-chevron");
      trigger.replaceChildren(mark(provider),
        ...(provider === "chatgpt" || provider === "openai" ? [el("span", "chief-model-provider", provider === "chatgpt" ? "ChatGPT" : "API")] : []),
        el("span", "chief-model-label", label), effort ? el("span", "chief-model-effort", effort) : document.createTextNode(""), chevron);
      trigger.title = summary;
      trigger.setAttribute("aria-label", `Choose model: ${summary}`);
    }
    trigger.disabled = locked;
    trigger.dataset.unavailable = String(!available());
  }

  function choose(option) {
    selection = option ? { provider: option.provider, model: option.model } : undefined;
    try {
      if (selection) sessionStorage.setItem(preferenceKey, JSON.stringify(selection));
      else sessionStorage.removeItem(preferenceKey);
    } catch {}
    dialog.close();
    onChange();
  }

  async function connect() {
    if (connecting) return;
    connecting = true;
    renderList();
    notice.textContent = "Opening ChatGPT sign-in…";
    try {
      const result = await get("/api/chatgpt/sign-in", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnPath: returnPath() }),
      });
      try { sessionStorage.setItem(returnKey, "1"); } catch {}
      location.assign(result.url);
    } catch {
      connecting = false;
      renderList();
      notice.textContent = "Couldn’t start ChatGPT sign-in. Try again.";
    }
  }

  async function refreshAccountModels() {
    if (refreshing || connecting) return;
    refreshing = true;
    modelRefreshFailed = false;
    renderList();
    notice.textContent = "Checking ChatGPT account models…";
    let message = "";
    try {
      await get("/api/chatgpt/models", { method: "POST", signal: AbortSignal.timeout(30000) });
      await onRefresh();
    } catch (error) {
      modelRefreshFailed = error.status === 400;
      message = error.message || "Couldn’t refresh account models.";
    } finally {
      refreshing = false;
      renderList();
      notice.textContent = message;
    }
  }

  function renderList() {
    const next = JSON.stringify([catalog, selection, workMode, connecting, refreshing, modelRefreshFailed]);
    if (next === signature) return;
    signature = next;
    const focused = dialog.contains(document.activeElement) ? document.activeElement.dataset.modelKey : null;
    if (!catalog) {
      list.replaceChildren(el("p", "chief-model-empty", "Model availability is unavailable. Refresh the workspace and try again."));
      if (focused) close.focus({ preventScroll: true });
      return;
    }
    const current = selectedOption();
    const providers = [...new Set([catalog.defaultProvider, ...catalog.options.map(option => option.provider)])];
    const sections = providers.map(provider => {
      const heading = el("h3", "", names[provider]);
      const section = el("section", "chief-model-section", heading);
      const options = catalog.options.filter(option => option.provider === provider);
      for (const option of options) {
        if (option.state === "connect") {
          const connectButton = button(el("span", "chief-model-option-title", mark("chatgpt"), "Connect ChatGPT"), connect, "chief-model-option");
          connectButton.disabled = connecting;
          connectButton.dataset.modelKey = "connect";
          section.append(connectButton, el("p", "chief-model-empty", option.reason));
          continue;
        }
        const checked = sameChoice(option, current);
        const row = button(el("span", "chief-model-option-title", mark(provider), el("span", "", modelName(option.model))),
          () => choose(option), "chief-model-option");
        row.setAttribute("role", "radio");
        row.setAttribute("aria-checked", String(checked));
        row.disabled = option.state !== "available";
        row.dataset.modelKey = `${provider}:${option.model}`;
        row.append(el("span", "chief-model-effort", effortName(option)), checked ? glyph("check") : el("span", "chief-model-check-space"));
        row.setAttribute("aria-label", `${modelName(option.model)} · ${names[provider]} · ${effortName(option)}`);
        section.append(row);
        if (option.state !== "available") section.append(el("p", "chief-model-empty", option.reason));
        else if (checked && !selection) section.append(el("p", "chief-model-empty",
          provider === "openai" && workMode === "files" ? "Authorized work · Capped API" :
            provider === "openai" && catalog.defaultProvider === "chatgpt" ? "Capped API backup · ChatGPT unavailable" :
            provider === "chatgpt" && catalog.fallbackAvailable ? "Preferred · Capped API backup" : "Configured default"));
      }
      if (provider === "chatgpt" && options.some(option => option.state === "available" || option.reason?.startsWith("No eligible"))) {
        const refresh = button("Refresh account models", refreshAccountModels, "chief-model-reset");
        refresh.dataset.modelKey = "refresh";
        refresh.disabled = connecting || refreshing;
        section.append(refresh);
        if (modelRefreshFailed) section.append(button("Reconnect ChatGPT", connect, "chief-model-reset"));
      }
      return section;
    });
    if (selection) {
      const reset = button("Use configured default", () => choose(), "chief-model-reset");
      reset.dataset.modelKey = "default";
      sections.push(reset);
      if (!available()) sections.unshift(el("p", "chief-model-empty", "Your saved selection is unavailable. Choose an available model."));
    }
    list.replaceChildren(...sections);
    if (focused) (list.querySelector(`[data-model-key="${CSS.escape(focused)}"]:not(:disabled)`) ?? close).focus({ preventScroll: true });
  }

  function open() {
    if (locked || dialog.open) return;
    const bounds = trigger.getBoundingClientRect();
    dialog.style.setProperty("--model-picker-right", `${Math.max(8, innerWidth - bounds.right)}px`);
    dialog.style.setProperty("--model-picker-bottom", `${Math.max(8, Math.min(innerHeight / 2, innerHeight - bounds.top + 8))}px`);
    renderList();
    trigger.setAttribute("aria-expanded", "true");
    dialog.showModal();
    (list.querySelector('[aria-checked="true"]:not(:disabled)') ?? list.querySelector("button:not(:disabled)") ?? close).focus({ preventScroll: true });
    notice.textContent = "";
    if (catalog?.options.some(option => option.provider === "chatgpt" && (option.state === "available" || option.reason?.startsWith("No eligible")))) void refreshAccountModels();
  }

  trigger.addEventListener("click", open);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    trigger.setAttribute("aria-expanded", "false");
    if (!trigger.disabled) trigger.focus({ preventScroll: true });
  });
  list.addEventListener("keydown", event => {
    const controls = [...list.querySelectorAll("button:not(:disabled)")];
    const index = controls.indexOf(document.activeElement);
    if (index < 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : controls.length - 1)) % controls.length;
    controls[target].focus();
  });
  return {
    get selection() { return selection; },
    get available() { return Boolean(available()); },
    update(nextCatalog, state) {
      catalog = nextCatalog;
      pending = state.pending;
      locked = state.locked;
      workMode = state.workMode;
      renderTrigger();
      if (locked && dialog.open) dialog.close();
      else if (dialog.open) renderList();
      try {
        if (catalog && !locked && sessionStorage.getItem(returnKey)) {
          sessionStorage.removeItem(returnKey);
          requestAnimationFrame(open);
        }
      } catch {}
    },
  };
}
