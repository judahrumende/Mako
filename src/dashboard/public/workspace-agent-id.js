export function agentIdFromLocation() {
  const query = new URLSearchParams(location.search).get("agent");
  const match = /^\/agents\/([a-z][a-z0-9-]{0,31})$/.exec(location.pathname);
  const candidate = match?.[1] ?? query;
  return candidate && /^[a-z][a-z0-9-]{0,31}$/.test(candidate) ? candidate : null;
}
