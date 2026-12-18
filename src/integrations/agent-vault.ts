import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export type AgentVault = {
  get: (key: string) => string | undefined;
  put: (key: string, value: string) => void;
  remove: (key: string) => void;
};

const service = "com.archipelago.agent-mail.v1";
const account = (key: string) => createHash("sha256").update(key).digest("hex");
const quote = (value: string) => '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

// Pass secrets through stdin, keeping them out of process arguments and logs.
function command(args: string[], input?: string) {
  if (process.platform !== "darwin") throw new Error("The macOS Keychain is required for Agent inbox credentials.");
  const result = spawnSync("/usr/bin/security", args, { input, encoding: "utf8", timeout: 10_000, maxBuffer: 128_000 });
  if (result.error || result.signal) throw new Error("Keychain is unavailable.");
  return result;
}

export const agentVault: AgentVault = {
  get(key) {
    const result = command(["find-generic-password", "-s", service, "-a", account(key), "-w"]);
    if (result.status === 44) return undefined;
    if (result.status !== 0) throw new Error("Keychain access was denied.");
    return result.stdout.replace(/\n$/, "");
  },
  put(key, value) {
    if (!value || value.length > 64_000 || /[\x00-\x1f\x7f]/.test(value)) throw new Error("Invalid vault value.");
    const result = command(["-i"], `add-generic-password -U -s ${quote(service)} -a ${quote(account(key))} -w ${quote(value)}\n`);
    // security's interactive shell may return zero even when a command fails.
    if (result.status !== 0 || agentVault.get(key) !== value) throw new Error("Could not save to Keychain.");
  },
  remove(key) {
    const result = command(["delete-generic-password", "-s", service, "-a", account(key)]);
    if (result.status !== 0 && result.status !== 44) throw new Error("Could not remove Keychain item.");
  },
};
