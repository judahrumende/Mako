import { button, el, get } from "./workspace-ui.js";

const keys = { contextKind: "kind", contextId: "id", contextAgent: "agentId",
  contextDecisionKind: "decisionKind", contextRevision: "revision" };
const all = { label: "All businesses", scope: { kind: "portfolio" } };

function reference(params) {
  const query = new URLSearchParams();
  for (const [key, field] of Object.entries(keys)) {
    for (const value of params.getAll(key)) query.append(field, value);
  }
  return query;
}

export function keepCommandContext(url, params = new URLSearchParams(location.search)) {
  for (const key of Object.keys(keys)) {
    url.searchParams.delete(key);
    for (const value of params.getAll(key)) url.searchParams.append(key, value);
  }
  return url;
}

function contextUrl(choice) {
  const url = keepCommandContext(new URL(location.href), new URLSearchParams());
  if (!choice || choice === all) return url;
  const { scope, contextRevision, contextAgent } = choice;
  const params = url.searchParams;
  const decision = ["sales", "purchase", "proposal"].includes(scope.recordType);
  params.set("contextKind", decision ? "decision" : scope.recordType ?? "business");
  if (decision) params.set("contextDecisionKind", scope.recordType);
  params.set("contextId", scope.recordId ?? scope.businessId);
  if (contextAgent) params.set("contextAgent", contextAgent);
  params.set("contextRevision", contextRevision);
  return url;
}

export function mountCommandScope(form, params, update, announce, currentChat) {
  if (!reference(params).size && !document.querySelector('meta[name="chief-local-commands"]')) return;
  const select = el("select", "chief-control");
  select.id = "chief-command-scope";
  select.setAttribute("aria-label", "Question scope");
  const notice = el("span", "chief-scope-notice");
  notice.setAttribute("role", "status");
  const remove = button("Remove context", () => choose(selected?.parent ?? all), "chief-control");
  const refresh = button("Refresh context", () => load(new URLSearchParams(location.search), true), "chief-control");
  const region = el("div", "chief-scope", select, remove, refresh, notice);
  form.before(region);
  let selected, choices, blocked, generation = 0;
  let lastReference = reference(params).toString();
  function render() {
    lastReference = reference(new URLSearchParams(location.search)).toString();
    choices = selected?.parent ? [selected.parent, selected] : [all, ...businesses];
    if (selected && !choices.includes(selected)) choices.push(selected);
    select.replaceChildren(...choices.map((choice, index) => new Option(choice.label, String(index))));
    select.selectedIndex = choices.indexOf(selected);
    select.title = selected.label;
    select.disabled = false;
    remove.hidden = selected === all;
    refresh.hidden = true;
    notice.textContent = "";
    blocked = false;
    update();
  }
  function unavailable(message) {
    select.replaceChildren(new Option("Context unavailable"));
    select.disabled = true;
    remove.hidden = refresh.hidden = false;
    notice.textContent = message;
    selected = null;
    blocked = true;
  }
  let businesses = [];
  function choose(choice) {
    generation++;
    selected = choice;
    history.pushState(history.state, "", contextUrl(choice));
    render();
    announce("Now viewing " + selected.label + ".");
    if (remove.hidden || document.activeElement !== remove) select.focus({ preventScroll: true });
    if (selected === all && !businesses.length) {
      const token = generation;
      get("/api/chief/context").then(result => {
        if (generation !== token) return;
        businesses = result.businesses;
        render();
      }).catch(() => { if (generation === token) notice.textContent = "Business list unavailable."; });
    }
  }
  select.addEventListener("change", () => choose(choices[select.selectedIndex]));
  async function load(params, fresh = false) {
    const token = ++generation;
    const query = reference(params);
    lastReference = query.toString();
    if (fresh) query.delete("revision");
    blocked = Boolean(query.size);
    selected = blocked ? null : all;
    select.replaceChildren(new Option(blocked ? "Checking context…" : all.label));
    select.disabled = remove.hidden = refresh.hidden = true;
    notice.textContent = "";
    if (token > 1) update();
    try {
      const result = await get("/api/chief/context?" + query);
      if (generation !== token) return;
      if (query.size) {
        selected = result;
        history.replaceState(history.state, "", contextUrl(selected));
      } else businesses = result.businesses;
      render();
      if (fresh) {
        announce("Now viewing " + selected.label + ".");
        select.focus({ preventScroll: true });
      }
    } catch (error) {
      if (generation !== token) return;
      if (blocked) unavailable(error.message);
      else notice.textContent = "Business list unavailable.";
      update();
    }
  }
  window.addEventListener("popstate", () => {
    if (location.pathname !== "/chief" || form.getRootNode() !== document) return;
    const url = new URL(location.href);
    const next = url.searchParams;
    // Scope history can predate the first message. It still belongs to the
    // conversation admitted in this document, even after another reload.
    const chat = currentChat();
    if (chat && next.get("new") === "1" && !next.has("chat")) {
      next.delete("new");
      next.set("chat", chat);
      history.replaceState(history.state, "", url);
    }
    if (reference(next).toString() !== lastReference) void load(next);
  });
  void load(params);
  return {
    get blocked() { return blocked; },
    get selection() {
      if (selected && selected !== all) {
        const { scope, contextRevision, contextAgent } = selected;
        return { scope, contextRevision, contextAgent };
      }
    },
    // The existing New chat path creates an empty conversation before admission.
    // Check the exact revision first. Admission repeats this check after replay lookup.
    async confirmCurrent() {
      const token = generation;
      const query = reference(contextUrl(selected).searchParams);
      blocked = true;
      update();
      try {
        await get("/api/chief/context?" + query);
        return generation === token;
      } catch (error) {
        if (generation === token) unavailable(error.message);
        return false;
      } finally {
        if (generation === token && selected) blocked = false;
        update();
      }
    },
    recheck() { return load(new URLSearchParams(location.search)); },
  };
}
