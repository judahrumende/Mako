import fs from "node:fs";
import os from "node:os";
import { beforeEach, vi } from "vitest";

export function parallelHostForTest() {
  const memory = vi.spyOn(os, "freemem").mockReturnValue(2 ** 31);
  const load = vi.spyOn(os, "loadavg").mockReturnValue([0, 0, 0]);
  const disk = vi.spyOn(fs, "statfsSync").mockReturnValue({ ...fs.statfsSync("."), bavail: 2 ** 20, bsize: 4096 });
  return () => {
    memory.mockRestore();
    load.mockRestore();
    disk.mockRestore();
  };
}

export function parallelHost() {
  beforeEach(() => {
    return parallelHostForTest();
  });
}
