import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { privateWrite } from "../private-storage.js";
import { saveHostServiceIdentities, exportHostServiceIdentities, requireHostServiceIdentity } from "../host-service-identities.js";

let root: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

it("pins legacy mailbox and search identities across restoration without exporting credentials", () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "host-service-"));
  const source = path.join(root, "source"), target = path.join(root, "target");
  fs.mkdirSync(source); fs.mkdirSync(target);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  privateWrite("sales-mail-session.json", JSON.stringify({
    clientId: "client", clientSecret: "secret", accessToken: "access", refreshToken: "refresh",
    expiresAt: Date.now() + 60000, email: "owner@example.com",
  }));
  privateWrite("sales-search.json", JSON.stringify({ key: "private-search-key", market: "Australia", enabled: true }));
  const identities = exportHostServiceIdentities();
  expect(JSON.stringify(identities)).not.toContain("private-search-key");
  expect(JSON.stringify(identities)).not.toContain("refresh");
  vi.stubEnv("ARCHIPELAGO_HOME", target);
  saveHostServiceIdentities(identities);
  expect(() => requireHostServiceIdentity("gmail", "OWNER@example.com")).not.toThrow();
  expect(() => requireHostServiceIdentity("gmail", "other@example.com")).toThrow(/original/i);
  expect(() => requireHostServiceIdentity("brave", "private-search-key")).not.toThrow();
  expect(() => requireHostServiceIdentity("brave", "different-key")).toThrow(/original/i);
});
