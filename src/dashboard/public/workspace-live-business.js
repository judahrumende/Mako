import { observeChiefOverview } from "./workspace-activity.js";
import { linkedScope, pruneScope, rememberScope } from "./workspace-live-preferences.js";
import { get } from "./workspace-ui.js";

const changes = new EventTarget();

export function selectedBusiness() {
  return new URLSearchParams(location.search).get("business");
}

export function onBusinessChange(listener) {
  changes.addEventListener("change", listener);
}

function replaceBusiness(id) {
  const url = new URL(location.href);
  url.searchParams.delete("agent");
  if (id === null) url.searchParams.delete("business");
  else url.searchParams.set("business", id);
  history.replaceState(history.state, "", url);
  changes.dispatchEvent(new Event("change"));
}

const initial = new URLSearchParams(location.search);
if (initial.has("agent") || initial.has("business")) {
  replaceBusiness(initial.get("business") || initial.get("agent") || null);
}

export function selectBusiness(id) {
  if (id !== selectedBusiness()) replaceBusiness(id);
  rememberScope();
}

export function reconcileBusinesses(workers) {
  pruneScope(workers);
  if (!linkedScope && !workers.has(selectedBusiness())) replaceBusiness(null);
}

export function observeBusinessData(path, { query, clear, update }) {
  let pending;
  async function refresh() {
    if (pending || document.hidden) return;
    const params = new URLSearchParams(query?.());
    const business = selectedBusiness();
    if (business !== null) params.set("agent", business);
    const read = get(params.size ? `${path}?${params}` : path);
    pending = read;
    const data = await read.catch(() => null);
    if (pending !== read) return;
    pending = undefined;
    update(data);
  }

  function reset() {
    pending = undefined;
    clear();
    void refresh();
  }

  onBusinessChange(reset);
  observeChiefOverview(refresh, () => 5000);
  return reset;
}
