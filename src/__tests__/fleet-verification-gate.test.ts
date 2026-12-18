import { expect, it, vi } from "vitest";
import { waitForFleetOverlap } from "../../scripts/fleet-verification-gate.mjs";

it("lets a lone provider request finish if overlap has not yet occurred", async () => {
  vi.useFakeTimers();
  try {
    const waiting = waitForFleetOverlap(new Promise<void>(() => {}), 15);
    await vi.advanceTimersByTimeAsync(15);
    expect(await Promise.race([waiting, Promise.resolve("still waiting")])).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("recognizes overlap immediately when it is observed", async () => {
  await expect(waitForFleetOverlap(Promise.resolve(), 1000)).resolves.toBe(true);
});

it("continues observing overlap after a lone request has finished", async () => {
  vi.useFakeTimers();
  try {
    let observe!: () => void;
    const overlap = new Promise<void>(resolve => { observe = resolve; });
    const first = waitForFleetOverlap(overlap, 15);
    await vi.advanceTimersByTimeAsync(15);
    await expect(first).resolves.toBe(false);
    const next = waitForFleetOverlap(overlap, 15);
    observe();
    await expect(next).resolves.toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
