export class SetupError extends Error {}
export function validDomain(value) {
  return typeof value === "string" && value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);
}

// This gateway uses catch-all routing for dynamically allocated inboxes.
// Only a dedicated Cloudflare zone can safely use that route.
export function checkRouting({ dns, settings, rules, catchAll, state }) {
  if (!Array.isArray(dns) || !Array.isArray(rules) || !settings) throw new SetupError("Incomplete routing observations.");
  if (rules.length) throw new SetupError("Existing named routing rules require manual review.");
  const owned = Boolean(state?.routingRequested);
  const safeRecord = record => {
    if (!owned) return false;
    if (record.type === "MX") return /^(?:route[1-3]\.mx\.cloudflare\.net)\.?$/i.test(record.content);
    if (record.type === "TXT") return /^"?v=spf1 include:_spf\.mx\.cloudflare\.net ~all"?$/i.test(record.content);
    return false;
  };
  if (dns.filter(r => r.type === "MX" || r.type === "TXT").some(r => !safeRecord(r))) {
    throw new SetupError("Existing MX or TXT records require manual review. Use a dedicated mail zone.");
  }
  if (settings.enabled && !owned) throw new SetupError("Email Routing is already enabled. Existing routing will not be changed.");
  if (catchAll?.enabled && !(owned && catchAll.actions?.length === 1 &&
      catchAll.actions[0].type === "worker" && catchAll.actions[0].value?.[0] === state.worker)) {
    throw new SetupError("An existing catch-all route requires manual review.");
  }
}

export function checkResources(state, account, zone, database, worker) {
  if (!state) {
    if (database || worker) throw new SetupError("A resource name is already in use.");
    return;
  }
  if (state.account !== account || state.zone !== zone) throw new SetupError("Saved setup belongs to another account or zone.");
  if (database && (!state.dbRequested || (state.dbId && state.dbId !== database.uuid))) {
    throw new SetupError("D1 ownership could not be confirmed.");
  }
  if (worker && !state.workerRequested) throw new SetupError("Worker ownership could not be confirmed.");
  if (state.dbId && !database) throw new SetupError("The saved D1 database is missing. Review the provider state.");
  if (state.deployed && !worker) throw new SetupError("The saved Worker is missing. Review the provider state.");
}
