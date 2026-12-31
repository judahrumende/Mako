import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { businessSalesStatus, searchBusiness } from "../integrations/business-sales.js";
import { withSalesLock } from "../dispatch-lock.js";

const { businessMcpCall } = vi.hoisted(() => ({ businessMcpCall: vi.fn() }));
vi.mock("../integrations/business-mcp.js", () => ({
  businessMcpCall: (...args: unknown[]) => businessMcpCall(...args),
  businessMcpConnected: () => true,
  connectBusinessMcp: vi.fn(),
}));

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-business-discovery-unknown-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  businessMcpCall.mockReset();
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: true, allowanceMills: 5000, reservedMills: 0,
    reportedMills: 0, unreportedCalls: 0, unreportedReadCalls: 0,
    pending: null, mailbox: null, mailboxName: null, lastPoll: 0, cursor: null,
    receivedThrough: new Date().toISOString(),
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("keeps the exact Tavily discovery reservation held after an unknown result and blocks replay", async () => {
  const query = "Australia supplier data reconciliation buyer discovery";
  const fixtureEffects: Array<{ tool: string; args: Record<string, unknown> }> = [];
  // Model dispatch before an ambiguous adapter result; this records only fixture state.
  businessMcpCall.mockImplementationOnce(async (tool: string, args: Record<string, unknown>) => {
    fixtureEffects.push({ tool, args });
    throw new Error("Business tool result could not be confirmed. Reconcile the previous action before trying again.");
  });

  await withSalesLock(home, async lease => {
    await expect(searchBusiness(lease, query)).rejects.toThrow("Reconcile the previous action before trying again");
    expect(businessSalesStatus()).toMatchObject({
      pending: { operation: "Search", mills: 8 }, reservedMills: 8, reportedMills: 0,
    });
    expect(JSON.parse(privateRead("business-sales.json") ?? "{}").pending)
      .toEqual({ kind: "search", query, mills: 8 });

    await expect(searchBusiness(lease, query)).rejects.toThrow("Review the unresolved business tool operation");
    expect(businessSalesStatus()).toMatchObject({
      pending: { operation: "Search", mills: 8 }, reservedMills: 8, reportedMills: 0,
    });
  });

  expect(businessMcpCall).toHaveBeenCalledTimes(1);
  expect(businessMcpCall).toHaveBeenCalledWith("TAVILY_SEARCH", {
    query, search_depth: "basic", max_results: 8, include_answer: false,
    include_raw_content: false, include_images: false,
  });
  expect(fixtureEffects).toEqual([{
    tool: "TAVILY_SEARCH",
    args: { query, search_depth: "basic", max_results: 8, include_answer: false,
      include_raw_content: false, include_images: false },
  }]);
});
