import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { addSalesLead, qualifySalesLead, defaultSalesDraft, salesLead, claimSalesMail, closeSalesLead } from "../sales.js";
import { salesActions } from "../sales-actions.js";

let home: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});
it("projects prospect actions and rechecks a draft after contact is closed", () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "sales-actions-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const { lead } = addSalesLead({ organization: "Example", sourceUrl: "https://example.com/", evidence: "Buyer enquiry" });
  expect(salesActions(salesLead(lead.id)).actions).toContain("qualify");
  qualifySalesLead(lead.id, "buyer@example.net", "Requested quote", { requestedAt: Date.now() }, "sales@example.com");
  expect(salesActions(salesLead(lead.id)).actions).toContain("draft");
  const draft = defaultSalesDraft(lead.id);
  expect(salesActions(salesLead(lead.id), { connected: true }).messages[draft.id]).toContain("send");
  closeSalesLead(lead.id);
  expect(salesActions(salesLead(lead.id), { connected: true }).messages[draft.id]).not.toContain("send");
  expect(() => claimSalesMail(draft.id, "sales@example.com", true)).toThrow();
});
