import { describe, expect, it } from "vitest";
import { publicBrowserUrl, publicAddress } from "../browser/network.js";

describe("agent browser network boundary", () => {
  it("rejects non-public addresses and URL credentials", () => {
    for (const url of ["file:///etc/passwd", "http://127.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "https://user:pass@example.com/", "http://localhost/", "http://10.0.0.1/"]) {
      expect(() => publicBrowserUrl(url)).toThrow();
    }
    expect(publicBrowserUrl("https://example.com/page").hostname).toBe("example.com");
    expect(publicAddress("192.168.1.2")).toBe(false);
    expect(publicAddress("8.8.8.8")).toBe(true);
  });
});
