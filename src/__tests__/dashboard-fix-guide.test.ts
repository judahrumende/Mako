import { expect, test } from "vitest";
import { diagnose } from "../dashboard/public/fix-guide.js";

test.each([
  ["OpenRouter returned HTTP 403.", "key", "OpenRouter denied access (403)"],
  ["OpenRouter returned HTTP 429.", "limit", "OpenRouter reached its rate limit (429)"],
  ["OpenRouter returned HTTP 401.", "key", "OpenRouter rejected the API key (401)"],
  ["No OpenRouter key configured for this agent.", "key", "OpenRouter needs an API key"],
  ["Worker stopped on a local error.", "unknown", "This job stopped"],
])("explains %s without confusing key and rate limits", (error, kind, title) => {
  expect(diagnose(error)).toMatchObject({ kind, title });
});

test("can guide someone before a missing key causes a failed job", () => {
  expect(diagnose(undefined, "openrouter")).toEqual({
    kind: "key", title: "OpenRouter needs an API key", provider: "openrouter",
  });
});
