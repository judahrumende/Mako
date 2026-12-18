import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import {
  addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail,
  qualifySalesLead, recordSalesReply, salesLead,
} from "../sales.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sales-lifecycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("accepts only one replacement of the same draft across concurrent workspace requests", async () => {
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  qualifySalesLead(lead.id, "buyer@buyer.example", "Requested a comparison");
  const first = defaultSalesDraft(lead.id);
  claimSalesMail(first.id, "sales@example.org", true);
  finishSalesMail(first.id, { id: "sent", threadId: "thread" });
  recordSalesReply(lead.id, { id: "one", from: "buyer@buyer.example", text: "Please quote", receivedAt: Date.now() });
  const draft = defaultSalesDraft(lead.id);
  recordSalesReply(lead.id, { id: "two", from: "buyer@buyer.example", text: "Please update", receivedAt: Date.now() });

  const requests = await Promise.allSettled([
    salesService({ action: "replace-draft", id: lead.id, draftId: draft.id }),
    salesService({ action: "replace-draft", id: lead.id, draftId: draft.id }),
  ]);
  expect(requests.filter(result => result.status === "fulfilled")).toHaveLength(1);
  const current = salesLead(lead.id).messages.at(-1)!;
  expect(current).toMatchObject({ state: "draft", replyId: "two" });
  expect(current.id).not.toBe(draft.id);
  expect(() => claimSalesMail(draft.id, "sales@example.org", true)).toThrow();
});

it("cannot replace a draft once sending has been claimed", async () => {
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  qualifySalesLead(lead.id, "buyer@buyer.example", "Requested a comparison");
  const draft = defaultSalesDraft(lead.id);
  claimSalesMail(draft.id, "sales@example.org", true);
  recordSalesReply(lead.id, { id: "new", from: "buyer@buyer.example", text: "Please update", receivedAt: Date.now() });
  await expect(salesService({ action: "replace-draft", id: lead.id, draftId: draft.id })).rejects.toThrow();
  expect(salesLead(lead.id).messages.at(-1)).toMatchObject({ id: draft.id, state: "sending" });
});
