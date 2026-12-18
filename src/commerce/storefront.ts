import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type Database from "better-sqlite3";
import { compareOrderExports } from "../skills/supplier-export.js";
import { renderShop } from "./storefront-page.js";

export const shops = [
  {
    id: "audit",
    path: "/audit",
    name: "Paperbark",
    offer: "Supplier price audit",
    totalCents: 29900,
    sample: "BOX rose from A$5.00 to A$5.75 per unit.",
    scope: "Compare unit prices and list added and removed items.",
  },
  {
    id: "stock",
    path: "/stock",
    name: "Shelfline",
    offer: "Range review",
    totalCents: 14900,
    sample: "BAG left the range. LABEL joined it.",
    scope: "List added and removed SKUs, excluding price changes.",
  },
];
const files = {
  before: "sku,unit_price\nBOX,5.00\nBAG,2.00\nTAPE,3.00",
  after: "sku,unit_price\nBOX,5.75\nLABEL,1.50\nTAPE,3.00",
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const nonce = () => randomBytes(16).toString("hex");
const money = (n: number | null) => (n === null ? "absent" : "A$" + (n / 100).toFixed(2));
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Storefront request does not match the current order or active payment.");
}
type Stage = {
  reference: string;
  amountCents: number;
  creditId: string | null;
  reversed: boolean;
  released: boolean;
  artifact?: string;
  digest?: string;
};
export type ShopOrder = {
  id: string;
  buyer: string;
  businessId: string;
  terms: string;
  termsHash: string;
  inputs: typeof files;
  marketing: boolean;
  status: string;
  totalCents: number;
  amounts: number[];
  due?: string;
  stages: Stage[];
  history: { action: string; at: number; reference?: string }[];
};

function report(o: ShopOrder, s: Stage) {
  const { expected } = compareOrderExports(o.inputs, "AUD");
  if (o.stages.length === 2 && s === o.stages[0])
    return "Input check passed · 3 old and 3 new rows · AUD per unit";
  return [...expected]
    .filter(([, v]) => o.businessId === "audit" || v.beforeCents === null || v.afterCents === null)
    .map(([sku, v]) => sku + "   " + money(v.beforeCents) + " → " + money(v.afterCents))
    .join("\n");
}

// Only for the disposable portfolio. No live receiving account, outbound mail or arbitrary buyer data.
export function storefront(db: Database.Database, canTrade: () => boolean = () => true, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shop_secret(id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shop_orders(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shop_suppression(buyer TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shop_credits(id TEXT PRIMARY KEY COLLATE NOCASE, reference TEXT UNIQUE, cents INTEGER, at INTEGER, reversedAt INTEGER);
  `);
  db.prepare("INSERT OR IGNORE INTO shop_secret VALUES(1,?)").run(nonce());
  const key = db.prepare("SELECT secret FROM shop_secret").pluck().get() as string;
  const sign = (v: string) => createHmac("sha256", key).update(v).digest("hex");
  const cookieName = "practiceBuyer_" + sign("cookie").slice(0, 16);
  const suppressed = (buyer: string) =>
    !!db.prepare("SELECT 1 FROM shop_suppression WHERE buyer=?").get(buyer);
  function read(id: unknown) {
    check(typeof id === "string");
    const data = db.prepare("SELECT data FROM shop_orders WHERE id=?").pluck().get(id);
    check(typeof data === "string");
    const o: ShopOrder = JSON.parse(data);
    check(
      o.id === id &&
        hash(JSON.stringify([id, o.businessId, o.buyer, o.terms, o.amounts, o.inputs])) === o.termsHash,
    );
    return o;
  }
  function save(o: ShopOrder, action: string, reference?: string) {
    o.history.push({ action, at: now(), reference });
    db.prepare("INSERT INTO shop_orders VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(
      o.id,
      JSON.stringify(o),
    );
  }
  function active(s: Stage) {
    return (
      !s.reversed &&
      !!s.creditId &&
      !!db
        .prepare("SELECT 1 FROM shop_credits WHERE id=? AND reference=? AND cents=? AND reversedAt IS NULL")
        .get(s.creditId, s.reference, s.amountCents)
    );
  }
  function verify(o: ShopOrder) {
    for (const [i, s] of o.stages.entries()) {
      check(s.amountCents === o.amounts[i] && (!s.creditId || s.reversed || active(s)));
      if (s.released)
        check(
          s.creditId &&
            s.artifact === report(o, s) &&
            s.digest === hash(o.termsHash + s.reference + s.artifact),
        );
    }
  }
  function visible(o: ShopOrder) {
    const blocked = suppressed(o.buyer);
    return {
      ...o,
      marketing: !blocked && o.marketing,
      suppressed: blocked,
      status: blocked && ["enquiry", "quoted"].includes(o.status) ? "suppressed" : o.status,
      accepted: o.status === "accepted",
      costCents: 0,
      settledCents: o.stages.reduce((sum, s) => sum + (active(s) ? s.amountCents : 0), 0),
      refundCents: o.stages.reduce((sum, s) => sum + (s.reversed ? s.amountCents : 0), 0),
    };
  }
  function snapshot() {
    const ids = db.prepare("SELECT id FROM shop_orders ORDER BY rowid").pluck().all();
    return {
      shops,
      orders: ids.map((id) => {
        const o = read(id);
        verify(o);
        return visible(o);
      }),
    };
  }
  const apply = db.transaction((c: Record<string, unknown>) => {
    const o = read(c.orderId);
    if (c.action === "approve") {
      check(o.status === "enquiry" && c.termsHash === o.termsHash && !suppressed(o.buyer));
      o.status = "quoted";
      save(o, "approve");
      return snapshot();
    }
    const s = o.stages.find((v) => v.reference === c.reference);
    check(s);
    if (c.action === "reverse") {
      check(s.creditId && c.creditId === s.creditId);
      if (s.reversed) return snapshot();
      check(active(s));
      db.prepare("UPDATE shop_credits SET reversedAt=? WHERE id=?").run(now(), s.creditId);
      s.reversed = true;
      o.status = "reversed";
    } else {
      verify(o);
      check(o.status !== "reversed");
      if (c.action === "settle") {
        check(
          typeof c.creditId === "string" &&
            /^[A-Za-z0-9._-]{1,100}$/.test(c.creditId) &&
            c.amountCents === s.amountCents &&
            (c.currency === undefined || c.currency === "AUD"),
        );
        if (c.creditId === s.creditId && active(s)) return snapshot();
        check(o.status === "invoiced" && !s.creditId && s === o.stages.find((v) => !v.released));
        db.prepare("INSERT INTO shop_credits VALUES(?,?,?,?,NULL)").run(
          c.creditId,
          s.reference,
          s.amountCents,
          now(),
        );
        s.creditId = c.creditId;
        o.status = "settled";
      } else {
        check(c.action === "release" && active(s));
        if (s.released) return snapshot();
        check(o.status === "settled" && s === o.stages.find((v) => !v.released));
        s.artifact = report(o, s);
        s.digest = hash(o.termsHash + s.reference + s.artifact);
        s.released = true;
        o.status = o.stages.every((v) => v.released) ? "delivered" : "invoiced";
      }
    }
    save(o, c.action, s.reference);
    return snapshot();
  }).immediate;

  const buyerAction = db.transaction(
    (shop: (typeof shops)[number], buyer: string, id: string, f: URLSearchParams) => {
      const action = f.get("action");
      if (action === "enquire") {
        check(
          canTrade() &&
            !suppressed(buyer) &&
            f.get("permission") === "yes" &&
            f.get("plan") &&
            ["single", "split"].includes(f.get("plan")!),
        );
        if (db.prepare("SELECT 1 FROM shop_orders WHERE id=?").get(id)) return;
        const amounts = f.get("plan") === "single" ? [shop.totalCents] : [5000, shop.totalCents - 5000];
        const terms = `v1 · ${shop.name} · ${shop.offer}. ${shop.scope} Use only the two sample packaging CSVs (AUD per unit). ${amounts.length === 1 ? "Upfront" : "Input check then report"} · ${amounts.map(money).join(" + ")} AUD. Each stage due within 48 hours of its cleared transfer. Correction or refund for errors. One order only. No renewal.`;
        const termsHash = hash(JSON.stringify([id, shop.id, buyer, terms, amounts, files]));
        save(
          {
            id,
            buyer,
            businessId: shop.id,
            terms,
            termsHash,
            inputs: files,
            amounts,
            totalCents: shop.totalCents,
            history: [],
            stages: [],
            status: "enquiry",
            marketing: f.get("marketing") === "yes",
          },
          action,
        );
        return;
      }
      const o = read(id);
      check(o.buyer === buyer && o.businessId === shop.id && f.get("terms") === o.termsHash);
      verify(o);
      if (action === "stop") {
        db.prepare("INSERT OR IGNORE INTO shop_suppression VALUES(?,?)").run(buyer, now());
      } else if (action === "accept") {
        check(canTrade() && !suppressed(buyer) && o.status === "quoted" && f.get("inputs") === "yes");
        o.due = new Date(now() + 7 * 86400000).toISOString().slice(0, 10);
        o.stages = o.amounts.map((amountCents) => ({
          amountCents,
          reference: "SIM-" + nonce(),
          creditId: null,
          released: false,
          reversed: false,
        }));
        o.status = "invoiced";
      } else {
        check(
          o.status === "delivered" &&
            o.stages.every((s) => active(s) && s.released) &&
            (action === "acceptDelivery" || action === "dispute"),
        );
        o.status = action === "acceptDelivery" ? "accepted" : "disputed";
      }
      save(o, action);
    },
  ).immediate;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    try {
      const host = "127.0.0.1:" + req.socket.localPort;
      check(req.headers.host === host && req.socket.remoteAddress === "127.0.0.1");
      const path = req.url;

      const match = path?.match(/^\/(audit|stock)(?:\/([a-f0-9]{32})\.([a-f0-9]{64}))?$/);

      const cookie = req.headers.cookie?.match(
        new RegExp(`(?:^|; )${cookieName}=([a-f0-9]{32})[.]([a-f0-9]{64})(?:;|$)`),
      );
      let buyer = cookie?.[1];
      if (!buyer || cookie?.[2] !== sign("buyer" + buyer)) {
        check(req.method === "GET" && ((!!match && !match[2]) || path === "/"));
        buyer = nonce();
        res.setHeader(
          "Set-Cookie",
          `${cookieName}=${buyer}.${sign("buyer" + buyer)}; Path=/; HttpOnly; SameSite=Lax`,
        );
      }
      if (path === "/" && req.method === "GET") {
        const links = db
          .prepare("SELECT id FROM shop_orders WHERE json_extract(data,'$.buyer')=? ORDER BY rowid DESC")
          .pluck()
          .all(buyer)
          .map((id) => {
            const order = read(id);
            const route = "/" + order.businessId;
            return {
              path: route + "/" + order.id + "." + sign(route + buyer + order.id),
              label: order.businessId + " · " + order.id.slice(0, 8),
            };
          });
        return res.end(renderShop(shops, undefined, undefined, undefined, false, links));
      }
      check(match);
      const shop = shops.find((s) => s.id === match[1])!;
      const id = match[2] || nonce();
      const signature = sign(shop.path + buyer + id);
      check(!match[2] || signature === match[3]);
      if (req.method === "GET") {
        const o = match[2] ? read(id) : undefined;
        if (o) {
          check(o.buyer === buyer && o.businessId === shop.id);
          verify(o);
        }
        return res.end(
          renderShop(shops, shop, shop.path + "/" + id + "." + signature, o && visible(o), suppressed(buyer)),
        );
      }
      check(
        req.method === "POST" &&
          match[2] &&
          req.headers.origin === "http://" + host &&
          req.headers["content-type"]?.split(";")[0] === "application/x-www-form-urlencoded",
      );
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        check(body.length < 2048);
      }
      buyerAction(shop, buyer, id, new URLSearchParams(body));
      res.writeHead(303, { Location: path! }).end();
    } catch {
      res
        .writeHead(403)
        .end("Order unavailable. Return to your original browser and refresh your private link.");
    }
  });
  return { server, apply, snapshot };
}
