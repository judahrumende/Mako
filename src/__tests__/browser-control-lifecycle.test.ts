import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserForJob, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";
import { screenControl, screenInput, screenHeartbeat } from "../browser/browser-view-client.js";
import { savedBrowserGuide } from "../browser/screen-history.js";

const scope = { agentId: "alpha", jobId: "job-one" };
const url = "https://catalogue.example.com/list";
let home: string;
async function setup() {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-control-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await browserForJob(scope, url, () => {}, async () => ({
    status: 200, headers: { "content-type": "text/html" },
    body: Buffer.from('<button style="position:fixed;inset:0;width:100%;height:100%">Compare</button>'),
  }));
  await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
  return { ...scope, generation: readBrowserView(scope.agentId).generation };
}
afterEach(async () => {
  await closeBrowserForJob(scope);
  vi.unstubAllEnvs();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

it("allows only the controlling client to input, renew or hand back", async () => {
  const view = await setup();
  await screenControl(view, "takeover", "client-one");
  await expect(screenControl(view, "takeover", "client-two")).rejects.toThrow();
  await expect(screenInput(view, { type: "click", x: 20, y: 20 }, "client-two")).rejects.toThrow();
  await expect(screenHeartbeat(view, "client-two")).rejects.toThrow();
  await expect(screenControl(view, "handback", "client-two")).rejects.toThrow();
  await screenControl(view, "handback", "client-one");
  expect(readBrowserView(scope.agentId).control).toBe("agent");
}, 60000);

it("keeps teaching sessions distinct and saves only the reviewed proposal", async () => {
  const view = await setup();
  await screenControl(view, "takeover", "client-one");
  const first = await screenControl(view, "teach-start", "client-one");
  await screenInput(view, { type: "click", x: 20, y: 20 }, "client-one");
  const proposed = await screenControl(view, "teach-end", "client-one", first.teachingId);
  expect(proposed.proposal?.steps).toEqual(["Click button"]);
  await expect(screenControl(view, "handback", "client-one")).rejects.toThrow();
  await expect(screenControl(view, "teach-save", "client-one", "wrong-id")).rejects.toThrow();
  expect(savedBrowserGuide("alpha", "https://catalogue.example.com")).toEqual([]);
  await screenControl(view, "teach-save", "client-one", proposed.proposal!.id);
  expect(savedBrowserGuide("alpha", "https://catalogue.example.com")).toEqual(["Click button"]);
  const second = await screenControl(view, "teach-start", "client-one");
  expect(second.teachingId).not.toBe(first.teachingId);
  await expect(screenControl(view, "teach-discard", "client-one", first.teachingId)).rejects.toThrow();
  await screenControl(view, "teach-discard", "client-one", second.teachingId);
  await screenControl(view, "handback", "client-one");
}, 60000);

it("discards interrupted recordings and requires explicit handback after reconnect", async () => {
  const view = await setup();
  await screenControl(view, "takeover", "client-one");
  const recording = await screenControl(view, "teach-start", "client-one");
  await screenControl(view, "disconnect", "client-one");
  expect(readBrowserView("alpha")).toMatchObject({ control: "waiting", teaching: false });
  await expect(screenInput(view, { type: "click", x: 20, y: 20 }, "client-one")).rejects.toThrow();
  await screenControl(view, "takeover", "client-two");
  await expect(screenControl(view, "teach-save", "client-two", recording.teachingId)).rejects.toThrow();
  await screenControl(view, "handback", "client-two");
}, 60000);

it("recovers a proposed workflow after restart without granting control", async () => {
  const view = await setup();
  await screenControl(view, "takeover", "client-one");
  const recording = await screenControl(view, "teach-start", "client-one");
  await screenInput(view, { type: "click", x: 20, y: 20 }, "client-one");
  await screenControl(view, "teach-end", "client-one", recording.teachingId);
  await closeBrowserForJob(scope);
  await browserForJob(scope, url, () => {}, async () => ({
    status: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<h1>Restored</h1>"),
  }));
  const restarted = { ...scope, generation: readBrowserView("alpha").generation };
  expect(readBrowserView("alpha").proposal?.id).toBe(recording.teachingId);
  await expect(screenControl(restarted, "teach-save", "client-two", recording.teachingId)).rejects.toThrow();
  await screenControl(restarted, "takeover", "client-two");
  await screenControl(restarted, "teach-save", "client-two", recording.teachingId);
  expect(savedBrowserGuide("alpha", "https://catalogue.example.com")).toEqual(["Click button"]);
  await screenControl(restarted, "handback", "client-two");
}, 60000);

it("rolls back the guide if saving the teaching state fails", async () => {
  const view = await setup();
  await screenControl(view, "takeover", "client-one");
  const recording = await screenControl(view, "teach-start", "client-one");
  await screenInput(view, { type: "click", x: 20, y: 20 }, "client-one");
  await screenControl(view, "teach-end", "client-one", recording.teachingId);
  const { openBrowserRecords } = await import("../browser/records.js");
  const db = openBrowserRecords();
  try {
    db.exec("CREATE TRIGGER fail_teaching_save BEFORE UPDATE OF state ON teaching WHEN NEW.state='saved' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    await expect(screenControl(view, "teach-save", "client-one", recording.teachingId)).rejects.toThrow();
    expect(savedBrowserGuide("alpha", "https://catalogue.example.com")).toEqual([]);
    expect(readBrowserView("alpha").proposal?.id).toBe(recording.teachingId);
    db.exec("DROP TRIGGER fail_teaching_save");
    await screenControl(view, "teach-save", "client-one", recording.teachingId);
    expect(savedBrowserGuide("alpha", "https://catalogue.example.com")).toEqual(["Click button"]);
  } finally { db.close(); }
}, 60000);
