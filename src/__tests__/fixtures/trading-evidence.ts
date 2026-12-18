import { generateKeyPairSync, sign } from "node:crypto";
import { vi } from "vitest";
import { withFinance } from "../../manual-finance.js";

export function verifyFixtureTradingIdentity(identity: Record<string, unknown>, revision = 1) {
  const keys = { register: generateKeyPairSync("ed25519"), adviser: generateKeyPairSync("ed25519") };
  for (const kind of ["register", "adviser"] as const) {
    vi.stubEnv(`ARCHIPELAGO_${kind.toUpperCase()}_PUBLIC_KEY`, keys[kind].publicKey.export({ type: "spki", format: "pem" }).toString());
  }
  const checkedAt = Date.now();
  for (const kind of ["register", "adviser"] as const) {
    const payload = JSON.stringify({ ...identity, kind, checkedAt, reference: `fixture-${kind}-${revision}`,
      ...(kind === "register" ? { active: true, gstRegistered: identity.gst === "registered-taxable" }
        : { registerReference: `fixture-register-${revision}`, outcome: "reviewed" }) });
    const signature = sign(null, Buffer.from(payload), keys[kind].privateKey).toString("base64");
    withFinance(finance => finance.importTradingEvidence({ approved: true, expectedRevision: revision, evidence: { payload, signature } }));
  }
}
