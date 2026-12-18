import { createHash } from "node:crypto";
import type { Locator } from "playwright";
import type { BrowserAction, Session } from "./agent-browser.js";
import type { BrowserScope } from "./records.js";
import type { BrowserFiles } from "./browser-files.js";

import { requireMandate } from "../operating-mandate.js";
import { beginAgentRegistration, fillAgentCredential, useAgentConfirmation, useVerifiedAgentAccount } from "../agent/agent-credentials.js";
import { publicBrowserUrl } from "./network.js";
import { openBrowserRecords, requestBrowserRegistration, browserRegistrationRequests, type BrowserGrant } from "./records.js";

function requireFreeRegistration(task: string) {
  if (!/\b(?:register|registration|sign[ -]?up|create (?:an? )?account)\b/i.test(task) ||
    !/\b(?:free|no.cost)\b/i.test(task) || /\b(?:purchase|pay|payment|paid|invoice|sales|mail|order|subscription|credit card)\b/i.test(task)) {
    throw new Error("The task does not authorize a free registration.");
  }
}

export async function handleBrowserIdentity({ scope, task, active, raw, session, target, files }: {
  scope: BrowserScope; task: string; active: () => void; raw: BrowserAction;
  session: Session; target: () => Locator; files?: BrowserFiles;
}): Promise<string | undefined> {
  const page = session.page;
  const allowed = session.requestOrigins;
  if (raw.action === "sign-in") {
    if (!/\b(?:sign[ -]?in|log[ -]?in)\b/i.test(task) ||
      /\b(?:do not|don't|never|without|purchase|payment|pay|invoice|sales|mail|order|subscription|credit card)\b/i.test(task)) {
      throw new Error("The task does not authorize sign-in.");
    }
    requireMandate("agentMail");
    const origin = publicBrowserUrl(page.url()).origin;
    if (!origin.startsWith("https://") || !allowed.has(origin)) throw new Error("Sign-in requires the exact approved HTTPS service.");
    const form = await target().evaluate(element => {
      const button = element as HTMLButtonElement;
      const form = button.form;
      if (!form || button.type !== "submit" || button.name ||
        ["formaction","formmethod","formenctype","formtarget"].some(attribute => button.hasAttribute(attribute)) ||
        (form.target && form.target !== "_self") || form.method.toUpperCase() !== "POST" ||
        form.enctype !== "application/x-www-form-urlencoded") return null;
      const inputs = Array.from(form.querySelectorAll("input"));
      const passwords = inputs.filter(input => input.type === "password" && input.name && !input.disabled);
      const emails = inputs.filter(input => (input.type === "email" || input.autocomplete === "username") && input.name && !input.disabled);
      if (passwords.length !== 1 || emails.length !== 1 || passwords[0]!.name === emails[0]!.name ||
        inputs.some(input => input.name && !input.disabled && ![passwords[0], emails[0]].includes(input) &&
          !(input.type === "hidden" && /^(?:_?csrf(?:_token)?|authenticity_token|__RequestVerificationToken)$/i.test(input.name)))) return null;
      return { url: form.action, email: emails[0]!.name, password: passwords[0]!.name };
    });
    if (!form) throw new Error("The sign-in form is unsupported.");
    const endpoint = publicBrowserUrl(form.url);
    if (endpoint.origin !== origin || endpoint.search ||
      !/(?:^|\/)(?:login|log-in|signin|sign-in|session|sessions|authenticate)(?:\/|$)/i.test(endpoint.pathname)) {
      throw new Error("The sign-in endpoint is unsupported.");
    }
    session.protected = true; session.sensitive = true;
    await useVerifiedAgentAccount(scope.agentId, origin, scope.jobId, async (email, password) => {
      session.redactions = [email, password, encodeURIComponent(email), encodeURIComponent(password)];
      session.readableSignedInPage = false;
      const submit = target();
      const parent = submit.locator("xpath=ancestor::form[1]");
      const fields = await parent.locator("input").evaluateAll((elements, names) =>
        names.map(name => elements.findIndex(element => (element as HTMLInputElement).name === name)), [form.email, form.password]);
      if (fields.some(index => index < 0)) throw new Error("The sign-in form changed.");
      await parent.locator("input").nth(fields[0]!).fill(email);
      await parent.locator("input").nth(fields[1]!).fill(password);
      const body = await parent.evaluate(element => new URLSearchParams(new FormData(element as HTMLFormElement) as unknown as Record<string,string>).toString());
      session.loginGate = { url: endpoint.href, digest: createHash("sha256").update(body).digest("hex"), used: false };
      session.beforeEffect = files?.beforeEffect ?? active;
      try {
        await submit.click({ timeout: 5000 });
        // Wait for the service to render its signed-in state without resubmitting.
        await page.getByText(/^(?:sign[ -]?out|log[ -]?out)$/i).first().waitFor({ state: "visible", timeout: 5000 });
        if (!session.loginGate.used || new URL(page.url()).origin !== origin) {
          throw new Error("Sign-in needs review.");
        }
        session.signedInOrigin = origin;
      } finally { session.loginGate = null; session.beforeEffect = null; }
    });
    return undefined;
  }
  if (raw.action === "request-registration" || raw.action === "registration-status") {
    requireFreeRegistration(task);
    if (raw.action === "registration-status") {
      return JSON.stringify(browserRegistrationRequests(scope.agentId, scope.jobId));
    }
    if (!raw.url || !raw.text) throw new Error("An exact form endpoint and confirmation text are required.");
    const endpoint = publicBrowserUrl(raw.url);
    if (endpoint.origin !== new URL(page.url()).origin) throw new Error("Registration must stay on the original site.");
    const matches = await page.locator("form").evaluateAll((forms, url) =>
      forms.some(element => { const form = element as HTMLFormElement; return form.method.toUpperCase() === "POST" && form.action === url; }), endpoint.href);
    if (!matches) throw new Error("The registration form does not match the requested endpoint.");
    return JSON.stringify({ requestId: requestBrowserRegistration(scope, endpoint.href, raw.text), status: "Owner review required" });
  } else if (raw.action === "submit") {
    requireFreeRegistration(task);
    if (!raw.grantId) throw new Error("An owner-approved registration is required.");
    const db = openBrowserRecords();
    let grant: BrowserGrant | undefined;
    try { grant = db.prepare<[string,string,string], BrowserGrant>("SELECT * FROM grants WHERE id=? AND agentId=? AND jobId=? AND state='approved'")
      .get(raw.grantId, scope.agentId, scope.jobId); } finally { db.close(); }
    if (!grant) throw new Error("Submission is unapproved or already attempted. Reconcile the original receipt.");
    const form = await target().evaluate(e => {
      const el = e as HTMLButtonElement;
      return el.form ? { url: el.form.action, method: el.form.method, submit: el.type === "submit" } : null;
    });
    if (!form || !form.submit || form.method.toUpperCase() !== "POST" || publicBrowserUrl(form.url).href !== grant.url) throw new Error("The registration form changed.");
    session.grant = grant.id;
    session.beforeEffect = files?.beforeEffect ?? active;
    try { await target().click({ timeout: 5000 }); } finally { session.grant = null; session.beforeEffect = null; }
  } else if (raw.action === "verify") {
    if (!raw.grantId || !raw.text || raw.text.length > 120 || !await page.getByText(raw.text, { exact: true }).first().isVisible()) {
      throw new Error("No matching receipt is visible.");
    }
    const db = openBrowserRecords();
    try {
      const grant = db.prepare<[string,string,string], BrowserGrant & { receiptHash: string | null }>("SELECT * FROM grants WHERE id=? AND agentId=? AND jobId=? AND state='submitted'")
        .get(raw.grantId, scope.agentId, scope.jobId);
      if (!grant || !grant.receiptHash || grant.receiptHash !== createHash("sha256").update(raw.text).digest("hex") ||
        new URL(grant.url).origin !== new URL(page.url()).origin) throw new Error("Receipt does not match the original submission.");
      db.prepare("UPDATE grants SET state='confirmed',receipt=? WHERE id=?").run("Visible confirmation on original site", grant.id);
    } finally { db.close(); }
  } else if (raw.action === "credential" || raw.action === "confirm") {
    requireFreeRegistration(task);
    requireMandate("agentMail");
    const origin = publicBrowserUrl(page.url()).origin;
    session.protected = true;
    session.sensitive = true;
    if (raw.action === "credential") {
      if (!raw.field) throw new Error("Choose an email or password field.");
      const field = await target().evaluate(e => ({
        type: e.getAttribute("type"), name: e.getAttribute("name"), autocomplete: e.getAttribute("autocomplete")
      }));
      const description = Object.values(field).join(" ");
      if (raw.field === "password" ? !/password/i.test(description) : !/email/i.test(description)) throw new Error("The protected field changed.");
      await beginAgentRegistration(scope.agentId, origin);
      await fillAgentCredential(scope.agentId, origin, raw.field, value => target().fill(value, { timeout: 4000 }));
    } else {
      session.beforeEffect = files?.beforeEffect ?? active;
      try {
        await useAgentConfirmation(scope.agentId, origin, async value => {
          const url = publicBrowserUrl(value);
          if (url.origin !== origin) throw new Error("Confirmation origin changed.");
          session.safeGetUrl = url.href;
          const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 20000 });
          if (!response?.ok() || !await page.getByText(/(?:email|account) (?:has been |is |successfully )?(?:verified|confirmed|activated)|(?:verified|confirmed|activated) successfully/i).first().isVisible()) {
            throw new Error("Confirmation needs review.");
          }
        });
      } finally { session.beforeEffect = null; session.safeGetUrl = null; }
    }
  }
  return undefined;
}
