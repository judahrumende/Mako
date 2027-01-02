// Card input, authentication and final payment confirmation stay on Stripe Checkout.
// The local ledger never treats capture as bank settlement.
import { randomUUID } from "node:crypto";
import { audCents, readFinanceDatabase, withFinanceDatabase } from "../manual-finance.js";
import { hostEffectDigest, runRuntimeHostEffect } from "../continuity/host-coordinator.js";

let launcherKey: string | undefined;

export async function connectStripeKeychain() {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "archipelago-pay-"));
  try {
    const binary = join(directory, "StripeKeychain");
    execFileSync("/usr/bin/swiftc", ["scripts/stripe-keychain.swift", "-o", binary]);
    const key = execFileSync(binary, [], {encoding:"utf8", stdio:["inherit","pipe","inherit"]});
    const mode = process.env.ARCHIPELAGO_PAY_APPROVED_LIVE === "1" ? "live" : "test";
    if (!new RegExp("^[rs]k_" + mode + "_[a-zA-Z0-9]+$").test(key)) throw new Error("Wrong key mode");
    const result = await stripe(key, "checkout/sessions?limit=1");
    if (result.object !== "list" || !Array.isArray(result.data)) throw new Error("Check Stripe access");
    launcherKey = key;
    console.log("Stripe Checkout connected (" + mode + ").");
  } finally {
    rmSync(directory, {recursive:true, force:true});
  }
}

function provider() {
  const key = launcherKey ?? process.env.ARCHIPELAGO_PAY_STRIPE_SECRET;
  if (key && /^[rs]k_test_/.test(key)) return { key, mode: "test" };
  if (key && /^[rs]k_live_/.test(key) && process.env.ARCHIPELAGO_PAY_APPROVED_LIVE === "1") return { key, mode: "live" };
  return null;
}
type Session = { id: string; mode: string; customer: string; session: string | null; amount: number; status: string; brand: string | null; last4: string | null };

export function hostedStatus() {
  const config = provider();
  if (!config) return null;
  return readFinanceDatabase(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='pay_checkout' AND type='table'").get()) return { mode: config.mode };
    const saved = db.prepare("SELECT brand,last4 FROM pay_checkout WHERE mode=? AND status='saved' ORDER BY rowid DESC LIMIT 1").get(config.mode);
    const pending = db.prepare("SELECT id,amount,status FROM pay_checkout WHERE mode=? AND status IN ('open','captured')").get(config.mode);
    return { mode: config.mode, saved, pending };
  }) ?? { mode: config.mode };
}

async function stripe(key:string, path:string, data?: Record<string,string>, id?:string) {
  const perform = async () => {
    const response = await fetch("https://api.stripe.com/v1/" + path, {
      method: data ? "POST" : "GET", redirect:"error", signal:AbortSignal.timeout(12000),
      headers: { Authorization:"Bearer " + key, ...(id ? {"Idempotency-Key":id} : {}) },
      body: data ? new URLSearchParams(data) : undefined,
    });
    if (!response.ok) throw new Error("Check the Stripe connection and retry.");
    return response.json();
  };
  if (!data) return perform();
  if (!id) throw new Error("Stripe write requires a stable idempotency key.");
  const digest = hostEffectDigest({ path, id, data });
  return runRuntimeHostEffect(`stripe-pay-hosted:${hostEffectDigest(id)}`, digest, perform);
}

export async function checkout(body:Record<string,unknown>, origin:string) {
  const config = provider();
  if (!config || body.confirmed !== true) throw new Error("Check card processing settings.");
  const { key, mode } = config;
  const row = withFinanceDatabase(db => db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS pay_checkout(id TEXT PRIMARY KEY,mode TEXT NOT NULL,customer TEXT NOT NULL,
      session TEXT,amount INTEGER NOT NULL,status TEXT NOT NULL,brand TEXT,last4 TEXT)`);
    const existing = db.prepare<[string],Session>("SELECT * FROM pay_checkout WHERE mode=? AND status IN ('open','captured')").get(mode);
    if (existing) {
      if (body.kind !== "check-card" || existing.id !== body.id || existing.status !== "open") throw new Error("Check your previous payment first.");
      return existing;
    }
    if (body.kind !== "setup-card" && body.kind !== "fund-card") throw new Error("Check your saved card.");
    const saved = db.prepare<[string],Session>("SELECT * FROM pay_checkout WHERE mode=? AND status='saved' ORDER BY rowid DESC LIMIT 1").get(mode);
    const amount = body.kind === "fund-card" ? audCents(body.amount) : 0;
    if (amount && (!saved || amount < 50)) throw new Error("Check your card and enter at least A$0.50.");
    const id = randomUUID();
    db.prepare("INSERT INTO pay_checkout(id,mode,customer,amount,status) VALUES (?,?,?,?,'open')").run(id,mode,saved?.customer ?? "",amount);
    return db.prepare<[string],Session>("SELECT * FROM pay_checkout WHERE id=?").get(id)!;
  }).immediate());
  if (!row.customer) {
    const customer = await stripe(key,"customers",{"metadata[wallet]":row.id},row.id+"-customer");
    if (!/^cus_[a-zA-Z0-9]+$/.test(customer.id)) throw new Error("Check your Stripe customer.");
    row.customer = customer.id;
    withFinanceDatabase(db=>db.prepare("UPDATE pay_checkout SET customer=? WHERE id=?").run(row.customer,row.id));
  }
  const returnUrl = origin + "/pay";
  const session = row.session
    ? await stripe(key, "checkout/sessions/"+row.session+(row.amount?"?expand[]=payment_intent":"?expand[]=setup_intent.payment_method"))
    : await stripe(key, "checkout/sessions", {
      mode: row.amount ? "payment":"setup", customer: row.customer, client_reference_id: row.id,
      "payment_method_types[0]":"card", success_url:returnUrl, cancel_url:returnUrl,
      ...(row.amount ? {
        "line_items[0][price_data][currency]":"aud","line_items[0][quantity]":"1",
        "line_items[0][price_data][unit_amount]":String(row.amount),
        "line_items[0][price_data][product_data][name]":"Mako · Operating funds",
        "saved_payment_method_options[allow_redisplay_filters][0]":"unspecified",
        "saved_payment_method_options[allow_redisplay_filters][1]":"always",
      } : { currency:"aud", "custom_text[submit][message]":"Save this card for future owner-confirmed payments to this workspace." }),
    },row.id);
  if (!/^cs_[a-zA-Z0-9_]+$/.test(session.id) || (row.session && session.id!==row.session) ||
      session.livemode!==(mode==="live") || session.customer!==row.customer || session.client_reference_id!==row.id ||
      session.mode!==(row.amount?"payment":"setup")) throw new Error("Check the payment identity.");
  if (!row.session) withFinanceDatabase(db=>db.prepare("UPDATE pay_checkout SET session=? WHERE id=? AND session IS NULL").run(session.id,row.id));
  if (session.status==="open") {
    if (body.expire === true && row.session) {
      const result = await stripe(key,"checkout/sessions/"+row.session+"/expire",{},row.id+"-expire");
      if (result.status!=="expired") throw new Error("Check whether payment completed.");
      session.status="expired";
    } else {
      if (new URL(session.url).origin !== "https://checkout.stripe.com") throw new Error("Check the hosted payment page.");
      return {url: session.url};
    }
  }
  if (session.status==="expired") {
    withFinanceDatabase(db=>db.prepare("UPDATE pay_checkout SET status='expired' WHERE id=? AND status='open'").run(row.id));
    return {status:"expired"};
  }
  if (session.status!=="complete" || !row.session) throw new Error("Check your pending session again.");
  if (!row.amount) {
    const method = session.setup_intent?.payment_method;
    if (session.setup_intent?.status!=="succeeded" || method?.customer!==row.customer || method.type!=="card" ||
        !/^\d{4}$/.test(method.card.last4)) throw new Error("Check your card setup.");
    withFinanceDatabase(db=>db.prepare("UPDATE pay_checkout SET status='saved',brand=?,last4=? WHERE id=? AND status='open'")
      .run(method.card.brand,method.card.last4,row.id));
    return {status:"saved"};
  }
  const intent = session.payment_intent;
  if (session.payment_status!=="paid" || session.amount_total!==row.amount || session.currency!=="aud" ||
      intent?.status!=="succeeded" || intent.amount_received!==row.amount || intent.currency!=="aud" || intent.customer!==row.customer)
    throw new Error("Check the payment amount and status.");
  const status = mode==="live" ? "captured" : "tested";
  withFinanceDatabase(db=>db.prepare("UPDATE pay_checkout SET status=? WHERE id=? AND status='open'").run(status,row.id));
  return {status};
}
