import { expect, test } from "vitest";
import Database from "better-sqlite3";
import { storefront } from "../commerce/storefront.js";

test("signed buyer scope, staged evidence, restarts, reversals and portfolio suppression", async () => {
  const db = new Database(":memory:");
  let enabled = true;
  const { server, apply, snapshot } = storefront(db, () => enabled);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port;
    const shop = await fetch(origin + "/audit");
    const cookie = shop.headers.get("set-cookie")!.split(";")[0];
    const path = (await shop.text()).match(/action="([^"]+)"/)![1];
    const post = async (body: string, source = origin, url = path) =>
      (
        await fetch(origin + url, {
          method: "POST",
          redirect: "manual",
          headers: { cookie, origin: source },
          body: new URLSearchParams(body),
        })
      ).status;
    const page = async () => (await fetch(origin + path, { headers: { cookie } })).text();
    const request = "action=enquire&plan=split&permission=yes";
    expect(await post(request, "http://invalid.example")).toBe(403);
    enabled = false;
    expect(await post(request)).toBe(403);
    enabled = true;
    expect(await post(request)).toBe(303);
    expect(await post(request)).toBe(303);
    expect(snapshot().orders).toHaveLength(1);
    expect((await fetch(origin + path)).status).toBe(403);
    expect((await fetch(origin + path.replace("audit", "stock"), { headers: { cookie } })).status).toBe(403);
    const { id: orderId, termsHash } = snapshot().orders[0];
    const accept = "action=accept&inputs=yes&terms=" + termsHash;
    expect(await post(accept)).toBe(403);
    expect(() => apply({ action: "approve", orderId, termsHash: "x" })).toThrow();
    apply({ action: "approve", orderId, termsHash });
    expect(await post(accept)).toBe(303);
    const [deposit, final] = snapshot().orders[0].stages;
    const settle = {
      action: "settle",
      orderId,
      reference: deposit.reference,
      amountCents: deposit.amountCents,
      creditId: "bank1",
    };
    const release = { action: "release", orderId, reference: deposit.reference };
    expect(() => apply(release)).toThrow();
    expect(() => apply({ ...settle, amountCents: 1 })).toThrow();
    expect(() => apply({ ...settle, reference: "wrong" })).toThrow();
    expect(() => apply({ ...settle, reference: final.reference, amountCents: final.amountCents })).toThrow();
    expect(await post("action=stop&terms=" + termsHash)).toBe(303);
    apply(settle);
    apply(settle);
    apply(release);
    apply(release);
    expect(await page()).not.toContain("BOX");
    const full = { ...settle, reference: final.reference, amountCents: final.amountCents };
    expect(() => apply({ ...full, creditId: "BANK1" })).toThrow();
    apply({ ...full, creditId: "bank2" });
    storefront(db).apply({ ...release, reference: final.reference });
    expect(await page()).toContain("BOX");
    expect(await post("action=acceptDelivery&terms=" + termsHash)).toBe(303);
    expect(snapshot().orders[0].accepted).toBe(true);
    apply({ ...settle, action: "reverse" });
    expect(await page()).not.toContain("BOX");
    expect(snapshot().orders[0].accepted).toBe(false);
    expect(() => apply(release)).toThrow();
    expect(await (await fetch(origin + "/stock", { headers: { cookie } })).text()).toContain("opted out");
  } finally {
    server.close();
    db.close();
  }
});
