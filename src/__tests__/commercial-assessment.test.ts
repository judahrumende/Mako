import { expect, it } from "vitest";
import { assessCommercialEvidence, commercialAssessment } from "../commerce/commercial-assessment.js";

const day = 86_400_000;
const now = 100 * day;
const sale = (n: number) => ({
  reference: `sale-${n}`, organization: `org-${n}`, at: 60 * day,
  source: "live" as const, independence: `buyer-${n}`, agreement: `quote-${n}`,
  settlement: `bank-${n}`, delivery: `delivery-${n}`, acceptance: `acceptance-${n}`,
  reversed: false, contributionCents: 100,
});
const evidence = () => ({
  sales: [...Array.from({ length: 10 }, (_, i) => sale(i)), { ...sale(0), reference: "repeat", at: 61 * day }],
  days: Array.from({ length: 30 }, (_, i) => ({
    at: (70 + i) * day, source: "live" as const, continuous: true,
    intervention: false, commitmentsMet: true, profitCents: 100,
  })),
  supervisedReady: true,
});

it("assesses selling, unattended operation and expansion independently", () => {
  const result = assessCommercialEvidence(evidence(), now);
  expect(result.decisions).toMatchObject({ supervised: "go", unattended: "go", expansion: "go" });
  expect(result.reviews).toMatchObject({ firstSale: true, threeBuyer: true, tenBuyer: true });
});

it("rejects simulated evidence, duplicate buyers, reversals, missing costs and intervention", () => {
  const data = evidence();
  data.sales = data.sales.map(s => ({ ...s, organization: "same", reversed: true }));
  data.days[29]!.intervention = true;
  data.days[28]!.profitCents = null as unknown as number;
  const result = assessCommercialEvidence(data, now);
  expect(result.decisions).toMatchObject({ supervised: "go", unattended: "no-go", expansion: "no-go" });
  expect(result.reviews.firstSale).toBe(false);
  const fixture = evidence();
  const simulated = { ...fixture, sales: fixture.sales.map(s => ({ ...s, source: "fixture" as const })),
    days: fixture.days.map(d => ({ ...d, source: "fixture" as const })) };
  expect(assessCommercialEvidence(simulated, now).decisions).toMatchObject({ unattended: "no-go", expansion: "no-go" });
  expect(assessCommercialEvidence(simulated, now).reviews.firstSale).toBe(false);
});

it("uses the service entry point with a disposable trusted evidence adapter", () => {
  const fixture = evidence();
  const result = commercialAssessment(true, now, () => ({ ...fixture, recordedAcceptedOrders: 11 }));
  expect(result.decisions).toEqual({ supervised: "go", unattended: "go", expansion: "go" });
  const reversed = { ...fixture, sales: fixture.sales.map(s => ({ ...s, reversed: true })) };
  expect(commercialAssessment(true, now, () => ({ ...reversed, recordedAcceptedOrders: 11 })).decisions)
    .toEqual({ supervised: "go", unattended: "no-go", expansion: "no-go" });
  expect(commercialAssessment(true, now, () => { throw new Error("unavailable"); }).decisions)
    .toEqual({ supervised: "no-go", unattended: "no-go", expansion: "no-go" });
});

it("uses independently signed, business-bound daily evidence through the normal service", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { vi } = await import("vitest");
  const { withFinanceDatabase } = await import("../manual-finance.js");
  const { commercialBusinessBinding, commercialEvidenceFile } = await import("../commerce/signed-commercial-evidence.js");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "commercial-attestation-"));
  const keys = generateKeyPairSync("ed25519");
  const current = Date.parse("2026-12-18T12:00:00Z");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_COMMERCIAL_ATTESTOR_PUBLIC_KEY", keys.publicKey.export({ type: "spki", format: "pem" }).toString());
  try {
    const business = withFinanceDatabase(db => {
      db.prepare("INSERT INTO trading_identities(revision,confirmedAt,name,abn,contact,gst) VALUES (1,?,?,?,?,?)")
        .run(current, "Fixture business", "12345678901", "Fixture contact", "not-registered");
      return commercialBusinessBinding(db);
    });
    const end = Math.floor(current / day) * day;
    const payload = { kind: "commercial-evidence-v1", source: "live", business, issuedAt: current - 1000,
      expiresAt: current + 60_000, sales: [], days: Array.from({ length: 7 }, (_, i) => ({
        at: end - (i + 1) * day, source: "live", continuous: true, intervention: false, commitmentsMet: true, profitCents: 100,
      })) };
    const file = path.join(home, commercialEvidenceFile);
    const write = (value: typeof payload) => {
      const text = JSON.stringify(value);
      fs.writeFileSync(file, JSON.stringify({ payload: text, signature: sign(null, Buffer.from(text), keys.privateKey).toString("base64") }), { mode: 0o600 });
    };
    write(payload);
    expect(commercialAssessment(true, current).reviews.sevenDays).toBe(true);
    // Re-reading the same snapshot never adds days or sales.
    expect(commercialAssessment(true, current).reviews).toMatchObject({ sevenDays: true, buyers: 0 });
    expect(commercialAssessment(true, current + 60_001).reviews.sevenDays).toBe(false);
    const envelope = JSON.parse(fs.readFileSync(file, "utf8"));
    envelope.payload = envelope.payload.replace('"continuous":true', '"continuous":false');
    fs.writeFileSync(file, JSON.stringify(envelope));
    expect(commercialAssessment(true, current).reviews.sevenDays).toBe(false);
    write({ ...payload, business: "another-business" });
    expect(commercialAssessment(true, current).reviews.sevenDays).toBe(false);
    write({ ...payload, source: "fixture" });
    expect(commercialAssessment(true, current).reviews.sevenDays).toBe(false);
    write({ ...payload, days: [...payload.days, payload.days[0]!] });
    expect(commercialAssessment(true, current).reviews.sevenDays).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
