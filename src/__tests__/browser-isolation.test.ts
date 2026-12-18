import { afterEach, describe, expect, it, vi } from "vitest";
import { browserIsolationMode } from "../browser/docker-isolation.js";

afterEach(() => vi.unstubAllEnvs());

describe("browser isolation selection", () => {
  it("defaults to Docker when no mode is configured", () => {
    vi.stubEnv("ARCHIPELAGO_BROWSER_ISOLATION", undefined);
    expect(browserIsolationMode()).toBe("docker");
  });

  it("requires an explicit local mode and rejects unknown modes", () => {
    vi.stubEnv("ARCHIPELAGO_BROWSER_ISOLATION", "local");
    expect(browserIsolationMode()).toBe("local");
    vi.stubEnv("ARCHIPELAGO_BROWSER_ISOLATION", "unknown");
    expect(() => browserIsolationMode()).toThrow("Invalid browser isolation mode");
  });
});
