import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { fleetDirectory } from "./fleet-paths.js";
import { supplierAuditOffer } from "./supplier-audit-offer.js";
import { digest, salesEmail, salesText, withSales } from "./sales-store.js";
import { commercialMailAddressKey, removedAddress } from "./sales-retention.js";
import { suppressed, withdrawn } from "./sales-permission.js";

function receive(body: unknown, identity: number | null) {
  if (typeof body !== "string" || body.length > 4096) return 400;
  const fields = new URLSearchParams(body);
  if (fields.size !== 4 || fields.get("contact") !== "email") return 400;
  let email, organization;
  try {
    email = salesEmail(fields.get("email"));
    organization = salesText(fields.get("organization"), "organisation", 120);
  } catch {
    return 400;
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &.,'’()/+-]*$/u.test(organization) || withdrawn(organization)) return 400;
  const { revision, identityRevision } = supplierAuditOffer("USD");
  if (fields.get("revision") !== revision || identityRevision !== identity) return 409;
  const id = `web-${digest(commercialMailAddressKey(email))}`;
  withSales(db => db.transaction(() => {
    if (suppressed(db, email) || removedAddress(db, email) ||
        db.prepare("SELECT 1 FROM sales_leads WHERE email=?").get(email)) return;
    db.prepare(`INSERT INTO sales_leads (id, organization, sourceUrl, evidence, discoveredAt, stage, email)
      VALUES (?, ?, ?, ?, ?, 'found', ?) ON CONFLICT DO NOTHING`)
      .run(id, organization, `mailto:${email}`, `Public site · one quote by email from Archipelago only. Unverified request for USD supplier audit, terms ${revision}.`, Date.now(), email);
  }).immediate());
  return 202;
}

export async function previewEnquiries() {
  const fleet = fleetDirectory();
  const { text, sample, revision, identityRevision, amountCents } = supplierAuditOffer("USD");
  const entry = fileURLToPath(new URL("../scripts/public-enquiry/server.mjs", import.meta.url));
  const files = [
    "workspace-library.js", "workspace-dom.js", "workspace-library.css", "workspace-theme.css",
    "design-system/styles/tokens.css", "design-system/styles/assets.css", "design-system/styles/components.css",
    "design-system/assets/geist-variable.woff2", "halftone-clouds.png",
  ].map(file => fileURLToPath(new URL(`./dashboard/public/${file}`, import.meta.url)));
  files.push(...["site.css", "site.js"].map(file => fileURLToPath(new URL(`../scripts/public-enquiry/${file}`, import.meta.url))));
  const listener = fork(entry, files, {
    env: {},
    execArgv: ["--permission", ...[entry, ...files].map(file => `--allow-fs-read=${file}`)],
  });
  const ready = new Promise<number>((resolve, reject) => {
    listener.once("error", reject);
    listener.once("exit", () => reject(new Error("Preview stopped before it was ready.")));
    listener.once("message", port => {
      if (typeof port === "number") resolve(port);
      else listener.kill();
    });
  });
  listener.send({ text, sample, revision, amountCents });
  const port = await ready;
  listener.on("message", message => {
    if (!message || typeof message !== "object" || !("id" in message) || typeof message.id !== "number" ||
        !("body" in message)) return;
    let status;
    try {
      status = fleetDirectory() === fleet ? receive(message.body, identityRevision) : 409;
    } catch {
      status = 503;
    }
    if (listener.connected) listener.send({ id: message.id, status });
  });
  const close = async () => {
    if (listener.exitCode !== null || listener.signalCode !== null) return;
    const exit = once(listener, "exit");
    listener.kill();
    await exit;
  };
  return { origin: `http://127.0.0.1:${port}`, close };
}
