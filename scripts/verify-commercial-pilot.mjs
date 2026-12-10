import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const home = mkdtempSync(join(tmpdir(), "archipelago-commercial-"));
const entry = resolve("dist/index.js");
const inHome = (directory, ...args) => JSON.parse(execFileSync(process.execPath, [entry, "pilot", ...args], {
  env: { PATH: process.env.PATH, ARCHIPELAGO_HOME: directory },
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
}));
const run = (...args) => inHome(home, ...args);
const write = (name, value) => {
  const file = join(home, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
  return file;
};
const record = (order, event) => run("record", order, write("event.json", event));
const common = { buyer: "customer-1", source: "concentrus-referral-1", mappingId: "supplier-1-usd-each",
  scope: "Supplier 1, USD each", maxCostCents: 10000 };
const payment = { kind: "payment", ref: "stripe-demo:payment-1", cents: 29900 };

try {
  const before = write("before.csv", '"sku","unit_price"\r\n"ABC-1","10.00"\r\nRETIRED,4\r\n');
  const after = write("after.csv", "sku,unit_price\nABC-1,12.50\nNEW,9\n");
  const newest = write("newest.csv", "sku,unit_price\nABC-1,13.50\nNEW,9\n");
  const cases = write("cases.csv", "sku,unit_price\nA,1\na,2\n");
  const inLocale = (locale, args) => execFileSync(process.execPath, args, {
    env: { PATH: process.env.PATH, LANG: locale, LC_ALL: locale }, encoding: "utf8",
  });
  const localeProbe = ["-e", "process.stdout.write(Intl.Collator().resolvedOptions().locale)"];
  assert.notEqual(inLocale("en_US.UTF-8", localeProbe), inLocale("da_DK.UTF-8", localeProbe));
  const compareArgs = [entry, "pilot", "compare", cases, after];
  assert.equal(inLocale("en_US.UTF-8", compareArgs), inLocale("da_DK.UTF-8", compareArgs));
  const quote = write("audit.json", {
    ...common, id: "audit-1", kind: "audit", rail: "card", priceCents: 29900, nextUpdateOn: "2027-01-10",
  });
  run("open", quote, before, after);
  assert.equal(run("open", quote, before, after).order.priceCents, 29900);
  assert.throws(() => run("open", quote, before, newest), /different terms or inputs/i);
  assert.throws(() => run("prepare", "audit-1"), /reconciled payment/i);
  assert.throws(() => record("audit-1", { ...payment, cents: 29899 }), /quoted price/i);
  record("audit-1", payment);
  record("audit-1", payment);
  const audit = run("prepare", "audit-1");
  assert.deepEqual(audit.changes, [
    { sku: "ABC-1", beforeCents: 1000, afterCents: 1250 },
    { sku: "RETIRED", beforeCents: 400, afterCents: null },
    { sku: "NEW", beforeCents: null, afterCents: 900 },
  ]);
  record("audit-1", { kind: "delivery", ref: "message-1", fingerprint: audit.fingerprint });
  record("audit-1", { kind: "acceptance", ref: "reply-1", accepted: true });
  record("audit-1", { kind: "cost", ref: "time-1", category: "review", minutes: 30, cents: 2500 });
  record("audit-1", { kind: "cost", ref: "delivery-fee-1", category: "delivery", cents: 400 });
  record("audit-1", { kind: "cost", ref: "export-fee-1", category: "data", cents: 500 });
  record("audit-1", { kind: "refund", ref: "stripe-demo:refund-1", cents: 1000 });
  record("audit-1", { kind: "refund", ref: "stripe-demo:refund-1", cents: 1000 });
  assert.throws(() => record("audit-1", { kind: "refund", ref: "stripe-demo:refund-1", cents: 2000 }), /different details/i);
  assert.throws(() => record("audit-1", { kind: "refund", ref: "stripe-demo:bad-refund", cents: 28901 }), /refunds exceed/i);
  const auditView = run("show", "audit-1");
  assert.equal(auditView.money.collectedCents, 29900);
  assert.equal(auditView.money.contributionCents, 25500);
  assert.equal(auditView.money.reviewMinutes, 30);
  assert.deepEqual(run("due", "2027-01-10").map(row => row.order.id), ["audit-1"]);
  record("audit-1", { kind: "follow-up", ref: "reply-2", note: "Buyer queried ABC-1; asked for another comparison." });
  assert.deepEqual(run("due", "2027-01-10"), []);

  const repeat = write("repeat.json", {
    ...common, id: "audit-2", kind: "audit", rail: "bank", priceCents: 19900, previousOrderId: "audit-1",
  });
  const wrongMapping = write("wrong-mapping.json", {
    ...common, id: "wrong-mapping", kind: "audit", rail: "bank", priceCents: 19900,
    previousOrderId: "audit-1", mappingId: "different-supplier",
  });
  assert.throws(() => run("open", wrongMapping, after, newest), /same buyer, supplier mapping, referral/i);
  const wrongReferral = write("wrong-referral.json", {
    ...common, id: "wrong-referral", kind: "audit", rail: "bank", priceCents: 19900,
    previousOrderId: "audit-1", source: "unrelated-referral",
  });
  assert.throws(() => run("open", wrongReferral, after, newest), /same buyer, supplier mapping, referral/i);
  run("open", repeat, after, newest);
  assert.equal(run("show", "audit-1").repeatPaidOrderId, null);
  const repeatPayment = { kind: "payment", ref: "bank-demo:deposit-1", cents: 19900 };
  record("audit-2", repeatPayment);
  record("audit-2", repeatPayment);
  assert.equal(run("show", "audit-1").repeatPaidOrderId, "audit-2");
  const other = write("other.json", { ...common, id: "other", kind: "audit", rail: "card", priceCents: 29900 });
  run("open", other, before, after);
  assert.throws(() => record("other", payment), /evidence.*another order/i);
  record("other", { ...payment, ref: "stripe-demo:payment-2" });
  record("other", { kind: "refund", ref: "stripe-demo:refund-2", cents: 29899 });
  assert.equal(run("show", "other").overContributionBudget, true);
  assert.throws(() => run("prepare", "other"), /full reconciled payment with no refunds/i);
  const duplicate = write("invalid.csv", "sku,unit_price\nABC-1,1\nABC-1,2\n");
  assert.throws(() => run("compare", before, duplicate), /duplicate SKU/i);

  const implementation = write("implementation.json", {
    ...common, id: "install-1", kind: "implementation", rail: "escrow", priceCents: 75000,
  });
  run("open", implementation);
  assert.throws(() => run("prepare", "install-1", before, after), /funded milestone/i);
  const funding = { kind: "funding", ref: "market-demo:milestone-1", cents: 75000 };
  const release = { kind: "payment", ref: "market-demo:release-1", milestoneRef: funding.ref, cents: 75000 };
  record("install-1", funding);
  assert.throws(() => record("install-1", release), /documented submission/i);
  const handoff = run("prepare", "install-1", before, after);
  assert.deepEqual(handoff, run("compare", before, after));
  assert.deepEqual(handoff, run("prepare", "install-1"));
  assert.equal(run("show", "install-1").money.collectedCents, 0);
  assert.throws(() => record("install-1", { kind: "delivery", ref: "submission-1", fingerprint: "0".repeat(64) }), /exact prepared/i);
  record("install-1", { kind: "delivery", ref: "submission-1", fingerprint: handoff.fingerprint });
  const correction = run("revise", "install-1", "approved-correction", before, newest);
  assert.deepEqual(correction, run("revise", "install-1", "approved-correction", before, newest));
  assert.throws(() => record("install-1", release), /documented submission/i);
  record("install-1", { kind: "correction-delivery", ref: "submission-2", fingerprint: correction.fingerprint });
  record("install-1", { kind: "acceptance", ref: "milestone-accepted", accepted: true });
  assert.throws(() => record("install-1", { ...release, milestoneRef: "market-demo:other" }), /match the funded milestone/i);
  record("install-1", release);
  assert.equal(run("show", "install-1").money.collectedCents, 75000);
  const cancelled = write("cancelled.json", {
    ...common, id: "install-cancelled", kind: "implementation", rail: "escrow", priceCents: 75000,
  });
  run("open", cancelled);
  record("install-cancelled", { ...funding, ref: "market-demo:milestone-cancelled" });
  record("install-cancelled", { kind: "funding-cancelled", ref: "market-demo:cancellation-1" });
  assert.throws(() => run("prepare", "install-cancelled", before, after), /funded milestone/i);
  assert.equal(run("list").length, 5);
  const recovery = mkdtempSync(join(tmpdir(), "archipelago-commercial-recovery-"));
  try {
    const backup = join(recovery, "backup");
    const restored = join(recovery, "restored");
    for (const args of [["backup-fleet", home, backup], ["restore-fleet", backup, restored]]) {
      execFileSync(process.execPath, [resolve("scripts/backup-restore.mjs"), ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    assert.deepEqual(inHome(restored, "list"), run("list"));
    assert.deepEqual(inHome(restored, "show", "audit-1"), run("show", "audit-1"));
    assert.deepEqual(inHome(restored, "prepare", "install-1"), correction);
  } finally {
    rmSync(recovery, { recursive: true, force: true });
  }
  console.log("Commercial pilot CLI passed: card and bank reconciliation, linked repeat purchase, exact contribution, and funded CSV handoff with separate escrow release.");
  console.log("Fleet restore preserved all commercial orders and the pinned correction.");
} finally {
  rmSync(home, { recursive: true, force: true });
}
