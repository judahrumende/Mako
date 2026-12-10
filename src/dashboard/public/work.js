import { agentSetupEmpty, supplierComparison } from "./workspace-ui.js";
const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", currencyDisplay: "code" });
const dollars = cents => cents === null ? "—" : money.format(cents / 100);

function reportCsv(changes) {
  const decimal = cents => cents === null ? "" : (cents / 100).toFixed(2);
  const lines = changes.map(({ sku, beforeCents, afterCents }) =>
    [sku, decimal(beforeCents), decimal(afterCents)].join(","));
  return ["sku,old_usd_unit_price,new_usd_unit_price", ...lines, ""].join("\r\n");
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function issue(error) {
  const notice = byId("work-error");
  notice.hidden = !error;
  notice.textContent = error?.message ?? "";
}

async function request(path, body) {
  const response = await fetch(path, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The request did not finish. Try again.");
  return data;
}

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = element("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const post = action => request("/api/work", action);
const live = byId("work-live");
const status = byId("work-status");
const workUrl = (key, value) => `/work?${new URLSearchParams({ [key]: value })}`;

function link(label, href, primary = false) {
  const node = element("a", label);
  node.className = `button ${primary ? "button-primary" : "button-quiet"}`;
  node.href = href;
  return node;
}

function button(label, handler) {
  const node = element("button", label);
  node.className = "button button-primary";
  node.type = "button";
  if (handler) node.addEventListener("click", () => run(node, handler));
  return node;
}

async function run(control, handler) {
  issue();
  status.textContent = "Working…";
  control.disabled = true;
  try {
    await handler();
    status.textContent = "";
  } catch (error) {
    status.textContent = "";
    issue(error);
  } finally {
    control.disabled = false;
  }
}

function field(name, label, { type = "text", value = "", optional = false, choices, locked = false } = {}) {
  const wrapper = element("label");
  const input = element(choices ? "select" : "input");
  if (choices) {
    for (const [key, text] of choices) {
      const option = element("option", text);
      option.value = key;
      input.append(option);
    }
  } else {
    input.type = type;
  }
  input.name = name;
  input.required = !optional;
  input.autocomplete = "off";
  if (type !== "checkbox") input.value = value;
  input.readOnly = locked;
  if (type === "file") input.accept = ".csv,text/csv";
  if (type === "number") { input.min = "0"; input.step = "0.01"; }
  if (type === "datetime-local") input.step = "1";
  wrapper.append(element("span", label), input);
  return wrapper;
}

function form(label, fields, submit) {
  const node = element("form");
  node.className = "work-form";
  const control = button(label);
  control.type = "submit";
  node.append(...fields, control);
  node.addEventListener("submit", event => {
    event.preventDefault();
    void run(control, () => submit(new FormData(node), node));
  });
  return node;
}

function fieldGroup(title, ...fields) {
  const group = element("fieldset");
  group.className = "work-field-group";
  group.append(element("legend", title), ...fields);
  return group;
}

function showLive(title, help) {
  byId("work-welcome").hidden = true;
  live.hidden = false;
  byId("work-help").closest("details").hidden = false;
  byId("work-help").textContent = help;
  live.replaceChildren(element("h1", title));
}

function cents(value) {
  if (typeof value !== "string" || !/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) {
    throw new Error("Enter a USD amount with up to two decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

async function csv(file) {
  if (!(file instanceof File) || !file.size || file.size > 256 * 1024) {
    throw new Error("Choose a CSV file no larger than 256 KB.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("Save the file as UTF-8 CSV, then choose it again.");
  }
}

function fileFields() {
  return [field("before", "Old price file", { type: "file" }), field("after", "New price file", { type: "file" })];
}

async function approvedPair(data) {
  const [before, after] = await Promise.all([csv(data.get("before")), csv(data.get("after"))]);
  return { before, after, approvedFiles: data.get("approvedFiles") === "on" };
}

function fileHelp() {
  const guide = element("details");
  guide.append(element("summary", "See how to fix a file"),
    element("p", "Keep only the headings sku and unit_price. Copy the supplier’s item code and USD price per agreed unit. Save as CSV. If units differ, ask the buyer for comparable exports."),
    element("p", "In NetSuite, run the approved saved search and choose Export - CSV. If you don’t see it, ask the buyer’s NetSuite administrator for the approved export."),
    button("Download CSV template", () => download("supplier-price-template.csv", "sku,unit_price\nABC-1,12.50\n", "text/csv")));
  return guide;
}

const repeatEligible = state => state.order.kind === "audit" && state.accepted === true &&
  state.followUp && state.money.netCashCents === state.order.priceCents && !state.paymentHeld && !state.repeatOrderId;

function orderLabel(state) {
  if (state.voided) return "Voided";
  if (state.paymentHeld || state.money.reversedCents || state.money.refundedCents) return "Review payment";
  if (state.accepted !== null) return state.accepted ? "Accepted" : "Declined";
  if (state.deliveryReceipt) return "Delivered";
  if (state.order.kind === "implementation") return state.funded ? "Funded" : "Waiting for funding";
  return state.money.collectedCents ? "Paid" : "Waiting for payment";
}

function orderNextAction(state) {
  if (state.voided) return null;
  if (state.paymentHeld || state.money.reversedCents || state.money.refundedCents) return "Review payment";
  if (state.accepted === false) return null;
  if (state.order.kind === "implementation") {
    if (!state.funded) return "Confirm funding";
    if (!state.deliveryReceipt) return "Prepare handoff";
    if (!state.money.collectedCents && (!state.correction || state.correction.deliveryReceipt)) return "Record released payment";
  } else if (!state.money.collectedCents) {
    return state.invoiceRef ? "Confirm received payment" : "Record invoice reference";
  } else if (!state.structuredPayment || state.money.netCashCents !== state.order.priceCents) {
    return null;
  }
  if (state.correctionRequested && !state.correction) return "Review correction request";
  const delivered = state.correction ? state.correction.deliveryReceipt : state.deliveryReceipt;
  if (!delivered && state.prepared) return "Open verified report";
  if (delivered && state.accepted === null) return "Record buyer response";
  if (repeatEligible(state)) return "Create repeat quote";
  return null;
}

async function newOrder(kind, prior, replacement, persisted) {
  const implementation = kind === "implementation";
  const title = implementation ? "New implementation" : replacement ? "Replace audit quote" : prior ? "New repeat audit" : "New price audit";
  showLive(title, `Fill in the details, then choose ${implementation ? "Save milestone" : "Review quote"}.`);
  if (prior && !repeatEligible(prior)) throw new Error("The earlier audit must be paid and accepted, with a recorded follow-up and no linked repeat.");
  let id = params.get("draft");
  if (!id || !/^work-[a-f0-9-]{36}$/.test(id)) {
    id = `work-${crypto.randomUUID()}`;
    params.set("draft", id);
    history.replaceState(null, "", `/work?${params}`);
  }
  const saved = persisted?.fields ?? {};
  let revision = persisted?.revision ?? 0;
  const context = replacement?.order ?? prior?.order;
  const options = (name, fallback, locked = false) => ({
    value: context && locked ? context[name] : saved[name] ?? context?.[name] ?? fallback, locked: !!context && locked,
  });
  const fields = [fieldGroup("Buyer and scope",
    field("buyer", "Buyer name or reference", options("buyer", "", true)),
    field("source", "Who introduced the buyer?", options("source", "direct", true)),
    field("mappingId", "Supplier or export mapping name", options("mappingId", "", true)),
    field("scope", "What will you deliver?", options("scope", implementation
      ? "One read-only NetSuite export mapping, two example files, and one correction." : "One supplier, two comparable exports and one review call. Target: two business days after payment and valid files."))),
    fieldGroup("Quote and costs",
    field("price", "Quote amount (USD)", { type: "number", value: saved.price ??
      (replacement ? (replacement.order.priceCents / 100).toFixed(2) : implementation ? "750.00" : prior ? "199.00" : "299.00") }),
    field("budget", "Maximum direct costs (USD)", { type: "number", value: saved.budget ??
      (replacement ? (replacement.order.maxCostCents / 100).toFixed(2) : implementation ? "262.50" : prior ? "69.65" : "104.65") })),
  ];
  if (!implementation) {
    fields.push(fieldGroup("Payment and follow-up",
      field("rail", "How will the buyer pay?", { choices: [["card", "Card invoice"], ["bank", "Bank transfer invoice"]], value: saved.rail ?? "card" }),
      field("nextUpdateOn", "Next price update (optional)", { type: "date", optional: true, value: saved.nextUpdateOn ?? "" })),
      fieldGroup("Comparable price lists", ...fileFields(),
      field("approvedFiles", "Both files are for the same supplier, in USD, and use the same price unit.", { type: "checkbox" }),
      fileHelp()));
  }
  const step = element("p", "Step 1 of 2 · Details");
  step.className = "work-note";
  const panel = element("section");
  panel.className = "work-review";
  panel.hidden = true;
  const draft = form(implementation ? "Review milestone" : "Review quote", fields, async data => {
    const quote = {
      id, kind, rail: implementation ? "escrow" : data.get("rail"), buyer: data.get("buyer"),
      source: data.get("source"), mappingId: data.get("mappingId"), scope: data.get("scope"),
      priceCents: cents(data.get("price")), maxCostCents: cents(data.get("budget")),
      previousOrderId: prior?.order.id ?? replacement?.order.previousOrderId,
      replacementFor: replacement?.order.id, nextUpdateOn: data.get("nextUpdateOn") || undefined,
    };
    const pair = implementation ? {} : await approvedPair(data);
    if (!implementation) await post({ kind: "check-files", ...pair });
    const heading = element("h2", implementation ? "Check your milestone" : "Check your quote");
    heading.tabIndex = -1;
    const save = button(implementation ? "Save milestone" : "Save quote", async () => {
      const order = await post({ kind: "open", quote, draftRevision: revision, ...pair });
      location.assign(workUrl("order", order.order.id));
    });
    const change = button("Change details", () => {
      panel.hidden = true;
      draft.hidden = false;
      layout.hidden = false;
      step.textContent = "Step 1 of 2 · Details";
      draft.querySelector("input").focus();
    });
    change.className = "button button-quiet";
    const actions = element("div");
    actions.className = "work-actions";
    actions.append(save, change);
    panel.replaceChildren(heading, element("p", `${quote.buyer} · ${dollars(quote.priceCents)} · up to ${dollars(quote.maxCostCents)} in costs`),
      element("p", quote.scope), element("p", "Saving records the quote only. No email or payment is sent."), actions);
    step.textContent = "Step 2 of 2 · Review";
    panel.hidden = false;
    draft.hidden = true;
    layout.hidden = true;
    heading.focus();
  });
  const saveDraft = button("Save and finish later", async () => {
    const fields = Object.fromEntries([...new FormData(draft)].filter(([name, value]) => typeof value === "string" && name !== "approvedFiles"));
    const result = await post({
      kind: "save-draft", id, fields, revision,
      destination: prior ? "repeat" : replacement ? "replace" : implementation ? "implementation" : "new",
      sourceOrder: prior?.order.id ?? replacement?.order.id,
    });
    revision = result.revision;
    location.assign("/work");
  });
  saveDraft.className = "button button-quiet";
  const actions = element("div");
  actions.className = "work-actions";
  actions.append(saveDraft, link("Back to work", "/work"));
  const summary = element("aside");
  summary.className = "work-draft-summary";
  summary.append(element("h2", implementation ? "Draft milestone" : "Draft quote"), element("p", ""), element("p", ""),
    element("p", "Confirm the details in the review step before saving the quote."));
  const summarize = () => {
    const data = new FormData(draft);
    const entered = name => data.get(name)?.trim();
    const formatAmount = name => {
      try { return dollars(cents(entered(name))); }
      catch { return "Not entered"; }
    };
    summary.children[1].textContent = entered("buyer") || "Buyer not entered";
    summary.children[2].textContent = `${formatAmount("price")} quote · ${formatAmount("budget")} maximum direct costs`;
  };
  draft.addEventListener("input", summarize);
  summarize();
  const layout = element("div");
  layout.className = "work-draft-layout";
  layout.append(draft, summary);
  live.append(step, element("p", "You can save your progress and return later. For privacy, choose both files again when you reopen a draft."),
    layout, panel, actions);
}

function referenceField(label = "Reference in your records") {
  return field("ref", label);
}

function eventForm(label, state, fields, build) {
  const review = field("confirmed", "I checked these details before recording them.", { type: "checkbox" });
  return form(label, [...fields, review], async data => {
    await post({ kind: "record", id: state.order.id, confirmed: data.get("confirmed") === "on", entry: build(data) });
    location.reload();
  });
}

function openReport(state, result, destination) {
  const freshResult = async () => {
    const latest = await post({ kind: "prepare", id: state.order.id });
    if (latest.fingerprint !== result.fingerprint) throw new Error("The report changed. Reload and review it before downloading.");
    return latest;
  };
  const heading = element("h2", "Verified supplier report");
  heading.tabIndex = -1;
  destination.replaceChildren(heading, supplierComparison(result.changes),
    button("Download verified report", async () => {
      const latest = await freshResult();
      download(`${state.order.id}-verified.json`, JSON.stringify(latest, null, 2), "application/json");
    }), button("Download CSV", async () => {
      const latest = await freshResult();
      download(`${state.order.id}-verified.csv`, reportCsv(latest.changes), "text/csv");
    }));
  heading.focus();
  if (state.correction ? !state.correction.deliveryReceipt : !state.deliveryReceipt) {
    destination.append(element("p", "Use your agreed customer channel to send the file. Then record the receipt here."),
      eventForm(state.correction ? "Record corrected delivery" : "Record delivery", state, [referenceField("Sent message or submission reference")],
        data => ({ kind: state.correction ? "correction-delivery" : "delivery", ref: data.get("ref"), fingerprint: result.fingerprint })));
  }
}

function showOrder(state) {
  const { order, money: totals } = state;
  const implementation = order.kind === "implementation";
  showLive(`Work for ${order.buyer}`, "Use the next action shown on this order. Open Payment issues to pause a report.");
  const invoice = implementation ? state.trail.find(row => row.entry.kind === "funding")?.entry.ref : state.invoiceRef;
  const report = element("section");
  report.className = "work-result";
  live.append(element("p", `${orderLabel(state)} · ${dollars(order.priceCents)} · ${order.id}`), element("p", order.scope),
    element("p", `Net cash ${dollars(totals.netCashCents)}. Recorded costs ${dollars(totals.directCostCents)}. Contribution to date ${dollars(totals.contributionCents)}.`));
  if (order.nextUpdateOn) live.append(element("p", `Next supplier update: ${order.nextUpdateOn}.`));
  if (state.overContributionBudget) live.append(element("p", "Recorded costs and adjustments exceed the quote allowance."));
  if (state.voided) {
    live.append(element("p", "This quote no longer accepts payment. If money arrives against the old reference, resolve it in your payment service."),
      state.replacementId ? link("Open replacement quote", workUrl("order", state.replacementId))
        : link("Review replacement", workUrl("replace", order.id), true),
      link("Back to work", "/work"));
    return;
  }
  if (!implementation && totals.collectedCents && !state.structuredPayment) {
    live.append(element("p", "This payment was already recorded through the commercial pilot CLI. Continue delivery there to preserve the original receipt."));
  }
  if (!invoice && !totals.collectedCents) {
    live.append(element("h2", implementation ? "Confirm the milestone is funded" : "Send an invoice"));
    if (order.rail === "card") live.append(link("Open Stripe Invoices", "https://dashboard.stripe.com/invoices"));
    live.append(element("p", implementation
      ? "Open the agreed workroom. Confirm the exact milestone and amount show as funded."
      : "Send the invoice in your chosen payment service, then record its invoice number here."),
    eventForm(implementation ? "Record funded milestone" : "Record invoice reference", state,
      [referenceField(implementation ? "Workroom and milestone reference" : "Invoice number or reference")],
      data => implementation ? { kind: "funding", ref: data.get("ref"), cents: order.priceCents }
        : { kind: "invoice", ref: data.get("ref") }));
  }
  if (invoice && !totals.collectedCents && !state.paymentHeld && (!implementation || state.funded && state.deliveryReceipt &&
      (!state.correction || state.correction.deliveryReceipt))) {
    live.append(element("h2", implementation ? "Record released payment" : "Record received payment"),
      element("p", `Match ${invoice} to the actual USD receipt. Use an account and transaction reference such as account:transaction.`),
      eventForm(implementation ? "Confirm released payment" : "Confirm received payment", state, [
        referenceField("Account and transaction reference"),
        field("amount", "Service amount received (USD)", { type: "number" }),
        field("receivedAt", "Date and time received (local time)", { type: "datetime-local" }),
      ], data => {
        const receivedAt = new Date(data.get("receivedAt")).toISOString();
        return { kind: "payment", ref: data.get("ref"), cents: cents(data.get("amount")),
          milestoneRef: implementation ? invoice : undefined,
          receipt: { rail: order.rail, invoiceRef: invoice, receivedOn: receivedAt.slice(0, 10), receivedAt, currency: "USD", mode: "live" },
        };
      }));
  }
  const mayOpen = !state.paymentHeld && !totals.reversedCents &&
    (implementation ? state.funded : state.structuredPayment && totals.netCashCents === order.priceCents);
  if (mayOpen) {
    const prepare = async pair => openReport(state, await post({ kind: "prepare", id: order.id, ...pair }), report);
    if (state.prepared) live.append(button("Open verified report", () => prepare({})));
    else if (implementation) live.append(fileHelp(),
      form("Prepare handoff", [...fileFields(), field("approvedFiles", "Both files use the agreed supplier, currency, and unit.", { type: "checkbox" })],
        async data => { await prepare(await approvedPair(data)); location.reload(); }));
  }
  live.append(report);
  const currentDelivered = state.correction ? state.correction.deliveryReceipt : state.deliveryReceipt;
  if (currentDelivered && state.accepted === null) {
    if (!state.correctionRequested && !state.correction && mayOpen) live.append(eventForm("Record correction request", state,
      [referenceField("Buyer’s correction request reference")], data => ({ kind: "correction-request", ref: data.get("ref") })));
    if (!state.correctionRequested || state.correction?.deliveryReceipt) live.append(eventForm("Record final buyer response", state,
      [referenceField("Buyer response reference"), field("accepted", "Final decision", { choices: [["yes", "Accepted"], ["no", "Declined"]], value: "yes" })],
      data => ({ kind: "acceptance", ref: data.get("ref"), accepted: data.get("accepted") === "yes" })));
  }
  if (currentDelivered && state.correctionRequested && !state.correction && mayOpen) {
    live.append(form("Prepare correction", [referenceField("Buyer approval reference"), ...fileFields(),
      field("approvedFiles", "Both corrected files use the agreed supplier, currency, and unit.", { type: "checkbox" })],
    async data => {
      await post({ kind: "revise", id: order.id, approvalRef: data.get("ref"), ...await approvedPair(data) });
      location.reload();
    }));
  }
  if (currentDelivered && !state.followUp && !implementation) {
    live.append(eventForm("Record follow-up", state, [referenceField("Follow-up reference"), field("note", "What did the buyer do or ask for?")],
      data => ({ kind: "follow-up", ref: data.get("ref"), note: data.get("note") })));
  }
  if (repeatEligible(state)) live.append(link("Create repeat quote", workUrl("repeat", order.id), true));
  if (state.repeatOrderId) live.append(link("Open linked repeat", workUrl("order", state.repeatOrderId)));
  if (!implementation && !totals.collectedCents && !state.paymentHeld) {
    const replace = element("details");
    replace.append(element("summary", "Void and replace quote"),
      element("p", "If you sent an external invoice, void it in the invoice service before recording this change."),
      eventForm("Void unpaid quote", state, [referenceField("Voided invoice or quote reference")],
        data => ({ kind: "quote-void", ref: data.get("ref") })));
    live.append(replace);
  }
  const costs = element("details");
  costs.append(element("summary", "Add a cost"),
    eventForm("Save review cost", state, [referenceField("Cost reference"), field("amount", "Review cost (USD)", { type: "number" }),
      field("minutes", "Review minutes", { type: "number" })],
    data => ({ kind: "cost", category: "review", ref: data.get("ref"), cents: cents(data.get("amount")), minutes: Number(data.get("minutes")) })),
    eventForm("Save other cost", state, [referenceField("Cost reference"), field("amount", "Cost (USD)", { type: "number" }),
      field("category", "Category", { choices: [["fees", "Fees"], ["data", "Data"], ["delivery", "Delivery"], ["labor", "Other labor"], ["other", "Other"]], value: "fees" })],
    data => ({ kind: "cost", category: data.get("category"), ref: data.get("ref"), cents: cents(data.get("amount")) })));
  costs.querySelector('[name="minutes"]').step = "1";
  live.append(costs, paymentIssues(state), link("Back to work", "/work"));
}

function paymentIssues(state) {
  const panel = element("details");
  panel.append(element("summary", "Payment issues"), element("p", "Record what happened in your payment service. These buttons do not move money."));
  const unresolved = state.trail.find(({ entry }) => entry.kind === "hold" &&
    !state.trail.some(row => row.entry.kind === "resolve-hold" && row.entry.ref === entry.ref));
  panel.append(unresolved
    ? eventForm("Record payment resolution", state, [], () => ({ kind: "resolve-hold", ref: unresolved.entry.ref }))
    : eventForm("Pause report release", state, [referenceField("Payment issue reference")], data => ({ kind: "hold", ref: data.get("ref") })));
  if (state.money.netCashCents > 0) {
    for (const [kind, label] of [["refund", "Record refund"], ["reversal", "Record reversal"]]) {
      panel.append(eventForm(label, state, [referenceField("Account and transaction reference"), field("amount", "Amount (USD)", { type: "number" })],
        data => ({ kind, ref: data.get("ref"), cents: cents(data.get("amount")) })));
    }
  }
  if (state.order.kind === "implementation" && state.funded && !state.money.collectedCents) {
    panel.append(eventForm("Record funding cancellation", state, [referenceField("Workroom cancellation reference")],
      data => ({ kind: "funding-cancelled", ref: data.get("ref") })));
  }
  return panel;
}

async function openWork() {
  if (!params.get("draft") && params.get("view") === "new") return newOrder("audit");
  if (!params.get("draft") && params.get("view") === "implementation") return newOrder("implementation");
  const { orders, drafts } = await request("/api/work");
  const draft = drafts.find(item => item.id === params.get("draft"));
  if (params.get("view") === "new") return newOrder("audit", undefined, undefined, draft);
  if (params.get("view") === "implementation") return newOrder("implementation", undefined, undefined, draft);
  const orderId = params.get("order") ?? params.get("repeat") ?? params.get("replace");
  if (orderId) {
    const order = orders.find(row => row.order.id === orderId);
    if (!order) throw new Error("This order was not found. Choose Work to return to your orders.");
    if (params.has("repeat")) return newOrder("audit", order, undefined, draft);
    if (params.has("replace")) {
      if (!order.voided || order.replacementId) throw new Error("Open the order to check whether it can be replaced.");
      return newOrder("audit", undefined, order, draft);
    }
    return showOrder(order);
  }
  if (!orders.length && !drafts.length) {
    const fleet = await request("/api/agents").catch(() => null);
    if (fleet?.agents.length === 0) {
      byId("work-orders").querySelector(".work-order-panel").replaceWith(agentSetupEmpty());
      return;
    }
  }
  const net = orders.reduce((sum, row) => sum + row.money.netCashCents, 0);
  const contribution = orders.reduce((sum, row) => sum + row.money.contributionCents, 0);
  byId("work-totals").textContent = orders.length
    ? `Net cash ${dollars(net)} · Contribution after recorded costs ${dollars(contribution)}. These USD orders are separate from AUD Revenue Goals.`
    : drafts.length ? "Continue a saved draft." : "No customer orders yet.";
  const next = orders.find(row => orderNextAction(row));
  if (next) {
    const item = element("li");
    item.className = "work-order-next";
    item.append(element("p", "Next action"), element("strong", `${next.order.buyer} · ${orderNextAction(next)}`),
      link("Open order", workUrl("order", next.order.id), true));
    byId("work-list").append(item);
  }
  for (const row of orders.filter(row => row !== next)) {
    const item = element("li");
    item.append(link(`${row.order.buyer} · ${orderLabel(row)}`, workUrl("order", row.order.id)));
    byId("work-list").append(item);
  }
  for (const { id, destination, sourceOrder, fields } of drafts) {
    const search = new URLSearchParams({ draft: id });
    if (destination === "replace" || destination === "repeat") search.set(destination, sourceOrder);
    else search.set("view", destination);
    const item = element("li");
    item.append(link(fields.buyer ? `Continue draft for ${fields.buyer}` : "Continue draft", `/work?${search}`));
    byId("work-list").append(item);
  }
  byId("work-list").hidden = !orders.length && !drafts.length;
  const today = new Date().toISOString().slice(0, 10);
  const due = orders.filter(row => row.order.kind === "audit" && row.order.nextUpdateOn &&
    row.order.nextUpdateOn <= today && row.deliveryReceipt && !row.followUp &&
    (!row.correction || row.correction.deliveryReceipt));
  if (due.length) {
    const list = element("ul");
    for (const row of due) {
      const item = element("li");
      item.append(link(`Follow up with ${row.order.buyer}`, workUrl("order", row.order.id)));
      list.append(item);
    }
    list.className = "work-followups";
    byId("work-orders").querySelector(".work-order-panel").append(element("h3", "Follow-ups due"), list);
  }
}

if (params.get("view") === "sample") {
  byId("work-welcome").hidden = true;
  byId("work-sample").hidden = false;
  byId("work-help").closest("details").hidden = true;
  const next = byId("sample-next");
  const back = byId("sample-back");
  const done = byId("sample-done");
  const title = byId("sample-title");
  const errorMessage = byId("sample-error");
  const job = params.get("job");
  const returnPath = params.get("from") === "proposal" && /^[a-zA-Z0-9-]{1,128}$/.test(job ?? "")
    ? `/inbox/worker-proposals/${job}`
    : { setup: "/agents/new", chief: "/agents/new/chief-of-staff" }[params.get("from")];
  if (typeof returnPath === "string") {
    byId("sample-exit").href = done.href = returnPath;
    done.textContent = "Back to setup";
  }
  let selected = false;
  function chooseFiles(value) {
    selected = value;
    title.textContent = value ? "Ready to compare" : "Compare two example files";
    byId("sample-caption").textContent = value ? "Step 2 of 3 · Compare prices" : "Step 1 of 3 · Choose files";
    byId("sample-progress").value = value ? 1 : 0;
    next.textContent = value ? "Compare prices" : "Use these files";
    back.hidden = !value;
    errorMessage.hidden = true;
    title.focus();
  }
  back.addEventListener("click", () => chooseFiles(false));
  next.addEventListener("click", async () => {
    if (!selected) return chooseFiles(true);
    next.disabled = back.disabled = true;
    errorMessage.hidden = true;
    byId("sample-status").textContent = "Comparing prices…";
    try {
      const report = await request("/api/work/sample");
      byId("sample-table").replaceChildren(supplierComparison(report.changes));
      byId("sample-input").hidden = next.hidden = back.hidden = true;
      byId("sample-result").hidden = done.hidden = false;
      byId("sample-progress").value = 3;
      byId("sample-caption").textContent = "Step 3 of 3 · Finished";
      title.textContent = "What changed";
      title.focus();
      byId("sample-download").onclick = () => download("sample-supplier-audit.json",
        JSON.stringify({ sample: true, ...report }, null, 2), "application/json");
    } catch (error) {
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
    } finally {
      next.disabled = back.disabled = false;
      byId("sample-status").textContent = "";
    }
  });
} else {
  void openWork().catch(error => {
    byId("work-totals").textContent = "Orders couldn’t be loaded.";
    issue(error);
  });
}
