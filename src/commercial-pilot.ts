import type Database from "better-sqlite3";
import { sameSupplierSource } from "./skills/supplier-export.js";
import { checkedChanges } from "./skills/supplier-accuracy.js";
import { parsePilotEvent, type PilotEvent, type PilotQuote, type SupplierResult } from "./commercial-pilot-input.js";

type OrderRow = { terms: string; result: string | null };
type EntryRow = { payload: string; recorded_at: string };
type RevisionRow = { approval_ref: string; result: string };

function releaseComparison(result: SupplierResult) {
  const { sources, sourceDigest, format, fingerprint, changes } = result;
  if (!sources || !sourceDigest || format !== "sku-unit-price-usd-v1") {
    throw new Error("Review the original approved source files before releasing this comparison.");
  }
  checkedChanges({ ...sources, currency: "USD", fingerprint, artifact: JSON.stringify(changes) }, "stable");
  return { sourceDigest, format, fingerprint, changes };
}

function sameResult(saved: SupplierResult | null, candidate: SupplierResult | null) {
  if (!saved || !candidate) return saved === candidate;
  return sameSupplierSource(saved, candidate) && saved.fingerprint === candidate.fingerprint && saved.format === candidate.format &&
    JSON.stringify(saved.changes) === JSON.stringify(candidate.changes);
}

function account(entries: PilotEvent[]) {
  let collectedCents = 0;
  let refundedCents = 0;
  let reversedCents = 0;
  let reviewMinutes = 0;
  const costs = { review: 0, data: 0, delivery: 0, fees: 0, labor: 0, other: 0 };
  for (const entry of entries) {
    switch (entry.kind) {
      case "payment": collectedCents += entry.cents; break;
      case "refund": refundedCents += entry.cents; break;
      case "reversal": reversedCents += entry.cents; break;
      case "cost":
        costs[entry.category] += entry.cents;
        if (entry.category === "review") reviewMinutes += entry.minutes;
        break;
    }
  }
  const netCashCents = collectedCents - refundedCents - reversedCents;
  const directCostCents = Object.values(costs).reduce((total, cost) => total + cost, 0);
  return { currency: "USD", collectedCents, refundedCents, reversedCents, netCashCents,
    directCostCents, contributionCents: netCashCents - directCostCents, reviewMinutes, costs };
}

function paymentHeld(entries: PilotEvent[]) {
  const unresolved = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "hold") unresolved.add(entry.ref);
    if (entry.kind === "resolve-hold") unresolved.delete(entry.ref);
  }
  return unresolved.size > 0;
}

export function commercialPilot(db: Database.Database) {
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_orders (
      id TEXT PRIMARY KEY NOT NULL,
      previous_order_id TEXT UNIQUE REFERENCES pilot_orders(id),
      terms TEXT NOT NULL,
      result TEXT
    );
    CREATE TABLE IF NOT EXISTS pilot_entries (
      order_id TEXT NOT NULL REFERENCES pilot_orders(id),
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      UNIQUE(order_id, kind, ref)
    );
    CREATE TABLE IF NOT EXISTS pilot_revisions (
      order_id TEXT PRIMARY KEY NOT NULL REFERENCES pilot_orders(id),
      approval_ref TEXT NOT NULL,
      result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pilot_replacements (
      original_id TEXT PRIMARY KEY REFERENCES pilot_orders(id),
      replacement_id TEXT UNIQUE NOT NULL REFERENCES pilot_orders(id)
    );
    CREATE TABLE IF NOT EXISTS pilot_drafts (
      id TEXT PRIMARY KEY NOT NULL,
      payload TEXT NOT NULL,
      revision INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_cash_evidence
      ON pilot_entries(kind, ref) WHERE kind IN ('funding', 'payment', 'refund');
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_reversal_evidence ON pilot_entries(ref) WHERE kind = 'reversal';
    DROP INDEX IF EXISTS pilot_single_entry;
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_single_entry_v2
      ON pilot_entries(order_id, kind) WHERE kind NOT IN ('cost', 'refund', 'reversal', 'hold', 'resolve-hold');
  `);
  const find = db.prepare<[string], OrderRow>("SELECT terms, result FROM pilot_orders WHERE id = ?");
  const findEntries = db.prepare<[string], EntryRow>("SELECT payload, recorded_at FROM pilot_entries WHERE order_id = ? ORDER BY rowid");
  const findRepeat = db.prepare<[string], { id: string }>("SELECT id FROM pilot_orders WHERE previous_order_id = ?");
  const findReplacement = db.prepare<[string], { id: string }>("SELECT replacement_id AS id FROM pilot_replacements WHERE original_id = ?");
  const findRevision = db.prepare<[string], RevisionRow>("SELECT approval_ref, result FROM pilot_revisions WHERE order_id = ?");

  function read(id: string) {
    const row = find.get(id);
    if (!row) throw new Error(`Commercial pilot order ${id} not found.`);
    const order: PilotQuote = JSON.parse(row.terms);
    const revision = findRevision.get(id);
    const payload = revision?.result ?? row.result;
    const result: SupplierResult | null = payload === null ? null : JSON.parse(payload);
    const trail = findEntries.all(id).map(({ payload, recorded_at }) => ({
      entry: parsePilotEvent(JSON.parse(payload)), recordedAt: recorded_at,
    }));
    const entries = trail.map(({ entry }) => entry);
    return { order, result, revision, trail, entries, money: account(entries) };
  }

  function show(id: string) {
    const { order, result, revision, trail, entries, money } = read(id);
    const acceptance = entries.find(entry => entry.kind === "acceptance");
    const followUp = entries.find(entry => entry.kind === "follow-up");
    const delivery = entries.find(entry => entry.kind === "delivery");
    const correction = entries.find(entry => entry.kind === "correction-delivery");
    const repeat = findRepeat.get(id);
    const repeatState = repeat ? read(repeat.id) : undefined;
    return {
      order, money, overCostCeiling: money.directCostCents > order.maxCostCents,
      overContributionBudget: money.directCostCents + money.refundedCents + money.reversedCents > order.maxCostCents,
      collectedBasis: "operator-reconciled",
      funded: entries.some(entry => entry.kind === "funding") && !entries.some(entry => entry.kind === "funding-cancelled"),
      paymentHeld: paymentHeld(entries),
      structuredPayment: entries.some(entry => entry.kind === "payment" && !!entry.receipt),
      invoiceRef: entries.find(entry => entry.kind === "invoice")?.ref ?? null,
      voided: entries.some(entry => entry.kind === "quote-void"),
      replacementId: findReplacement.get(id)?.id ?? null,
      correctionRequested: entries.some(entry => entry.kind === "correction-request"),
      prepared: result !== null, deliveryReceipt: delivery?.ref ?? null,
      correction: revision ? { approvalRef: revision.approval_ref, deliveryReceipt: correction?.ref ?? null } : null,
      accepted: acceptance?.accepted ?? null, followUp: followUp ?? null,
      repeatOrderId: repeat?.id ?? null,
      repeatPaidOrderId: repeat && repeatState && repeatState.money.netCashCents > 0 &&
        repeatState.money.reversedCents === 0 && !paymentHeld(repeatState.entries) ? repeat.id : null,
      trail,
    };
  }

  function fulfillment(state: ReturnType<typeof read>) {
    if (state.entries.some(entry => entry.kind === "quote-void")) throw new Error("This quote was voided.");
    if (paymentHeld(state.entries) || state.money.reversedCents > 0) {
      throw new Error("Report release is paused. Review the payment issue.");
    }
    if (state.order.kind === "audit") {
      if (state.order.requireReceipt && !state.entries.some(entry => entry.kind === "payment" && !!entry.receipt)) {
        throw new Error("Record the confirmed live USD receipt details before opening the report.");
      }
      if (state.money.netCashCents !== state.order.priceCents) {
        throw new Error("The audit requires a full reconciled payment with no refunds before release.");
      }
      return;
    }
    if (!state.entries.some(entry => entry.kind === "funding") ||
        state.entries.some(entry => entry.kind === "funding-cancelled")) {
      throw new Error("Confirm an active funded milestone before preparing the implementation.");
    }
  }

  const open = db.transaction((order: PilotQuote, result: SupplierResult | null, expectedDraftRevision?: number) => {
    const terms = JSON.stringify(order);
    const suppliedResult = result === null ? null : JSON.stringify(result);
    const existing = find.get(order.id);
    if (existing) {
      const original = existing.result === null ? null : JSON.parse(existing.result);
      if (existing.terms !== terms || (order.kind === "audit" && !sameResult(original, result))) {
        throw new Error("The order ID already exists with different terms or inputs.");
      }
      if (order.kind === "audit" && !original?.sources && result?.sources) {
        releaseComparison(result);
        db.prepare("UPDATE pilot_orders SET result=? WHERE id=?").run(suppliedResult, order.id);
      }
      return show(order.id);
    }
    if (expectedDraftRevision !== undefined) {
      const draft = db.prepare<[string], { revision: number }>("SELECT revision FROM pilot_drafts WHERE id = ?").get(order.id);
      if ((draft?.revision ?? 0) !== expectedDraftRevision) {
        throw new Error("This draft changed in another tab. Reopen it from Work.");
      }
    }
    const previous = order.kind === "audit" ? order.previousOrderId : undefined;
    const replacementFor = order.kind === "audit" ? order.replacementFor : undefined;
    if (replacementFor) {
      const original = show(replacementFor);
      if (!original.voided || original.order.kind !== "audit" || original.order.buyer !== order.buyer ||
          original.order.mappingId !== order.mappingId || original.order.source !== order.source ||
          original.order.previousOrderId !== previous || original.replacementId) {
        throw new Error("Choose a voided audit with matching buyer, mapping, referral, and prior order.");
      }
    }
    if (previous) {
      const prior = show(previous);
      if (!prior.accepted || prior.paymentHeld || prior.voided || prior.money.reversedCents > 0 ||
          prior.order.kind !== "audit" || prior.order.buyer !== order.buyer ||
          prior.order.mappingId !== order.mappingId || prior.order.source !== order.source ||
          !prior.followUp || prior.money.netCashCents <= 0 ||
          (order.requireReceipt && prior.money.netCashCents !== prior.order.priceCents)) {
        throw new Error("Link repeats to a paid, accepted audit with the same buyer, supplier mapping, referral, and a recorded follow-up.");
      }
      if (findRepeat.get(previous)) throw new Error("The prior order already has a linked repeat offer.");
      if (read(previous).result?.fingerprint === result?.fingerprint) {
        throw new Error("A repeat comparison needs new approved inputs.");
      }
    }
    db.prepare("INSERT INTO pilot_orders VALUES (?, ?, ?, ?)").run(order.id, previous ?? null, terms, suppliedResult);
    if (replacementFor) db.prepare("INSERT INTO pilot_replacements VALUES (?, ?)").run(replacementFor, order.id);
    db.prepare("DELETE FROM pilot_drafts WHERE id = ?").run(order.id);
    return show(order.id);
  });

  const prepare = db.transaction((id: string, makeResult?: () => SupplierResult) => {
    const state = read(id);
    fulfillment(state);
    if (state.order.kind === "audit" && makeResult) throw new Error("Audit inputs were pinned at quote time; omit the files.");
    const candidate = makeResult?.();
    if (state.result) {
      if (candidate && !sameResult(state.result, candidate)) {
        throw new Error("The implementation already has different approved inputs.");
      }
      if (!state.result.sources && candidate?.sources && !state.revision) {
        db.prepare("UPDATE pilot_orders SET result=? WHERE id=?").run(JSON.stringify(candidate), id);
        return releaseComparison(candidate);
      }
      return releaseComparison(state.result);
    }
    if (!candidate) throw new Error("Provide the two approved CSV exports for the implementation.");
    db.prepare("UPDATE pilot_orders SET result = ? WHERE id = ?").run(JSON.stringify(candidate), id);
    return releaseComparison(candidate);
  });

  const revise = db.transaction((id: string, approvalRef: string, makeResult: () => SupplierResult) => {
    const state = read(id);
    fulfillment(state);
    if (state.revision) {
      const result = makeResult();
      if (!state.result || state.revision.approval_ref !== approvalRef || !sameResult(state.result, result)) {
        throw new Error("The order already has different correction terms.");
      }
      if (!state.result.sources && result.sources) {
        db.prepare("UPDATE pilot_revisions SET result=? WHERE order_id=?").run(JSON.stringify(result), id);
        return releaseComparison(result);
      }
      return releaseComparison(state.result);
    }
    if (!state.entries.some(entry => entry.kind === "delivery") || state.entries.some(entry => entry.kind === "acceptance")) {
      throw new Error("Record the original delivery and revise before recording final buyer acceptance.");
    }
    const result = makeResult();
    if (result.fingerprint === state.result?.fingerprint) throw new Error("Corrected inputs must differ from the original inputs.");
    db.prepare("INSERT INTO pilot_revisions VALUES (?, ?, ?)").run(id, approvalRef, JSON.stringify(result));
    return releaseComparison(result);
  });

  const record = db.transaction((id: string, entry: PilotEvent) => {
    const state = read(id);
    const payload = JSON.stringify(entry);
    const prior = state.entries.find(old => old.kind === entry.kind && old.ref === entry.ref);
    if (prior) {
      if (JSON.stringify(prior) !== payload) throw new Error("Entry reference already exists with different details.");
      if (entry.kind === "hold" && state.entries.some(old => old.kind === "resolve-hold" && old.ref === entry.ref)) {
        throw new Error("This issue is already resolved. Use the new payment issue reference.");
      }
      return show(id);
    }
    if (state.entries.some(old => old.kind === "quote-void")) throw new Error("This quote was voided.");
    const repeatable = ["cost", "refund", "reversal", "hold", "resolve-hold"];
    if (!repeatable.includes(entry.kind) && state.entries.some(old => old.kind === entry.kind)) {
      throw new Error(`The order already has a ${entry.kind} entry.`);
    }
    const funding = state.entries.find(old => old.kind === "funding");
    const delivered = state.entries.some(old => old.kind === "delivery");
    const currentDelivered = state.revision ? state.entries.some(old => old.kind === "correction-delivery") : delivered;
    switch (entry.kind) {
      case "payment":
        if (entry.cents !== state.order.priceCents) throw new Error("Payment must match the quoted price in USD cents.");
        if (state.order.requireReceipt && !entry.receipt) throw new Error("Record the confirmed live USD receipt details.");
        if (entry.receipt && entry.receipt.rail !== state.order.rail) throw new Error("The payment method must match the quote.");
        if (entry.receipt) {
          if (entry.receipt.receivedOn > new Date().toISOString().slice(0, 10) ||
              (entry.receipt.receivedAt && Date.parse(entry.receipt.receivedAt) > Date.now())) {
            throw new Error("The receipt date cannot be in the future.");
          }
          const expectedRef = state.order.kind === "audit"
            ? state.entries.find(old => old.kind === "invoice")?.ref : funding?.ref;
          if (entry.receipt.invoiceRef !== expectedRef) throw new Error("Payment must match the recorded invoice or funded milestone.");
        }
        if (state.order.kind === "implementation") {
          fulfillment(state);
          if (!currentDelivered) throw new Error("Record the documented submission before recording escrow release.");
          if (entry.milestoneRef !== funding?.ref) throw new Error("Release must match the funded milestone.");
        } else if (entry.milestoneRef !== undefined) throw new Error("An audit payment cannot claim an escrow milestone.");
        break;
      case "funding":
        if (state.order.kind !== "implementation" || entry.cents !== state.order.priceCents) {
          throw new Error("Only implementation milestones can be funded, for the exact quoted amount.");
        }
        break;
      case "invoice":
        if (state.order.kind !== "audit" || state.money.collectedCents > 0) {
          throw new Error("Record the invoice for an unpaid audit.");
        }
        break;
      case "quote-void":
        if (state.order.kind !== "audit" || state.money.collectedCents > 0 || paymentHeld(state.entries)) {
          throw new Error("Only an unpaid audit quote with no open payment issue can be voided.");
        }
        db.prepare("UPDATE pilot_orders SET previous_order_id = NULL WHERE id = ?").run(id);
        break;
      case "funding-cancelled":
        if (!funding || state.money.collectedCents > 0) throw new Error("Only unreleased funded milestones can be cancelled.");
        break;
      case "refund":
      case "reversal":
        if (entry.cents > state.money.netCashCents) {
          throw new Error(entry.kind === "refund" ? "Refunds exceed collected cash." : "Reversals exceed collected cash.");
        }
        if (state.entries.some(old => (old.kind === "refund" || old.kind === "reversal") && old.ref === entry.ref)) {
          throw new Error("This payment adjustment is already recorded.");
        }
        break;
      case "resolve-hold":
        if (!state.entries.some(old => old.kind === "hold" && old.ref === entry.ref)) {
          throw new Error("Record the matching payment issue before resolving it.");
        }
        break;
      case "correction-request":
        if (!delivered || state.entries.some(old => old.kind === "acceptance")) {
          throw new Error("Record a correction request after delivery and before the final buyer response.");
        }
        break;
      case "delivery":
      case "correction-delivery":
        fulfillment(state);
        if (entry.kind === "correction-delivery" && !state.revision) throw new Error("Prepare an approved correction first.");
        if (entry.fingerprint !== state.result?.fingerprint) {
          throw new Error("Delivery must match the exact prepared comparison.");
        }
        releaseComparison(state.result);
        break;
      case "acceptance":
        if (state.entries.some(old => old.kind === "correction-request") && !state.revision) {
          throw new Error("Prepare and deliver the requested correction before recording the final buyer response.");
        }
        if (!currentDelivered) throw new Error("Record delivery before acceptance.");
        break;
      case "follow-up":
        if (!currentDelivered || (entry.kind === "follow-up" && state.order.kind !== "audit")) {
          throw new Error("Record audit delivery before follow-up or delivery before acceptance.");
        }
        break;
    }
    if (entry.kind === "funding" || entry.kind === "payment" || entry.kind === "refund" || entry.kind === "reversal") {
      const adjustment = entry.kind === "refund" || entry.kind === "reversal";
      if (db.prepare(`SELECT 1 FROM pilot_entries WHERE ref = ? AND ${adjustment ? "kind IN ('refund', 'reversal')" : "kind = ?"}`)
        .get(...(adjustment ? [entry.ref] : [entry.ref, entry.kind]))) {
        throw new Error("The financial evidence already belongs to another order.");
      }
    }
    db.prepare("INSERT INTO pilot_entries VALUES (?, ?, ?, ?, ?)").run(id, entry.kind, entry.ref, payload, new Date().toISOString());
    return show(id);
  });

  const readOrder = db.transaction(show);
  const listOrders = db.transaction(() => db.prepare<[], { id: string }>("SELECT id FROM pilot_orders ORDER BY rowid")
    .all().map(({ id }) => show(id)));
  return {
    open: open.immediate, prepare: prepare.immediate, revise: revise.immediate, record: record.immediate,
    show: (id: string) => readOrder(id), list: () => listOrders(),
  };
}
