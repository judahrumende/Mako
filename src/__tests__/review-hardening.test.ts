import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startTeaching, appendTeaching, pendingTeaching, transitionTeaching } from "../browser/teaching.js";
import { savedBrowserGuide } from "../browser/screen-history.js";
import { lockBrowser } from "../browser/capacity.js";
import { salesActions, type PresentedLead } from "../sales-actions.js";

let home: string;
function fixture() {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "review-hardening-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
}
afterEach(() => { vi.unstubAllEnvs(); if (home) fs.rmSync(home, { recursive: true, force: true }); });

it("preserves repeated physical teaching actions and saves them with the session", () => {
  fixture();
  const scope = { agentId: "alpha", jobId: "job" };
  const session = startTeaching(scope, "https://example.com");
  for (const step of ["Select next", "Select next", "Press Enter", "Press Enter", "Scroll down", "Scroll down"]) {
    appendTeaching(scope, session.id, session.site, step);
  }
  expect(pendingTeaching(scope)?.steps).toEqual(["Select next", "Select next", "Press Enter", "Press Enter", "Scroll down", "Scroll down"]);
  transitionTeaching(scope, session.id, "end");
  transitionTeaching(scope, session.id, "save");
  expect(savedBrowserGuide("alpha", session.site)).toHaveLength(6);
});

it("excludes suppressed recipients from qualification and repeat actions", () => {
  const lead = { stage: "found", email: "buyer@example.com", consentAt: 1, messages: [], notices: [], replies: [], orderHistory: [] } as unknown as PresentedLead;
  expect(salesActions(lead, { suppressed: true }).actions).not.toContain("qualify");
  const repeat = { ...lead, stage: "invoiced", messages: [{ state: "sent", sentAt: 10, replyId: null }], replies: [{ id: "reply", receivedAt: 20 }] } as unknown as PresentedLead;
  expect(salesActions(repeat, { suppressed: true }).actions).not.toContain("repeat");
});

it("keeps browser capacity exclusive until released", () => {
  fixture();
  const release = lockBrowser("fixture-profile");
  expect(() => lockBrowser("other-profile")).toThrow(/reserved/);
  release();
  const second = lockBrowser("second-profile");
  second();
});

it("recovers a crashed capacity holder while retaining an orphan browser fence", async () => {
  fixture();
  const profile = "fixture-" + randomUUID();
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {lockBrowser} from './src/browser/capacity.ts'; lockBrowser('${profile}'); process.exit(0);`],
    { env: process.env });
  const browser = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", profile], { stdio: "ignore" });
  await once(browser, "spawn");
  try {
    expect(() => lockBrowser("next")).toThrow(/reserved/);
  } finally {
    browser.kill();
    await once(browser, "exit");
  }
  const release = lockBrowser("next");
  release();
}, 15000);

it("reclaims a legacy browser lock only after its owner has exited", () => {
  fixture();
  const pid = Number(execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).trim());
  const legacy = path.join(home, "browser", "active.lock");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "owner.json"), JSON.stringify({ pid, profile: "fixture-" + randomUUID() }));
  const release = lockBrowser("new-profile");
  expect(fs.existsSync(legacy)).toBe(false);
  release();
});
