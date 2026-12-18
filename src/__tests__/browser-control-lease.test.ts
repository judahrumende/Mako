import { expect, it, vi } from "vitest";
import { BrowserControlLease } from "../browser/control-lease.js";

it("expires a lease once and rejects the old client after a new claim", () => {
  vi.useFakeTimers();
  try {
    const expired = vi.fn();
    const lease = new BrowserControlLease(expired, 12000);
    lease.claim("first");
    vi.advanceTimersByTime(8000);
    lease.renew("first");
    vi.advanceTimersByTime(8000);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4000);
    expect(expired).toHaveBeenCalledTimes(1);
    lease.claim("second");
    expect(() => lease.renew("first")).toThrow();
    lease.release();
    vi.advanceTimersByTime(12000);
    expect(expired).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
