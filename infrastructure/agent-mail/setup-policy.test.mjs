import test from "node:test";
import assert from "node:assert/strict";
import { validDomain, checkRouting, checkResources } from "./setup-policy.mjs";

const clean = { dns: [], settings: { enabled: false }, rules: [], catchAll: { enabled: false } };
const state = { account: "account", zone: "zone", worker: "archipelago-mail-012345abcdef", routingRequested: true };

test("requires a valid dedicated zone name", () => {
  for (const domain of ["mail.example.com", "example.com"]) assert.equal(validDomain(domain), true);
  for (const domain of ["localhost", "https://example.com", "*.example.com", "a..com", "EXAMPLE.COM"]) assert.equal(validDomain(domain), false);
});
test("rejects existing mail, SPF, routing and conflicting catch-all", () => {
  assert.doesNotThrow(() => checkRouting(clean));
  for (const dns of [[{ type: "MX", content: "mail.example.com" }], [{ type: "TXT", content: "v=spf1 -all" }]]) {
    assert.throws(() => checkRouting({ ...clean, dns }));
  }
  assert.throws(() => checkRouting({ ...clean, settings: { enabled: true } }));
  assert.throws(() => checkRouting({ ...clean, rules: [{}] }));
  assert.throws(() => checkRouting({ ...clean, state, catchAll: { enabled: true, actions: [{ type: "worker", value: ["other"] }] } }));
});
test("allows only the previously requested Cloudflare routing records and worker", () => {
  const owned = { ...clean, state, settings: { enabled: true },
    dns: [{ type: "MX", content: "route1.mx.cloudflare.net" }, { type: "TXT", content: "v=spf1 include:_spf.mx.cloudflare.net ~all" }],
    catchAll: { enabled: true, actions: [{ type: "worker", value: [state.worker] }] } };
  assert.doesNotThrow(() => checkRouting(owned));
  assert.throws(() => checkRouting({ ...owned, dns: [...owned.dns, { type: "TXT", content: "other" }] }));
});
test("refuses mismatched account and unknown or missing resources", () => {
  assert.doesNotThrow(() => checkResources(undefined, "account", "zone"));
  assert.throws(() => checkResources(state, "other", "zone"));
  assert.throws(() => checkResources(state, "account", "zone", { uuid: "id" }));
  assert.throws(() => checkResources(state, "account", "zone", undefined, {}));
  assert.throws(() => checkResources({ ...state, dbId: "id" }, "account", "zone"));
  assert.doesNotThrow(() => checkResources({ ...state, dbRequested: true, dbId: "id", workerRequested: true }, "account", "zone", { uuid: "id" }, {}));
});
