import { expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ enabled: true, calls: [] as string[] }));
vi.mock("../state/conversation-research.js", () => ({ researchAllowance: () => ({ enabled: fixture.enabled }) }));
vi.mock("../integrations/brave-search.js", () => ({
  braveSearchStatus: () => ({ configured: true }),
  searchBraveForResearch: async (_scope: unknown, query: string, before: () => void) => {
    before(); fixture.calls.push(query);
    return JSON.stringify({ status: "succeeded", searchId: 1, discovered: [{ sourceId: "src-fixture", title: "Project" }] });
  },
}));
import { alternativeDiscoveryTools } from "../agent/alternative-discovery.js";

it("discovers unverified free alternatives within the shared research allowance", async () => {
  const scope = { agentId: "alpha", conversationId: "c", jobId: "j" };
  const [tool] = alternativeDiscoveryTools(scope, () => {});
  const result = JSON.parse(await tool.run(JSON.stringify({ capability: "calendar scheduling" })));
  expect(result.discovered[0].sourceId).toBe("src-fixture");
  expect(result.verification).toBe("unverified");
  expect(fixture.calls).toEqual(["calendar scheduling free open source alternatives official"]);
  await tool.run(JSON.stringify({ capability: "https://private.example/?token=secret" }));
  expect(fixture.calls).toHaveLength(1);
  fixture.enabled = false;
  expect(alternativeDiscoveryTools(scope, () => {})[0].advertised).toBe(false);
  const blocked = JSON.parse(await tool.run('{"capability":"calendar"}'));
  expect(blocked.status).toBe("blocked");
  expect(fixture.calls).toHaveLength(1);
});
