import { aud, el, get, link, localTime, primary } from "./workspace-ui.js";
import { action, card, disclosure, field as inputField, grow, meta, metric, row, status } from "./workspace-library.js";

const endpoint = "/api/onlinepay";
const labels = {
  creating: ["Link pending", "waiting"],
  awaiting: ["Unpaid", "neutral"],
  captured: ["Paid by card", "success"],
  review: ["Needs review", "attention"],
  held: ["On hold", "attention"],
  failed: ["Link unavailable", "failed"],
};

function field(label, name, properties = {}) {
  const wrapper = inputField(label, properties);
  const input = wrapper.querySelector("input");
  Object.assign(input, { name, required: true, autocomplete: "off", ...properties });
  return wrapper;
}

function external(label, href, className = "ws-link") {
  const item = link(label, href, className);
  item.target = "_blank";
  item.rel = "noopener noreferrer";
  return item;
}

export async function loadOnlinePay(root) {
  let data = await get(endpoint);
  let mode = "test";
  let busy = false;
  let invoiceId = crypto.randomUUID();
  const notice = el("p", "ws-meta");
  notice.setAttribute("role", "status");
  notice.tabIndex = -1;
  const connectionStatus = el("span");
  const modeSelect = el("select", "", new Option("Test mode", "test"));
  if (data.liveEnabled || data.connections.some(connection => connection.mode === "live") || data.invoices.some(invoice => invoice.mode === "live")) {
    modeSelect.append(new Option("Live mode", "live"));
  }
  modeSelect.setAttribute("aria-label", "Payment environment");
  const idFields = { pattern: "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}", maxLength: 36 };
  const connect = el("form", "ws-form ws-stack-small",
    field("User ID", "userId", idFields),
    field("API key", "apiKey", { type: "password", maxLength: 4096, spellcheck: false }),
    field("Entity ID", "entityId", idFields),
    field("Payment provider contract ID", "contractId", idFields),
    field("3D Secure contract ID", "threeDsId", idFields),
    el("p", "ws-meta", "Use your Westpac merchant credentials."),
    el("button", primary, "Check and save connection"));
  const checks = el("div", "ws-stack-small");
  const upload = field("Signed trading evidence", "evidence", { type: "file", accept: ".json", required: false });
  const preview = el("div", "ws-stack-small");
  preview.setAttribute("aria-live", "polite");
  const evidencePanel = el("div", "ws-stack-small", el("h3", "", "Check trading details"),
    meta("Choose a signed register or adviser file from a trusted source. If you don’t have one, confirm your details manually below."),
    upload, preview);
  let formRevision = data.tradingIdentity.revision;
  const gst = el("select", "", new Option("Select GST treatment", ""), new Option("Not GST-registered", "not-registered"), new Option("GST-registered · taxable service", "registered-taxable"));
  gst.name = "gst";
  gst.required = true;
  gst.value = data.businessIdentity?.gst ?? "";
  const identityForm = el("form", "ws-form ws-stack-small",
    el("h3", "", "Invoice identity"), checks,
    field("Legal business name", "name", { value: data.businessIdentity?.name ?? "", maxLength: 120 }),
    field("Trading name (if different)", "tradingName", { value: data.businessIdentity?.tradingName ?? "", maxLength: 120, required: false }),
    field("ABN", "abn", { value: data.businessIdentity?.abn ?? "", maxLength: 15, required: false,
      hint: "If unsure whether an ABN applies, leave it blank. Invoices will stay on hold." }),
    field("Business contact details", "contact", { value: data.businessIdentity?.contact ?? "", maxLength: 240 }),
    el("label", "", "GST treatment", gst),
    el("label", "payment-check", Object.assign(el("input"), { type: "checkbox", name: "approved", required: true }),
      "I confirm the business identity and invoice tax treatment."),
    el("button", primary, "Save invoice identity"));
  const connectionDetails = disclosure("Payment settings",
    el("div", "ws-stack-small",
      el("div", "ws-section-head", el("h3", "", "Westpac OnlinePay"), connectionStatus),
      el("p", "ws-meta", "Card payments and bank deposits are tracked separately."),
      !data.liveEnabled ? el("p", "ws-meta", "Live invoicing is off.") : null,
      el("div", "ws-actions",
        external("Test dashboard", "https://test.verifone.cloud/"),
        external("Find API credentials", "https://merchants.westpac.com.au/onlinepay/docs/introduction-to-the-westpac-onlinepay-api")),
      connect), evidencePanel, identityForm);
  const invoices = el("div", "ws-stack-small");
  const approve = el("input");
  approve.type = "checkbox";
  approve.name = "approved";
  const approval = el("label", "payment-check", approve, "Customer approved the amount.");
  const issueForm = el("form", "ws-form ws-stack-small",
    field("Description", "description", { maxLength: 120, value: "Supplier price audit" }),
    field("Amount (AUD)", "amountAud", { inputMode: "decimal", pattern: "[0-9]{1,7}(\\.[0-9]{1,2})?", value: "1.00" }),
    el("p", "ws-meta", "Card · Apple Pay · Google Pay, where available."),
    approval, el("button", primary, "Create invoice"));
  const issuePanel = disclosure("New invoice", issueForm);
  const settlementCsv = el("textarea");
  settlementCsv.name = "csv";
  settlementCsv.required = true;
  settlementCsv.rows = 5;
  settlementCsv.placeholder = "reference,transactionId,grossAud,feeAud";
  const adjustmentCsv = el("textarea");
  adjustmentCsv.name = "adjustmentsCsv";
  adjustmentCsv.rows = 3;
  adjustmentCsv.placeholder = "reference,adjustmentId,refundAud,feeAud";
  const settleForm = el("form", "ws-form ws-stack-small",
    el("p", "ws-meta", "Match one net bank deposit to its captured order transactions."),
    field("Merchant batch identifier", "batchId", { maxLength: 128 }),
    field("Bank statement identifier", "statementId", { maxLength: 128 }),
    field("Actual bank deposit (AUD)", "amountAud", { inputMode: "decimal" }),
    field("Bank deposit date", "date", { type: "date" }),
    el("label", "", "Settlement rows (CSV)", settlementCsv),
    disclosure("Refunds netted into this deposit",
      el("label", "", "Previously settled order adjustments (CSV)", adjustmentCsv),
      field("Merchant statement evidence", "adjustmentEvidence", { required: false, maxLength: 500 })),
    el("label", "payment-check", Object.assign(el("input"), { type: "checkbox", name: "approved", required: true }),
      "I verified these transactions and the actual bank deposit."),
    el("button", primary, "Confirm settlement"));
  const settlement = disclosure("Confirm bank settlement", settleForm);
  const emptyAction = action("Connect Westpac", () => {
    connectionDetails.open = true;
    connectionDetails.querySelector("summary").focus();
  }, "primary");
  const modeNote = el("p", "ws-meta");
  const records = card(
    row(grow(el("h2", "", "Billing")), modeSelect),
    modeNote,
    meta("Card capture does not confirm a bank deposit."),
    invoices, emptyAction);
  records.classList.add("ws-billing-records");
  const scene = el("div", "ws-stack-small");
  scene.id = "onlinepay-walkthrough";
  const example = disclosure("Checkout preview",
    meta("Example only. No payment."),
    scene);
  for (const panel of [issuePanel, settlement, connectionDetails, example]) panel.classList.add("cloud-glass");
  example.id = "checkout-example";
  example.addEventListener("toggle", async () => {
    if (!example.open || scene.dataset.loaded) return;
    scene.dataset.loaded = "true";
    try {
      const stylesheet = el("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = "/onlinepay-walkthrough.css";
      await new Promise((resolve, reject) => {
        stylesheet.onload = resolve;
        stylesheet.onerror = reject;
        document.head.append(stylesheet);
      });
      await import("./onlinepay-walkthrough.js");
    } catch {
      scene.textContent = "The illustration could not load.";
      delete scene.dataset.loaded;
    }
  });
  root.replaceChildren(records, notice, issuePanel, settlement, connectionDetails, example);
  if (location.hash === "#checkout-example") example.open = true;

  function renderRecords() {
    const rows = data.invoices.filter(invoice => invoice.mode === mode);
    const open = new Set([...invoices.querySelectorAll("details[open]")].map(item => item.dataset.reference));
    invoices.replaceChildren(...(rows.length ? rows.map(invoice => {
      const [label, tone] = invoice.orderReference && invoice.state === "captured"
        ? invoice.settled ? ["Bank settled", "success"] : ["Card paid · awaiting settlement", "waiting"]
        : labels[invoice.state] ?? labels.review;
      const payable = invoice.state === "awaiting" && invoice.url;
      const actions = row(
        payable ? action("Copy link", async () => {
          try {
            await navigator.clipboard.writeText(invoice.url);
            notice.textContent = "Payment link copied.";
          } catch {
            notice.textContent = "Open the payment link to copy its address.";
          }
        }) : null,
        !["held", "failed"].includes(invoice.state) ? action("Check payment", () => void act({ action: "check", reference: invoice.reference }, "Payment updated.")) : null);
      const details = disclosure("Details",
        meta(invoice.message),
        meta(`${invoice.reference} · Checked ${localTime(invoice.checkedAt)}`),
        invoice.orderReference ? meta(`Order ${invoice.orderReference} · Transaction ${invoice.transactionId ?? "Pending"}`) : null,
        actions);
      if (invoice.mode === "live" && invoice.orderReference && ["held", "review", "captured"].includes(invoice.state) && data.liveEnabled) {
        const adjust = el("form", "ws-form ws-stack-small",
          field("Actual bank debit identifier", "statementId", { maxLength: 128 }),
          field("Refund or chargeback (AUD)", "refundAud", { value: "0.00", inputMode: "decimal" }),
          field("Additional merchant fee (AUD)", "feeAud", { value: "0.00", inputMode: "decimal" }),
          field("Debit date", "date", { type: "date" }),
          field("Bank and merchant evidence", "evidence", { maxLength: 500 }),
          el("label", "payment-check", Object.assign(el("input"), { type: "checkbox", name: "approved", required: true }),
            "I verified the actual bank debit."),
          el("button", primary, "Record merchant adjustment"));
        adjust.addEventListener("submit", async event => {
          event.preventDefault();
          const fields = new FormData(adjust);
          await act({ action: "record-adjustment", reference: invoice.reference, ...Object.fromEntries(fields), approved: fields.has("approved") }, "Merchant adjustment saved.");
        });
        details.append(adjust);
      }
      const allocation = data.allocations.find(item => item.merchantReference === invoice.reference);
      if (allocation) {
        details.append(meta(`Merchant batch ${allocation.batchId ?? allocation.batchReference} · Bank statement ${allocation.statementId}`),
          meta(`Gross ${aud(allocation.grossCents)} · Fee ${aud(allocation.feeCents)} · Net ${aud(allocation.netCents)}${allocation.reversed ? " · Bank credit reversed" : ""}`));
      }
      for (const adjustment of data.adjustments.filter(item => item.reference === invoice.orderReference)) {
        details.append(el("p", "ws-meta", `${adjustment.batchReference ? "Settlement adjustment" : "Bank debit"} ${adjustment.statementId} · ${aud(adjustment.refundCents + adjustment.feeCents)}`));
      }
      details.dataset.reference = invoice.reference;
      details.open = open.has(invoice.reference);
      const pay = payable ? external("Pay", invoice.url, primary) : null;
      pay?.setAttribute("aria-label", `Pay ${invoice.description}, ${aud(invoice.amountCents)}`);
      return el("article", "ws-billing-row ws-stack-small",
        row(grow(el("h3", "", invoice.description)), status(label, tone)),
        row(grow(metric(aud(invoice.amountCents), mode === "test" ? "Test invoice" : "Live invoice")), pay),
        details);
    }) : [el("p", "ws-empty", "No invoices yet.")]));
  }

  function renderIdentityChecks() {
    const { owner, confirmedAt, external, professional, unresolved, invoiceBlocked, revision } = data.tradingIdentity;
    if (formRevision !== revision) {
      checks.replaceChildren(meta("The saved trading identity changed. Reload Billing to see the latest details and checks."));
      return;
    }
    const confirmation = {
      missing: "Owner confirmation pending",
      undated: "Owner confirmation undated",
      confirmed: "Owner confirmed",
      stale: "Owner confirmation expired",
    };
    const evidence = (label, record) => meta(record
      ? `${label} · ${record.expired ? `expired (${record.status})` : record.status} · ${localTime(record.checkedAt)} · ${record.reference} · ${record.expired ? "Expired" : "Expires"} ${localTime(record.expiresAt)}`
      : `${label} pending`);
    checks.replaceChildren(
      meta(confirmation[owner] + (confirmedAt ? ` · ${localTime(confirmedAt)}` : "")),
      evidence("External verification", external),
      evidence("Professional review", professional),
      ...(invoiceBlocked ? [meta("Supplier invoices are on hold.")] : []),
      ...unresolved.map(reason => meta(reason)),
      meta("Recheck after 180 days or when details change. These records do not grant legal approval."));
  }

  function renderConnection() {
    renderIdentityChecks();
    const connected = data.connections.some(item => item.mode === mode);
    connectionStatus.replaceChildren(status(connected ? "API access checked" : "Not connected", connected ? "success" : "neutral"));
    emptyAction.hidden = connected || (mode === "live" && !data.liveEnabled);
    modeNote.textContent = mode === "test" ? "Test mode · No real charges." : !data.liveEnabled ? "Live mode · Invoicing is off." : "Live mode · Real card charges.";
    modeNote.dataset.mode = mode;
    const resolvedDraft = data.invoices.find(invoice => invoice.reference === `AP-${invoiceId}`);
    if (resolvedDraft?.checkoutId || resolvedDraft?.state === "failed") invoiceId = crypto.randomUUID();
    const unresolved = data.invoices.some(invoice => invoice.mode === mode && !invoice.checkoutId && invoice.state !== "failed");
    issuePanel.hidden = !connected || unresolved || (mode === "live" && !data.liveEnabled);
    settlement.hidden = mode !== "live" || !data.liveEnabled ||
      !data.invoices.some(invoice => invoice.mode === "live" && invoice.orderReference && invoice.state === "captured");
    connect.hidden = mode === "live" && !data.liveEnabled;
    approval.hidden = mode !== "live";
    approve.required = mode === "live";
    issueForm.querySelector("button").textContent = mode === "live" ? "Create invoice" : "Create test invoice";
    renderRecords();
  }

  async function act(payload, success) {
    if (busy) return false;
    busy = true;
    notice.textContent = "Working…";
    const controls = [...root.querySelectorAll("button, input, select")];
    controls.forEach(control => { control.disabled = true; });
    try {
      data = await get(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(payload.action === "settle-batch" ? 120_000 : 25_000),
      });
      renderConnection();
      notice.textContent = success;
      notice.focus({ preventScroll: true });
      return true;
    } catch (error) {
      notice.textContent = error.message || "Could not check OnlinePay. Try again.";
      notice.focus({ preventScroll: true });
      return false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
    }
  }

  connect.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(connect));
    if (await act({ action: "connect", mode, ...fields }, "Connected.")) {
      connect.reset();
      connectionDetails.open = false;
    }
    connect.elements.apiKey.value = "";
  });
  upload.addEventListener("change", async event => {
    preview.replaceChildren();
    const input = event.target;
    const [file] = input.files;
    if (!file) return;
    try {
      if (file.size > 16384) throw new Error("Choose a signed JSON file up to 16 KB.");
      const evidence = JSON.parse(await file.text());
      const expectedRevision = formRevision;
      const result = await get(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview-trading-evidence", evidence, expectedRevision }),
      });
      if (file !== input.files[0]) return;
      if (!result.preview) {
        preview.replaceChildren(meta("This evidence is already recorded."));
        return;
      }
      const { identity, kind, reference, checkedAt, status, active, gstRegistered } = result.preview;
      const label = kind === "adviser" ? "Record professional review" :
        expectedRevision === null ? "Confirm identity and register check" : "Record register check";
      preview.replaceChildren(
        meta([identity.name, identity.tradingName, `ABN ${identity.abn}`, identity.contact,
          identity.gst === "registered-taxable" ? "GST-registered · taxable service" : "Not GST-registered"].filter(Boolean).join(" · ")),
        meta(`${kind === "register" ? "Register" : "Adviser"} · ${reference} · ${localTime(checkedAt)} · ${status}`),
        ...(kind === "register" ? [meta(`${active ? "Active" : "Inactive"} ABN · ${gstRegistered ? "Registered for GST" : "Not registered for GST"}`)] : []),
        action(label, async () => {
          if (!await act({ action: "import-trading-evidence", evidence, expectedRevision, approved: true }, "Trading evidence recorded.")) return;
          if (expectedRevision === null) {
            for (const [name, value] of Object.entries(identity)) identityForm.elements.namedItem(name).value = value ?? "";
            identityForm.elements.approved.checked = false;
            formRevision = data.tradingIdentity.revision;
            renderIdentityChecks();
          }
          input.value = "";
          preview.replaceChildren();
        }));
    } catch (error) {
      if (file === input.files[0]) preview.replaceChildren(meta(error instanceof SyntaxError ? "Choose a signed JSON file." : error.message));
    }
  });
  identityForm.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = new FormData(identityForm);
    if (await act({ action: "save-business-identity", ...Object.fromEntries(fields), expectedRevision: formRevision,
      abnUnresolved: !fields.get("abn").trim(), approved: fields.has("approved") }, "Invoice identity saved.")) {
      formRevision = data.tradingIdentity.revision;
      renderIdentityChecks();
      identityForm.elements.approved.checked = false;
    }
  });
  issueForm.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(issueForm));
    if (await act({ action: "create", mode, id: invoiceId, ...fields, approved: approve.checked }, "Invoice saved.")) {
      approve.checked = false;
      issuePanel.open = false;
    }
  });
  settleForm.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = new FormData(settleForm);
    if (await act({ action: "settle-batch", ...Object.fromEntries(fields), approved: fields.has("approved") }, "Bank settlement saved.")) {
      settleForm.reset();
      settlement.open = false;
    }
  });
  modeSelect.addEventListener("change", () => {
    mode = modeSelect.value;
    connect.reset();
    connectionDetails.open = false;
    issueForm.reset();
    if (mode === "live") {
      issueForm.elements.description.value = "";
      issueForm.elements.amountAud.value = "";
    }
    invoiceId = crypto.randomUUID();
    renderConnection();
  });
  addEventListener("pagehide", () => { connect.elements.apiKey.value = ""; });
  renderConnection();
  const refresh = setInterval(async () => {
    if (document.hidden || busy) return;
    const previous = data;
    try {
      const latest = await get(endpoint);
      if (busy || previous !== data || document.hidden) return;
      if (JSON.stringify(latest.invoices) !== JSON.stringify(data.invoices) &&
          ![connect, issueForm, settleForm, invoices].some(item => item.contains(document.activeElement))) {
        data = latest;
        renderConnection();
      } else if (JSON.stringify(latest.tradingIdentity) !== JSON.stringify(data.tradingIdentity)) {
        data = { ...data, tradingIdentity: latest.tradingIdentity, businessIdentity: latest.businessIdentity };
        renderIdentityChecks();
      }
    } catch {
      notice.textContent = "Couldn’t refresh payment status. Check again when the dashboard is available.";
    }
  }, 5000);
  addEventListener("pagehide", () => clearInterval(refresh), { once: true });
}
