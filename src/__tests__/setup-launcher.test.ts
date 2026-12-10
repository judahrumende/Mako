import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

function doctor(port: string, home: string, node = process.execPath) {
  return spawnSync("/bin/sh", ["scripts/archipelago.sh", "doctor"], {
    encoding: "utf8",
    env: { ...process.env, ARCHIPELAGO_OPEN_BROWSER: "0", ARCHIPELAGO_NODE: node, ARCHIPELAGO_HOME: home, PORT: port },
  });
}

test("prints setup help before the app starts when Node is missing or the wrong version", () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "setup-launcher-test-"));
  try {
    const absent = path.join(temp, "absent");
    const old = path.join(temp, "old-node");
    writeFileSync(old, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo v20.0.0; exit 0; fi\nexit 1\n', { mode: 0o700 });
    const missing = doctor("4173", temp, absent);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("[node-missing]");
    const wrong = doctor("4173", temp, old);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("[node-version]");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test.skipIf(process.versions.node.split(".")[0] !== "22")("checks port and data folder with Node.js 22", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "setup-launcher-test-"));
  const server = createServer();
  try {
    expect(doctor("70000", temp).stderr).toContain("[port-invalid]");
    const file = path.join(temp, "file");
    writeFileSync(file, "");
    expect(doctor("4173", file).stderr).toContain("[storage]");
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    expect(doctor(String(address.port), temp).stderr).toContain("[port-busy]");
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
  }
});
