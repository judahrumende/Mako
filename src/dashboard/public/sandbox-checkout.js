import { paymentReader, receiptPrinter } from "./workspace-library.js";
import { supplierComparison } from "./workspace-ui.js";

const byId = id => document.getElementById(id);
const form = byId("sandbox-form");
const id = crypto.randomUUID();
const accept = byId("sandbox-pay");
const ticket = { description: "Supplier audit", environment: "Practice only", amount: "" };

async function post(action) {
  const response = await fetch("/api/sandbox-checkout", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...action, id }), signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function display(sectionId, nextId) {
  byId(sectionId).hidden = true;
  const next = byId(nextId);
  next.hidden = false;
  next.querySelector("h2").focus();
}

async function click(button, work) {
  const buttons = [button, byId("sandbox-example"), form.querySelector("button")];
  buttons.forEach(control => { control.disabled = true; });
  const error = byId("sandbox-error");
  error.hidden = true;
  try {
    await work();
  } catch (failure) {
    error.textContent = failure.message || "That step could not finish. Try again.";
    error.hidden = false;
  } finally {
    buttons.forEach(control => { control.disabled = false; });
  }
}

async function upload(before, after) {
  const result = await post({ action: "open", before, after, approved: true });
  ticket.amount = "USD $" + (result.priceCents / 100).toFixed(2);
  accept.replaceWith(paymentReader({ ...ticket, accept }));
  display("sandbox-upload", "sandbox-payment");
}

async function readCsv(file) {
  if (!(file instanceof File) || !file.size || file.size > 256 * 1024) throw new Error("Choose a CSV file no larger than 256 KB.");
  return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
}

form.addEventListener("submit", event => {
  event.preventDefault();
  void click(event.submitter ?? form.querySelector("button"), async () => {
    const fields = new FormData(form);
    await upload(...await Promise.all([readCsv(fields.get("before")), readCsv(fields.get("after"))]));
  });
});

byId("sandbox-example").addEventListener("click", event => void click(event.currentTarget, () =>
  upload("sku,unit_price\nABC-1,10.00\nOLD,4.00", "sku,unit_price\nABC-1,12.50\nNEW,9.00")));

accept.addEventListener("click", event => void click(event.currentTarget, async () => {
  const back = accept.nextElementSibling;
  back.disabled = true;
  let report;
  try {
    ({ report } = await post({ action: "pay" }));
  } finally {
    back.disabled = false;
  }
  byId("sandbox-receipt").replaceChildren(receiptPrinter({
    ...ticket, reference: "Practice " + id.slice(0, 8), settlement: "No money was charged.",
  }));
  byId("sandbox-summary").replaceChildren(supplierComparison(report.changes));
  display("sandbox-payment", "sandbox-delivered");
}));

byId("sandbox-download").addEventListener("click", event => void click(event.currentTarget, async () => {
  const data = await post({ action: "report" });
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "practice-supplier-report.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));

byId("sandbox-print").addEventListener("click", () => window.print());
