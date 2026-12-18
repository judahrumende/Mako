const byId = id => document.getElementById(id);
const notice = message => { byId("notice").textContent = message; };
let token = location.hash.slice(1);
if (token) history.replaceState(null, "", location.pathname);
let quoteDigest;
const pending = new Map();
async function api(path, data) {
  const response = await fetch("/api/customer-intake" + path, data === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
  });
  if (!response.ok) throw new Error(response.status === 404 ? "This access is unavailable or expired." : (await response.json()).error || "Request failed.");
  return response.json();
}
function requestId(key) {
  if (!pending.has(key)) pending.set(key, crypto.randomUUID());
  return pending.get(key);
}
async function refresh() {
  const view = await api("");
  quoteDigest = view.quoteDigest;
  byId("scope").textContent = view.scope;
  byId("terms").textContent = view.agreement || "Original terms unavailable. Contact support.";
  byId("status").textContent = "Invoice " + view.invoiceId + " · AUD " + (view.amountCents / 100).toFixed(2) + " · " + view.state.replaceAll("_", " ");
  byId("downloads").hidden = !view.canDownload;
  byId("report-list").replaceChildren(...view.reports.map((report, index) => {
    const item = document.createElement("article");
    const heading = document.createElement("h3");
    heading.textContent = report.kind === "original" ? "Original report" : "Correction " + index;
    item.append(heading);
    for (const [format, label] of [["csv", "CSV"], ["printable", "Text"], ["json", "JSON"]]) {
      const link = document.createElement("a");
      link.href = "/api/customer-intake/download?" + new URLSearchParams({ format, revision: report.revision });
      link.download = "supplier-audit." + (format === "printable" ? "txt" : format);
      link.textContent = "Download " + label;
      item.append(link);
    }
    const status = document.createElement("p");
    status.textContent = report.accepted ? "Acceptance recorded." : report.current ? "Awaiting your acceptance." : "Earlier version.";
    item.append(status);
    if (!report.accepted && report.current) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Accept this report";
      button.addEventListener("click", async () => {
        if (!window.confirm("Confirm that this version meets the agreed scope?")) return;
        const key = "accept:" + report.revision;
        button.disabled = true;
        try {
          await api("/acceptance", { requestId: requestId(key), revision: report.revision });
          pending.delete(key);
          await refresh(); notice("Acceptance recorded.");
        } catch (error) { notice(error.message); button.disabled = false; }
      });
      item.append(button);
    }
    return item;
  }));
  byId("history").replaceChildren(...view.requests.map(item => {
    const li = document.createElement("li");
    li.textContent = item.kind.replaceAll("_", " ") + " · " + new Date(item.created).toLocaleString();
    return li;
  }));
  const validation = await api("/validation");
  const labels = { waiting_for_files: "Waiting for both exports.", matches_approved: "Files match the approved comparison.", review_required: "Files need review against the approved comparison.", invalid_comparison: "The two exports cannot be compared. Contact support." };
  byId("validation").textContent = labels[validation.state];
  byId("login").hidden = true;
  byId("intake").hidden = false;
}
function handle(form, fn) {
  byId(form).addEventListener("submit", async event => {
    event.preventDefault();
    try { await fn(); } catch (error) { notice(error.message || "Request failed. Retry the same submission."); }
  });
}
handle("login", async () => {
  await api("/session", { token, code: byId("code").value });
  token = ""; byId("code").value = "";
  await refresh(); notice("Intake opened.");
});
handle("upload", async () => {
  const file = byId("file").files[0], side = byId("side").value;
  if (!file || file.size > 256 * 1024) throw new Error("Choose a CSV up to 256 KB.");
  const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  const key = JSON.stringify([side, file.name, content]);
  await api("/upload", { requestId: requestId(key), side, name: file.name, content });
  pending.delete(key); byId("file").value = "";
  await refresh(); notice("File saved.");
});
handle("request", async () => {
  const kind = byId("kind").value, body = byId("body").value;
  const key = JSON.stringify([kind, body, quoteDigest]);
  await api("/request", { requestId: requestId(key), kind, body, quoteDigest });
  pending.delete(key); byId("body").value = "";
  await refresh(); notice("Request recorded for review.");
});
byId("invoice").addEventListener("click", async () => {
  try {
    const data = await api("/invoice");
    byId("invoice-details").textContent = JSON.stringify(data, null, 2);
    byId("invoice-details").hidden = false;
  } catch (error) { notice(error.message); }
});
if (token) byId("login").hidden = false;
else refresh().catch(() => { byId("login").hidden = false; notice("Open the original invitation link to continue."); });
