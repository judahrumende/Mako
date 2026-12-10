import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

try {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  try {
    db.prepare("SELECT 1").get();
  } finally {
    db.close();
  }
} catch {
  process.exit(20);
}

const root = path.resolve(process.env.ARCHIPELAGO_HOME || path.join(os.homedir(), ".archipelago"));
let probe;
try {
  const existing = fs.lstatSync(root, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) process.exit(22);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  probe = fs.mkdtempSync(path.join(root, ".setup-check-"));
  fs.writeFileSync(path.join(probe, "check"), "ok", { mode: 0o600, flag: "wx" });
} catch {
  process.exitCode = 21;
} finally {
  if (probe) fs.rmSync(probe, { recursive: true, force: true });
}


if (!process.exitCode && process.argv[2] === "doctor") {
  const server = net.createServer();
  await new Promise(resolve => {
    server.once("error", error => {
      process.exitCode = error.code === "EADDRINUSE" ? 23 : 24;
      resolve();
    });
    server.listen(Number(process.env.PORT), "127.0.0.1", () => server.close(resolve));
  });
}
