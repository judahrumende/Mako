import { aud, el, localTime, supplierUploads } from "./workspace-ui.js";
import { disclosure } from "./workspace-library.js";
import { post, field, form, fieldGroup } from "./workspace-sales-controls.js";
import { offerFields, offerValues, currencyField } from "./workspace-sales-history.js";

export function appendAcceptance(body, lead, demand, versions) {
  const available = lead.available;
  const has = action => available.actions.includes(action);
  const history = lead.orderHistory;
  const previous = history.at(-1);
  const pending = previous && previous.issuedAt === null;
  const freshReplies = lead.replies.filter(reply => available.replyIds.includes(reply.id));
  const latest = lead.messages.at(-1);
  if (has("repeat")) {
    body.append(disclosure("Prepare a repeat offer",
      el("p", "ws-meta", "Use the original conversation only when the buyer requests another comparison. Monitoring covers one comparison in one prepaid UTC month. No automatic renewal."),
      form("Prepare repeat offer draft", [...offerFields(), currencyField(previous.scope.includes("AUD currency") ? "AUD" : "USD"),
        field("The buyer requested another offer.", "approved", { type: "checkbox" }),
      ], values => post({ action: "draft-repeat", id: lead.id, approved: values.has("approved"), currency: values.get("currency"), ...offerValues(values) }))));
  }
  if (has("invoice")) {
    const pending = previous && previous.issuedAt === null;
    const choices = el("select");
    choices.name = "replyId";
    for (const reply of freshReplies) choices.append(new Option(`${localTime(reply.receivedAt)} · ${reply.text.slice(0, 70)}`, reply.id));
    choices.value = freshReplies.at(-1).id;
    const repeat = lead.stage === "invoiced";
    const pinnedContract = previous?.contractJson ? JSON.parse(previous.contractJson) : null;
    const version = pending ? Object.keys(versions).find(key => versions[key].amountCents === previous.amountCents) ?? "standard"
      : repeat ? "standard" : demand?.offerVersion ?? "standard";
    const versionChoice = el("select");
    versionChoice.name = "offerVersion";
    for (const [key, terms] of Object.entries(versions)) versionChoice.append(new Option(`${aud(terms.amountCents)} · Up to ${terms.rowLimit} rows`, key));
    versionChoice.value = version;
    const create = disclosure(repeat ? pending ? "Finish pending repeat invoice" : "Customer accepted a repeat offer" : "Customer accepted the offer",
      el("p", "ws-meta", `${repeat ? "Verify the fresh reply explicitly accepts the chosen price, period and exact scope. Monitoring covers one comparison per prepaid UTC month only." : `Verify the reply explicitly accepts ${aud(versions[version].amountCents)} and the exact scope.`} Attach two approved price lists in the same currency. Work starts only after the matching bank receipt is confirmed.`),
      pending ? el("p", "", `Retry the original accepted ${previous.offer} offer${previous.period ? ` for ${previous.period}` : ""} using the same files.`) : null,
      form("Create invoice and payment email draft", [
        fieldGroup("Accepted offer", el("label", "ws-stack-small", "Acceptance reply", choices),
        ...(repeat && !pending ? offerFields() : []),
        ...(!repeat ? [el("label", "ws-stack-small", "Accepted audit scope", versionChoice)] : [])),
        fieldGroup("Comparable price lists",
        currencyField(previous?.scope.includes("AUD currency") || latest?.body.includes("AUD currency") ? "AUD" : "USD"),
        ...(pending && !pinnedContract ? [] : [
          field("Supplier", "supplier", { value: pinnedContract?.supplier ?? "", max: 120 }),
          field("Price unit", "unit", { value: pinnedContract?.unit ?? "each", max: 120 }),
          disclosure("Approved CSV columns",
            field("Old SKU column", "beforeSku", { value: pinnedContract?.before.sku ?? "sku", max: 120 }),
            field("Old price column", "beforePrice", { value: pinnedContract?.before.price ?? "unit_price", max: 120 }),
            field("New SKU column", "afterSku", { value: pinnedContract?.after.sku ?? "sku", max: 120 }),
            field("New price column", "afterPrice", { value: pinnedContract?.after.price ?? "unit_price", max: 120 })),
        ]),
        field("Old price list", "before", { type: "file" }),
        field("New price list", "after", { type: "file" })),
        fieldGroup("Confirm customer approval",
        field("The buyer explicitly accepted the quoted scope, price and terms.", "approved", { type: "checkbox" }),
        field("Both exports use identical supplier, selected currency, and unit sizes.", "approvedFiles", { type: "checkbox" })),
      ], async values => {
        const selectedVersion = values.get("offerVersion") ?? version;
        return post({ action: "invoice", id: lead.id, replyId: values.get("replyId"),
          ...(pending ? { offer: previous.offer, period: previous.period } : offerValues(values)),
           currency: values.get("currency"), offerVersion: selectedVersion, approved: values.has("approved"), approvedFiles: values.has("approvedFiles"), ...await supplierUploads(values),
           ...(values.has("supplier") ? { contract: { version: 2, supplier: values.get("supplier"), unit: values.get("unit"),
             currency: values.get("currency"), rowLimit: pending ? pinnedContract?.rowLimit ?? versions[selectedVersion].rowLimit : versions[selectedVersion].rowLimit,
             before: { sku: values.get("beforeSku"), price: values.get("beforePrice") },
             after: { sku: values.get("afterSku"), price: values.get("afterPrice") } } } : {}) });
      }));
    create.classList.add("sales-invoice");
    body.append(create);
  }
}
