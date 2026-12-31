import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { withFinance } from "../manual-finance.js";
import { createDatabase } from "../state/database.js";

it("omits private account and connector state while restoring selected fleet records", () => {
  const parent = mkdtempSync(join(tmpdir(), "mako-backup-private-state-"));
  const source = join(parent, "fleet");
  const backup = join(parent, "backup");
  const restored = join(parent, "restored");

  try {
    mkdirSync(join(source, "agents", "worker", "workspace"), { recursive: true });
    writeFileSync(join(source, "agents", "worker", "agent.json"), JSON.stringify({
      id: "worker", name: "Fixture Worker", instructions: "Review supplied records.",
    }));
    const state = createDatabase(join(source, "agents", "worker", "state.db"));
    try {
      state.raw.prepare("INSERT INTO identity(key,value) VALUES(?,?)").run("fixture-record", "restorable");
    } finally {
      state.close();
    }
    writeFileSync(join(source, "agents", "worker", "workspace", "review-note.txt"), "Synthetic approved fixture record.\n");

    vi.stubEnv("ARCHIPELAGO_HOME", source);
    withFinance(finance => finance.saveBudget({ seedCents: 1000, reserveCents: 100, reinvestPercent: 25, minimumReturnPercent: 200 }));
    vi.unstubAllEnvs();

    const privateFiles: Record<string, string> = {
      "openai-connection.json": '{"key":"fixture-openai-secret"}',
      "chatgpt-session.json": '{"accessToken":"fixture-chatgpt-access","refreshToken":"fixture-chatgpt-refresh"}',
      "chatgpt-host-id": "fixture-host-identity",
      "chatgpt-first-sign-in-attempt": "fixture-sign-in-state",
      "business-mcp.json": '{"token":"fixture-business-mcp-secret"}',
      "business-sales.json": '{"apiKey":"fixture-business-sales-secret"}',
      "sales-search.json": '{"key":"fixture-sales-search-secret"}',
      "sales-mail-session.json": '{"refreshToken":"fixture-mail-refresh"}',
      "owner-receipt-selection.key": "fixture-owner-receipt-selection-key",
      ".owner-receipt-selection-123-abcdef": "fixture-owner-receipt-selection-orphan",
    };
    for (const [name, contents] of Object.entries(privateFiles)) {
      writeFileSync(join(source, name), contents, { mode: 0o600 });
    }
    const paymentCredentials = new Database(join(source, "onlinepay-credentials.db"));
    try {
      paymentCredentials.exec("CREATE TABLE credentials (secret TEXT NOT NULL); INSERT INTO credentials VALUES ('fixture-onlinepay-secret');");
    } finally {
      paymentCredentials.close();
    }
    mkdirSync(join(source, "agents", "worker", "credentials"), { mode: 0o700 });
    writeFileSync(join(source, "agents", "worker", "credentials", "openai.key"), "fixture-per-agent-provider-key", { mode: 0o600 });
    mkdirSync(join(source, "browser-profile", "Default"), { recursive: true, mode: 0o700 });
    writeFileSync(join(source, "browser-profile", "Default", "Cookies"), "fixture-browser-cookie-state", { mode: 0o600 });

    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", source, backup]);
    const backupFiles = new Set<string>();
    const backupPaths = new Set<string>();
    const walkBackup = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const file = join(directory, name);
        const relative = file.slice(backup.length + 1);
        backupPaths.add(relative);
        if (statSync(file).isDirectory()) walkBackup(file);
        else backupFiles.add(relative);
      }
    };
    walkBackup(backup);
    for (const name of Object.keys(privateFiles)) expect(backupPaths.has(name)).toBe(false);
    for (const name of [
      "onlinepay-credentials.db", "agents/worker/credentials", "agents/worker/credentials/openai.key",
      "browser-profile", "browser-profile/Default", "browser-profile/Default/Cookies",
    ]) expect(backupPaths.has(name)).toBe(false);

    const hasMarker = (root: string, marker: string): boolean => {
      for (const name of readdirSync(root)) {
        const file = join(root, name);
        if (statSync(file).isDirectory()) {
          if (hasMarker(file, marker)) return true;
        } else if (readFileSync(file).includes(marker)) return true;
      }
      return false;
    };
    const markers = [
      "fixture-openai-secret", "fixture-chatgpt-access", "fixture-chatgpt-refresh", "fixture-host-identity",
      "fixture-sign-in-state", "fixture-business-mcp-secret", "fixture-business-sales-secret",
      "fixture-sales-search-secret", "fixture-mail-refresh", "fixture-onlinepay-secret",
      "fixture-owner-receipt-selection-key",
      "fixture-owner-receipt-selection-orphan",
      "fixture-per-agent-provider-key", "fixture-browser-cookie-state",
    ];
    for (const marker of markers) expect(hasMarker(backup, marker)).toBe(false);
    expect(backupFiles.has("agents/worker/agent.json")).toBe(true);
    expect(backupFiles.has("agents/worker/state.db")).toBe(true);
    expect(backupFiles.has("agents/worker/workspace/review-note.txt")).toBe(true);
    expect(backupFiles.has("manual-finance.db")).toBe(true);

    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    expect(readFileSync(join(restored, "agents", "worker", "workspace", "review-note.txt"), "utf8"))
      .toBe("Synthetic approved fixture record.\n");
    const restoredState = new Database(join(restored, "agents", "worker", "state.db"), { readonly: true, fileMustExist: true });
    try {
      expect(restoredState.prepare("SELECT value FROM identity WHERE key=?").get("fixture-record"))
        .toEqual({ value: "restorable" });
    } finally {
      restoredState.close();
    }
    for (const name of Object.keys(privateFiles)) expect(existsSync(join(restored, name))).toBe(false);
    for (const name of ["onlinepay-credentials.db", "agents/worker/credentials", "browser-profile"]) {
      expect(existsSync(join(restored, name))).toBe(false);
    }
    for (const marker of markers) expect(hasMarker(restored, marker)).toBe(false);
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect(withFinance(finance => finance.budget().seedCents)).toBe(1000);
  } finally {
    vi.unstubAllEnvs();
    rmSync(parent, { recursive: true, force: true });
  }
});
