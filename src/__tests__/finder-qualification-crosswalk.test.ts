import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerQualifications, managerQualificationById,
  managerProspectHistory } from "../commerce/customer-finder.js";
import { authorizePartnerReferral, importPartnerReferrals, referralsSource,
  revokePartnerReferral } from "../commerce/discovery-source-referrals.js";
import { importDirectorySnapshot, directorySource } from "../commerce/discovery-source-directory.js";
import { runDiscoverySchedules } from "../commerce/discovery-scheduler.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { suppressBuyerContact, buyerCounts } from "../commerce/portfolio-buyers.js";

vi.mock("../commerce/commercial-launch-clock.js", () => ({ startCommercialClockIfReady: () => {} }));
vi.mock("../commerce/growth-service.js", async original => ({
  ...await original<typeof import("../commerce/growth-service.js")>(), growthWorkerActive: () => true,
}));
vi.mock("../commerce/commercial-mandate.js", async original => ({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(), commercialEnabled: () => true,
}));

async function businessFixture() {
  const assignment = { method: 1, plan: 1, revision: "v1", procedure: "Manage", lessons: [], workerCapUsdCents: 100 };
  const dir = await createConfiguredAgent({ id: "mira", name: "Mira", instructions: "Manage",
    openRouterKey: "fixture", businessAssignment: assignment, proposalJobId: "approved-mira" });
  const file = join(dir, "agent.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")),
    providerChain: ["chatgpt", "openai"], unattended: { maxRequestNanos: 10_000_000 } }));
  withFinanceDatabase(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
      CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
    const job = "approved-mira";
    const request = { id: "mira", name: "Mira", instructions: "Manage", provider: "openai",
      approval: { jobId: job, fingerprint: "fixture", lessonIds: [], method: 1, plan: 1 } };
    db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job, "mira", JSON.stringify(request), JSON.stringify(assignment), "mira", 1);
    db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job, "mira", "mira");
  });
  const now = Date.now();
  reconcileVentures([{ key: "method-1-plan-1-v1", name: "Mira", brief: "Offer", managerId: "mira",
    startedAt: now - 1000, exposure: 0, netCents: null, pending: true, completed: false,
    priority: 1, evidence: "Evidence" }], now);
  return { now, finder: reconcileCustomerFinders()[0] };
}

it("crosswalks current Finder qualification, source grant and Manager projections without changing buyer state", async () => {
  const home = mkdtempSync(join(tmpdir(), "finder-qualification-crosswalk-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const { now, finder } = await businessFixture();
    const offer = "csv-cleanup", identity = "domain:acme.example";
    selectServices([offer], 0, catalogueRevision, true);
    const grant = { businessId: finder.businessId, partnerId: "guild", partnerName: "Guild",
      purpose: offer, confirmed: true, sourceUrl: "https://guild.example/referrals", permission: "Scoped research" };
    const intro = { recordId: "intro-1", partnerId: "guild", purpose: offer, identity,
      observedAt: now - 1000, need: "Buyer requested CSV cleanup", status: "introduced" };
    authorizePartnerReferral(grant);
    importPartnerReferrals({ ...grant, records: [intro] });
    importDirectorySnapshot({ businessId: finder.businessId, confirmed: true,
      sourceUrl: "https://registry.example/list", permission: "Internal research", attribution: "Registry",
      records: [{ recordId: "directory-1", organization: "Acme", domain: "acme.example",
        verifiedOrganization: "Acme", verificationUrl: "https://acme.example/", observedAt: now - 2000, status: "current" }] });
    await runDiscoverySchedules(now, [directorySource, referralsSource]);

    const ranked = managerQualifications(finder.businessId, finder.managerId, 0, now, offer);
    expect(ranked).toHaveLength(1);
    const original = ranked[0];
    expect(original).toMatchObject({ evidence: { sourceKind: "inbound", disposition: "eligible", contact: "unknown" },
      qualification: { state: "qualified", contact: "unknown" } });
    expect(managerQualificationById(finder.businessId, finder.managerId, original.buyerId, offer, now)).toEqual(original);
    expect(() => managerQualifications(finder.businessId, "another-manager", 0, now, offer)).toThrow("Manager scope denied");

    revokePartnerReferral(finder.businessId, "guild", offer, true);
    suppressBuyerContact(identity, now);
    const current = managerQualifications(finder.businessId, finder.managerId, 0, now, offer);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ buyerId: original.buyerId, evidence: { sourceKind: "directory", disposition: "eligible", contact: "denied" },
      qualification: { state: "watch", contact: "denied" } });
    expect(managerQualificationById(finder.businessId, finder.managerId, original.buyerId, offer, now)).toEqual(current[0]);
    expect(managerQualificationById(finder.businessId, finder.managerId, original.buyerId, "different-offer", now)?.qualification.state).toBe("watch");

    const history = managerProspectHistory(finder.businessId, finder.managerId, 0, now);
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ buyerId: original.buyerId, sourceKind: "inbound", disposition: "withdrawn", contact: "denied",
        qualification: expect.objectContaining({ state: "rejected", contact: "denied" }) }),
      expect.objectContaining({ buyerId: original.buyerId, sourceKind: "directory", disposition: "eligible", contact: "denied",
        qualification: expect.objectContaining({ state: "watch", contact: "denied" }) }),
    ]));
    expect(() => managerProspectHistory(finder.businessId, "another-manager", 0, now)).toThrow("Manager scope denied");
    const counts = buyerCounts(finder.businessId);
    expect(managerQualifications(finder.businessId, finder.managerId, 0, now, offer)).toEqual(current);
    expect(managerProspectHistory(finder.businessId, finder.managerId, 0, now)).toEqual(history);
    expect(buyerCounts(finder.businessId)).toEqual(counts);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
