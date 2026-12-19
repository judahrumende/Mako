import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { planCommand, saveBusinessCopy } from "../commerce/business-copies.js";
import { configureBusinessInbox } from "../commerce/business-sellers.js";
import { recordBusinessInbound } from "../sales.js";

it("keeps same-service branded enquiries in their original private inbox after reopening", () => {
  const home = mkdtempSync(join(tmpdir(), "seller-identity-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const north = saveBusinessCopy({ template: "csv-cleanup", brand: "North Star" });
    const south = saveBusinessCopy({ template: "csv-cleanup", brand: "South Star" });
    configureBusinessInbox(north.id,"north@example.invalid",true);
    configureBusinessInbox(south.id,"south@example.invalid",true);
    const receive = (id: string, brand: string, account: string) =>
      recordBusinessInbound(account, { id, threadId: id, from: "buyer-" + id + "@example.invalid",
        subject: "[" + brand + "] CSV cleanup enquiry", text: "Please quote CSV cleanup.", receivedAt: Date.now() });
    receive("north", "North Star", "north@example.invalid");
    receive("south", "South Star", "south@example.invalid");
    receive("spoof", "North Star", "south@example.invalid");
    const read = (id: string) => JSON.parse(planCommand({ action: "read", id }, () => {}));
    expect(read(north.id).seller).toMatchObject({ brand: "North Star", inbox: "north@example.invalid" });
    expect(read(north.id).support.map((x: { id: string }) => x.id)).toEqual(["north"]);
    expect(read(south.id).support.map((x: { id: string }) => x.id)).toEqual(["south"]);
    expect(JSON.stringify(read(north.id))).not.toContain("south@example.invalid");
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
