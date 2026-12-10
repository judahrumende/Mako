import { describe, expect, it } from "vitest";
import { parseCreateAgentPayload } from "../dashboard/agent-service.js";

const validPayload = {
  id: "market-research",
  name: "Market Research",
  instructions: "Prepare sourced competitor summaries and ask before publishing.",
  openRouterKey: "openrouter-test-key",
};

describe("agent setup boundary", () => {
  it("accepts a single OpenRouter credential", () => {
    expect(parseCreateAgentPayload(validPayload)).toEqual(validPayload);
  });

  it("requires an OpenRouter key", () => {
    expect(() => parseCreateAgentPayload({ ...validPayload, openRouterKey: undefined }))
      .toThrow("Enter an OpenRouter API key using 1 to 4096 characters.");
  });

  it("rejects malformed payloads and oversized keys", () => {
    expect(() => parseCreateAgentPayload(null)).toThrow("Expected a JSON object.");
    expect(() => parseCreateAgentPayload({ ...validPayload, openRouterKey: " " }))
      .toThrow("Enter an OpenRouter API key using 1 to 4096 characters.");
    expect(() => parseCreateAgentPayload({ ...validPayload, openRouterKey: "k".repeat(4097) }))
      .toThrow("Enter an OpenRouter API key using 1 to 4096 characters.");
  });
});
