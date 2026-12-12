import { get } from "./workspace-ui.js";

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

function readSelection() {
  try {
    const value = JSON.parse(sessionStorage.getItem(preferenceKey) ?? "null");
    if (value && Object.hasOwn(names, value.provider) && typeof value.model === "string") {
      return { provider: value.provider, model: value.model };
    }
  } catch {}
  return undefined;
}

export function createChiefModelPicker({ onChange, onRefresh, returnPath }) {
  let notice = "";
  let selection = readSelection();
  let catalog;
  let pending;
  let locked = true;
  let workMode = "text";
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

  function choose(option) {
    selection = option ? { provider: option.provider, model: option.model } : undefined;
    try {
      if (selection) sessionStorage.setItem(preferenceKey, JSON.stringify(selection));
      else sessionStorage.removeItem(preferenceKey);
    } catch {}
    onChange();
  }

  async function connect() {
    if (connecting) return;
    connecting = true;
    notice = "Opening ChatGPT sign-in…";
    onChange();
    try {
      const result = await get("/api/chatgpt/sign-in", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnPath: returnPath() }),
      });
      try { sessionStorage.setItem(returnKey, "1"); } catch {}
      location.assign(result.url);
    } catch {
      connecting = false;
      notice = "Couldn’t start ChatGPT sign-in. Try again.";
      onChange();
    }
  }

  async function refreshAccountModels() {
    if (refreshing || connecting) return;
    refreshing = true;
    modelRefreshFailed = false;
    notice = "Checking ChatGPT account models…";
    onChange();
    let message = "";
    try {
      await get("/api/chatgpt/models", { method: "POST", signal: AbortSignal.timeout(30000) });
      await onRefresh();
    } catch (error) {
      modelRefreshFailed = error.status === 400;
      message = error.message || "Couldn’t refresh account models.";
    } finally {
      refreshing = false;
      notice = message;
      onChange();
    }
  }

  return {
    get selection() { return selection; },
    get available() { return Boolean(available()); },
    update(nextCatalog, state) {
      catalog = nextCatalog;
      pending = state.pending;
      locked = state.locked;
      workMode = state.workMode;
      try {
        if (catalog && !locked && sessionStorage.getItem(returnKey)) {
          sessionStorage.removeItem(returnKey);
          requestAnimationFrame(() => document.getElementById("chief-model-trigger")?.click());
        }
      } catch {}
      const current = selectedOption();
      const choice = current ?? (pending ? pending.modelSelection : selection);
      const provider = choice?.provider;
      const label = modelName(choice?.model);
      const effort = available() ? current?.effort === "none" ? "None" : "Default" : "Unavailable";
      const refresh = catalog?.options.some(option => option.provider === "chatgpt" &&
        (option.state === "available" || option.reason?.startsWith("No eligible"))) ? refreshAccountModels : undefined;
      const defaultNote = provider === "openai" && workMode === "files" ? "Authorized work · Capped API" :
        provider === "openai" && catalog?.defaultProvider === "chatgpt" ? "Capped API backup · ChatGPT unavailable" :
        provider === "chatgpt" && catalog?.fallbackAvailable ? "Preferred · Capped API backup" : "Configured default";
      return {
        kind: "chief", provider, label, locked, notice, refresh, connect, choose,
        summary: provider ? `${names[provider]} · ${label} · ${effort}` : "Models unavailable",
        busy: refreshing || connecting, reconnect: modelRefreshFailed,
        explicit: Boolean(selection), available: Boolean(available()),
        options: catalog?.options.map(option => ({
          ...option, label: modelName(option.model), account: names[option.provider],
          checked: sameChoice(option, current),
          note: option.reason || (!selection && sameChoice(option, current) ? defaultNote : ""),
        })),
      };
    },
  };
}
