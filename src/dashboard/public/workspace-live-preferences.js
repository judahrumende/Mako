function read(key) {
  try { return localStorage.getItem(`archipelago.live.${key}`); } catch { return null; }
}

export function remember(key, value) {
  try { localStorage.setItem(`archipelago.live.${key}`, value); } catch {}
}

export function preference(key, options, fallback) {
  const saved = read(key);
  return Object.hasOwn(options, saved) ? saved : fallback;
}

function scope(params) {
  const result = new URLSearchParams();
  for (const key of ["business", "compare"]) {
    for (const id of params.getAll(key)) {
      if (/^[a-z][a-z0-9-]{0,31}$/.test(id) && id !== "chief-of-staff") result.append(key, id);
    }
  }
  return result;
}

export function rememberScope() {
  remember("scope", scope(new URLSearchParams(location.search)).toString());
}

export function pruneScope(workers) {
  const saved = read("scope");
  if (!saved) return;
  const params = scope(new URLSearchParams(saved));
  for (const [key, id] of [...params]) if (!workers.has(id)) params.delete(key, id);
  if (params.toString() !== saved) remember("scope", params.toString());
}

const url = new URL(location.href);
export const linkedScope = url.hash === "#working" || ["agent", "business", "compare"].some(key => url.searchParams.has(key));
if (!linkedScope) {
  const saved = scope(new URLSearchParams(read("scope") ?? ""));
  for (const [key, id] of saved) url.searchParams.append(key, id);
  if (saved.size) history.replaceState(history.state, "", url);
}
