import { chromium, type BrowserContext, type Page, type Route } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import { requireMandate } from "../operating-mandate.js";
import { beginAgentRegistration, fillAgentCredential, useAgentConfirmation, useVerifiedAgentAccount } from "../agent/agent-credentials.js";
import { openWorkspace } from "../agent/workspace.js";
import { createHash } from "node:crypto";
import { beginFileOperation, finishFileOperation, currentFileWrite } from "../state/conversation-files.js";
import type Database from "better-sqlite3";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { macBrowserEnvironment } from "./mac-isolation.js";
import { browserIsolationMode, launchIsolatedBrowser } from "./docker-isolation.js";
import { publicBrowserUrl, publicTransport, type BrowserTransport } from "./network.js";
import { openBrowserRecords, requestBrowserRegistration, browserRegistrationRequests, type BrowserScope, type BrowserGrant } from "./records.js";
import { verificationRequired, type Verification } from "./verification.js";
import { savedBrowserGuide } from "./screen-history.js";
import { startBrowserRelay } from "./browser-relay.js";
import { browserMemoryAvailable, denyProxy } from "./capacity.js";
import { queuedBrowserScope, reserveBrowser } from "./capacity-queue.js";
import { sensitivePage } from "./page-safety.js";
import { safeControlLabel } from "./control-labels.js";
import { browserView } from "./browser-view-state.js";
import { checkpointBrowser, record } from "./browser-evidence.js";
import { applyOwnerInput } from "./owner-input.js";
import { BrowserControlLease } from "./control-lease.js";
import { appendTeaching, discardInterruptedTeaching, pendingTeaching, startTeaching, transitionTeaching } from "./teaching.js";

export type BrowserViewScope = BrowserScope & { generation: number };
export type BrowserView = {
  agentId: string; jobId: string | null; generation: number; status: "idle" | "queued" | "loading" | "live" | "paused" | "blocked" | "unavailable";
  site: string | null; sensitive: boolean; control: "agent" | "owner" | "waiting";
  verification?: Verification;
  tabs?: { id: string; site: string | null; active: boolean }[];
  teachingId?: string; proposal?: { id: string; site: string; steps: string[] }; external?: boolean; pointer: { x: number; y: number } | null; lastStep?: string; teaching: boolean; teachingSince: number | null; actions: { action: string; outcome: string; at: number }[];
};
export type BrowserControl = "takeover" | "handback" | "teach-start" | "teach-end" | "teach-discard" | "teach-save" | "disconnect";
export type BrowserInput = { type: "click"; x: number; y: number } | { type: "scroll"; deltaX: number; deltaY: number } |
  { type: "key"; key: string } | { type: "text"; text: string };
type Session = {
  scope: BrowserScope; context: BrowserContext; page: Page; generation: number;
  dispose?: () => Promise<void>;
  stopRelay?: () => void;
  tabs: { id: string; page: Page }[]; tabLimit: number;
  requestOrigins: Set<string>; safeGetUrl: string | null; loginGate: { url: string; digest: string; used: boolean } | null;
  signedInOrigin: string | null; readableSignedInPage: boolean; redactions: string[]; watchTab?: (page: Page) => void;
  control: BrowserView["control"]; status: BrowserView["status"]; sensitive: boolean;
  origins: Set<string>; active: () => void; transport: BrowserTransport; release: () => void;
  busy: Promise<void>; grant: string | null; beforeEffect: (() => void) | null; lease: BrowserControlLease; timer?: NodeJS.Timeout; watchdog?: NodeJS.Timeout;
  verification?: Verification; verificationDeferred?: boolean;
  protected: boolean; reloads: number; needsInspection: boolean; lastStep?: string; repeat: { key: string; count: number } | null; pointer: { x: number; y: number } | null;
};
let current: Session | undefined;

export function readBrowserView(agentId: string): BrowserView {
  if (current?.scope.agentId === agentId) return browserView(current);
  const queued = queuedBrowserScope(agentId);
  if (queued) return { ...queued, generation: 0, status: "queued", site: null, sensitive: false,
    control: "waiting", pointer: null, teaching: false, teachingSince: null, actions: [] };
  // The dashboard resolves this lock through the private viewer relay.
  // Keep the unavailable state if the owning process cannot be reached.
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(fleetDirectory(), "browser", "active.lock", "owner.json"), "utf8")) as { pid: number; profile: string };
    if (owner.pid !== process.pid && Number.isSafeInteger(owner.pid) && owner.pid > 1 &&
        owner.profile === path.join(agentDirectory(agentId), "browser-profile")) {
      process.kill(owner.pid, 0);
      return { ...idleBrowserView(agentId), status: "unavailable", external: true };
    }
  } catch { /* No confirmed browser in another process. */ }
  return idleBrowserView(agentId);
}

export function idleBrowserView(agentId: string): BrowserView {
  return { agentId, jobId: null, generation: 0, status: "idle", site: null, sensitive: false,
    control: "agent", pointer: null, teaching: false, teachingSince: null, actions: [] };
}

function scoped(scope: BrowserViewScope): Session {
  if (!current || current.scope.agentId !== scope.agentId || current.scope.jobId !== scope.jobId ||
      current.generation !== scope.generation) throw new Error("Browser view changed. Refresh before continuing.");
  return current;
}

async function serial<T>(session: Session, fn: () => Promise<T>): Promise<T> {
  const next = session.busy.then(fn);
  session.busy = next.then(() => {}, () => {});
  return next;
}

async function routeRequest(session: Session, route: Route) {
  const request = route.request();
  try {
    const url = publicBrowserUrl(request.url());
    // Background tabs and unsolicited popups cannot issue requests.
    if (request.frame().page() !== session.page) throw new Error("Inactive tab.");
    const method = request.method().toUpperCase();
    const navigation = request.isNavigationRequest();
    if (!session.requestOrigins.has(url.origin)) throw new Error("Outside the current assignment.");
    if (url.search && url.href !== session.safeGetUrl) {
      const staticAsset = !navigation && /\.(?:css|js|png|jpe?g|svg|woff2?)$/i.test(url.pathname) &&
        [...url.searchParams.keys()].every(key => ["v", "ver", "version", "cache"].includes(key));
      if (!staticAsset) throw new Error("Query navigation requires a read-only search.");
    }
    if (/(?:^|\/)(?:pay|payment|checkout|purchase|billing|transfer|send|mail|orders?|subscribe|delete|unsubscribe)(?:\/|$)/i.test(url.pathname)) {
      throw new Error("This action requires its existing approval workflow.");
    }
    if (navigation && !session.origins.has(url.origin)) throw new Error("Navigation outside the approved site.");
    if (!navigation && /^https?:/.test(session.page.url()) && new URL(session.page.url()).origin !== url.origin) {
      throw new Error("Cross-site resources are blocked.");
    }
    session.active();
    if (!["GET", "HEAD"].includes(method)) {
      if (method !== "POST" || !session.beforeEffect) throw new Error("Submission requires an active approval.");
      const login = session.loginGate;
      if (login && !login.used && login.url === url.href &&
          /^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers()["content-type"] ?? "") &&
          createHash("sha256").update(request.postDataBuffer() ?? Buffer.alloc(0)).digest("hex") === login.digest) {
        login.used = true;
        session.beforeEffect();
      } else {
        if (!session.grant) throw new Error("Submission requires owner approval.");
        session.beforeEffect();
        const db = openBrowserRecords();
        try {
          const claimed = db.prepare(`UPDATE grants SET state='submitted' WHERE id=? AND agentId=? AND jobId=?
            AND url=? AND method=? AND state='approved'`).run(session.grant, session.scope.agentId, session.scope.jobId, url.href, method);
          if (claimed.changes !== 1) throw new Error("Submission is unapproved or already attempted.");
        } finally { db.close(); }
      }
    }
    const response = await session.transport({ url: url.href, method, headers: await request.allHeaders(),
      ...(request.postDataBuffer() ? { body: request.postDataBuffer()! } : {}) });
    await route.fulfill({ status: response.status, headers: response.headers, body: response.body });
  } catch {
    await route.abort("blockedbyclient").catch(() => {});
  }
}

async function closeSession(session: Session) {
  if (current !== session) return;
  current = undefined;
  session.lease.release();
  try { discardInterruptedTeaching(session.scope); } catch { /* Browser shutdown must still release capacity. */ }
  session.stopRelay?.();
  if (session.timer) clearTimeout(session.timer);
  if (session.watchdog) clearTimeout(session.watchdog);
  try { if (session.dispose) await session.dispose(); else await session.context.close(); } finally { session.release(); }
}

function idle(session: Session) {
  if (session.control !== "agent" || session.verification) return;
  if (session.timer) clearTimeout(session.timer);
  session.timer = setTimeout(() => { void serial(session, async () => closeSession(session)); }, 15_000);
  session.timer.unref();
}

// The caller supplies the current job's trusted task and the existing execution guard.
export async function browserForJob(scope: BrowserScope, task: string, active: () => void,
  transport: BrowserTransport = publicTransport, options: { tabLimit?: 1 | 2 | 3; requestTask?: string } = {}): Promise<Session> {
  active();
  if (current && current.scope.agentId === scope.agentId && current.scope.jobId === scope.jobId) {
    if (current.timer) clearTimeout(current.timer);
    return current;
  }
  const origins = new Set<string>();
  for (const match of task.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    try { origins.add(publicBrowserUrl(match[0].replace(/[),.;]+$/, "")).origin); } catch {}
  }
  if (!origins.size) throw new Error("The task needs an explicit public website URL.");
  const requestOrigins = options.requestTask === undefined ? origins : new Set(
    (options.requestTask.match(/https?:\/\/[^\s<>"']+/g) ?? []).flatMap(value => {
      try {
        const origin = publicBrowserUrl(value.replace(/[),.;]+$/, "")).origin;
        return origins.has(origin) ? [origin] : [];
      } catch { return []; }
    })
  );
  if (!requestOrigins.size) throw new Error("The assignment has no approved website.");
  const profile = path.join(agentDirectory(scope.agentId), "browser-profile");
  const release = await reserveBrowser(scope, profile, active, () => Boolean(current));
  let proxy: Awaited<ReturnType<typeof denyProxy>> | undefined;
  let isolated: Awaited<ReturnType<typeof launchIsolatedBrowser>> | undefined;
  try {
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(path.dirname(profile)).isDirectory() || !fs.lstatSync(profile).isDirectory()) throw new Error("Invalid browser profile.");
    proxy = await denyProxy();
    const context = browserIsolationMode() === "docker"
      ? (isolated = await launchIsolatedBrowser(profile)).context
      : await chromium.launchPersistentContext(profile, {
      env: macBrowserEnvironment(profile), headless: true, chromiumSandbox: true, acceptDownloads: false, serviceWorkers: "block",
      proxy: { server: proxy.address, bypass: "<-loopback>" },
      viewport: { width: 960, height: 720 },
      args: ["--disable-background-networking", "--disable-component-update", "--disable-sync",
        "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-features=WebRtcAllowInputVolumeAdjustment"],
    });
    const restoredPages = context.pages();
    const page = await context.newPage();
    for (const restored of restoredPages) await restored.close();
    const releaseLock = release;
    const ownedProxy = proxy;
    const session: Session = { scope, context, page, tabs: [{ id: randomUUID(), page }], tabLimit: Math.max(1, Math.min(3, options.tabLimit ?? 3)), generation: randomInt(1, 2 ** 48), control: "agent", status: "loading",
      sensitive: true, origins, requestOrigins, safeGetUrl: null, loginGate: null,
      dispose: isolated?.close, signedInOrigin: null, readableSignedInPage: false, redactions: [], active, transport, release: () => { ownedProxy.close(); releaseLock(); }, busy: Promise.resolve(), grant: null, beforeEffect: null, lease: undefined as unknown as BrowserControlLease, repeat: null, pointer: null, protected: false, reloads: 0, needsInspection: false };
    discardInterruptedTeaching(scope);
    session.lease = new BrowserControlLease(() => {
      if (current !== session) return;
      session.control = "waiting";
      session.status = "paused";
      try { discardInterruptedTeaching(session.scope); } catch { /* Keep control revoked. */ }
    });
    current = session;
    session.stopRelay = await startBrowserRelay(scope, {
      read: readBrowserView, attention: browserAttention, frame: captureBrowserFrame,
      control: browserControl, heartbeat: browserHeartbeat, input: browserInput,
    });
    session.watchdog = setTimeout(() => { void serial(session, async () => closeSession(session)); }, 600_000);
    session.watchdog.unref();
    await context.route("**/*", route => routeRequest(session, route));
    await context.routeWebSocket("**/*", socket => socket.close());
    const watchTab = (tab: Page) => {
      tab.on("framenavigated", frame => {
        if (tab === session.page && frame === tab.mainFrame()) {
          session.generation = randomInt(1, 2 ** 48); session.sensitive = true;
          session.pointer = null; session.lastStep = undefined; session.readableSignedInPage = false;
        }
      });
      tab.on("crash", () => {
        if (tab === session.page) { session.status = "blocked"; session.sensitive = true; }
      });
    };
    watchTab(page);
    session.watchTab = watchTab;
    context.on("page", newPage => {
      // Explicit tab creation registers the page before the next event-loop turn.
      setImmediate(() => { if (!session.tabs.some(tab => tab.page === newPage)) void newPage.close().catch(() => {}); });
    });
    session.status = "live";
    const db = openBrowserRecords();
    try {
      const checkpoint = db.prepare<[string,string], { url: string | null }>(
        "SELECT url FROM browser_checkpoints WHERE agentId=? AND jobId=?"
      ).get(scope.agentId, scope.jobId);
      const outstanding = db.prepare("SELECT 1 FROM grants WHERE agentId=? AND jobId=? AND state IN ('submitted','uncertain') LIMIT 1")
        .get(scope.agentId, scope.jobId);
      if (checkpoint?.url && !outstanding && requestOrigins.has(publicBrowserUrl(checkpoint.url).origin)) {
        await page.goto(checkpoint.url, { waitUntil: "domcontentloaded", timeout: 15000 });
        session.sensitive = await sensitivePage(page);
      }
    } catch { session.status = "blocked"; } finally { db.close(); }
    return session;
  } catch (error) {
    if (current?.scope === scope) {
      const failed = current;
      await closeSession(failed).catch(() => {});
    } else { await isolated?.close().catch(() => {}); proxy?.close(); release(); }
    throw error;
  }
}

export async function closeBrowserForJob(scope: BrowserScope): Promise<void> {
  if (current?.scope.agentId !== scope.agentId || current.scope.jobId !== scope.jobId) return;
  const session = current;
  await serial(session, async () => closeSession(session));
}

export async function captureBrowserFrame(scope: BrowserViewScope): Promise<Buffer | null> {
  const session = scoped(scope);
  return serial(session, async () => {
    if (current !== session || session.generation !== scope.generation ||
      !["live", "paused"].includes(session.status) || session.sensitive || await sensitivePage(session.page)) return null;
    try {
      const frame = await session.page.screenshot({ type: "png", timeout: 3000, animations: "disabled" });
      return current === session && session.generation === scope.generation && !session.sensitive &&
        !await sensitivePage(session.page) ? frame : null;
    } catch { return null; }
  });
}

export async function browserHeartbeat(scope: BrowserViewScope, client: string): Promise<BrowserView> {
  const session = scoped(scope);
  session.lease.renew(client);
  return browserView(session);
}

export async function browserControl(scope: BrowserViewScope, action: BrowserControl, client = "direct-runtime", teachingId?: string): Promise<BrowserView> {
  const session = scoped(scope);
  let undoClaim: (() => boolean) | undefined;
  if (action === "takeover") {
    undoClaim = session.lease.claim(client);
    session.control = "owner";
    session.status = "paused";
    if (session.timer) clearTimeout(session.timer);
  } else session.lease.renew(client);
  return serial(session, async () => {
    if (current !== session || session.generation !== scope.generation) throw new Error("Browser view changed.");
    session.lease.require(client);
    const teaching = pendingTeaching(session.scope);
    if (action === "handback") {
      if (teaching) throw new Error("Resolve teaching before handing control back.");
      session.sensitive = session.protected || await sensitivePage(session.page);
      session.lease.require(client);
      session.lease.release();
      session.control = "agent"; session.status = session.verification ? "paused" : "live"; session.needsInspection = true;
      record(session, "Owner handback", "Inspection required");
      idle(session);
    } else if (action === "disconnect") {
      discardInterruptedTeaching(session.scope);
      session.lease.release();
      session.control = "waiting"; session.status = "paused";
      record(session, "Owner disconnected", "Handback required");
    } else if (action === "teach-start") {
      let site: string;
      try { site = publicBrowserUrl(session.page.url()).origin; } catch { throw new Error("Teaching unavailable on this page."); }
      if (session.verification || session.sensitive || session.protected) throw new Error("Teaching unavailable on this page.");
      startTeaching(session.scope, site);
      record(session, "Teaching started", "Recording");
    } else if (action === "teach-end" || action === "teach-discard" || action === "teach-save") {
      if (!teaching || teaching.id !== teachingId) throw new Error("Teaching session changed.");
      transitionTeaching(session.scope, teaching.id, action === "teach-end" ? "end" : action === "teach-save" ? "save" : "discard");
      record(session, action === "teach-end" ? "Teaching ended" : action === "teach-save" ? "Teaching saved" : "Teaching discarded",
        action === "teach-end" ? "Proposed" : action === "teach-save" ? "Saved" : "Discarded");
    }
    return browserView(session);
  }).catch(error => {
    if (undoClaim?.() && current === session) {
      session.control = "waiting";
      session.status = "paused";
    }
    throw error;
  });
}

export async function browserInput(scope: BrowserViewScope, input: BrowserInput, client = "direct-runtime"): Promise<BrowserView> {
  const session = scoped(scope);
  return serial(session, async () => {
    if (current !== session || session.generation !== scope.generation) throw new Error("Browser view changed.");
    session.lease.renew(client);
    if (session.control !== "owner") throw new Error("Exclusive owner control is required.");
    if (session.verification === "authentication" || session.sensitive || session.protected || await sensitivePage(session.page)) throw new Error("Sensitive input is unavailable in the viewer.");
    await applyOwnerInput(session, input, () => {
      if (current !== session || session.generation !== scope.generation || session.control !== "owner") throw new Error("Browser view changed.");
      session.lease.require(client);
    });
    const teaching = pendingTeaching(session.scope);
    if (teaching?.state === "recording" && !session.sensitive && !session.protected) {
      let site: string | undefined;
      try { site = publicBrowserUrl(session.page.url()).origin; } catch {}
      const step = input.type === "text" ? "Enter the approved value (text omitted)" :
        input.type === "scroll" ? (input.deltaY > 0 ? "Scroll down" : "Scroll up") :
        input.type === "key" ? "Press " + input.key : session.lastStep || "Select the demonstrated control";
      if (site) appendTeaching(session.scope, teaching.id, site, step);
    }
    record(session, "Owner " + input.type, session.sensitive ? "Sensitive step excluded" : "Completed");
    return browserView(session);
  });
}

type BrowserAction = { action: "navigate" | "inspect" | "click" | "fill" | "scroll" | "submit" | "verify" | "upload" | "download" | "credential" | "confirm" | "request-registration" | "registration-status" | "reload" | "dismiss-overlay" | "tab-new" | "tab-switch" | "tab-close" | "search" | "sign-in"; url?: string;
  index?: number; text?: string; grantId?: string; path?: string; field?: "email" | "password" };

const browserActions = new Set(["navigate","inspect","click","fill","scroll","submit","verify","upload","download",
  "credential","confirm","request-registration","registration-status","reload","dismiss-overlay","tab-new","tab-switch","tab-close","search","sign-in"]);

export function isBrowserAction(value: unknown): value is BrowserAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const action = value as Record<string, unknown>;
  return typeof action.action === "string" && browserActions.has(action.action) &&
    Object.keys(action).every(key => ["action","url","index","text","grantId","path","field"].includes(key)) &&
    (action.index === undefined || Number.isInteger(action.index)) &&
    ["url","text","grantId","path"].every(key => action[key] === undefined || typeof action[key] === "string" && action[key].length <= 2000) &&
    (action.field === undefined || action.field === "email" || action.field === "password");
}

function pageHasSite(page: Page): boolean { return /^https?:\/\//.test(page.url()); }

async function controls(page: Page) {
  return page.locator("a,button,input,select,textarea,[role=button]").evaluateAll(elements =>
    elements.slice(0, 150).map((element, index) => {
      const e = element as HTMLElement;
      const type = e.getAttribute("type") ?? "";
      const label = (e.getAttribute("aria-label") ?? e.getAttribute("placeholder") ?? e.innerText ?? "").trim().slice(0, 120);
      const allowed = /^(?:close|dismiss|cancel|next|back|continue|search|register|sign up|submit|save|open|name|full name|first name|last name|email|email address|password|username|upload|choose file)$/i;
      return { index, tag: e.tagName.toLowerCase(), type: /^(?:text|email|password|button|submit|checkbox|radio|file|number|search|tel|url)$/i.test(type) ? type : "",
        label: allowed.test(label) ? label : "" };
    }));
}

export function browserAttention() {
  const session = current;
  if (!session) return [];
  const { agentId, jobId, site, verification } = browserView(session);
  const registration = !verification && browserRegistrationRequests(agentId, session.scope.jobId)
    .some(row => (row as { state: string }).state === "pending");
  return verification || registration ? [{ agentId, jobId, site, kind: verification ?? "registration" }] : [];
}

const waitingForVerification = "This site requires verification.";

async function checkVerification(session: Session) {
  const reason = await verificationRequired(session.page);
  if (!reason) return false;
  if (!session.verification) record(session, "Verification required", "Waiting for owner");
  session.verification = reason;
  session.status = "paused";
  session.sensitive = reason === "authentication" || session.protected || await sensitivePage(session.page);
  if (session.timer) clearTimeout(session.timer);
  return true;
}

async function waitForVerification(session: Session, active: () => void) {
  const deadline = Date.now() + 90_000;
  const blocked = "Verification required. Do not retry the submission. Use an authorised alternative or defer this step.";
  try {
    while (current === session && Date.now() < deadline && !session.verificationDeferred) {
      active();
      await new Promise(resolve => setTimeout(resolve, 1000));
      const cleared = await serial(session, async () => {
        if (current !== session || session.control !== "agent" || !pageHasSite(session.page)) return false;
        const origin = new URL(session.page.url()).origin;
        if (!session.requestOrigins.has(origin) || await verificationRequired(session.page)) return false;
        session.sensitive = session.protected || await sensitivePage(session.page);
        if (current !== session || session.control !== "agent") return false;
        session.verification = undefined;
        session.needsInspection = true;
        session.status = "live";
        record(session, "Verification prompt cleared", "Inspection required");
        return true;
      }).catch(() => false);
      if (cleared) return "Inspect the page to check the outcome. Do not repeat any submission.";
    }
    return blocked;
  } finally {
    if (current === session) {
      if (session.verification) {
        session.verification = undefined;
        session.verificationDeferred = true;
        session.status = "blocked";
        session.sensitive = true;
        record(session, "Verification required", "Deferred without resubmission");
      }
      idle(session);
    }
  }
}

export async function performBrowserAction(scope: BrowserScope, task: string, active: () => void, raw: BrowserAction,
  files?: { db: Database.Database; conversationId?: string; workspace: string; readOnlyFiles: readonly string[]; writtenFiles?: Set<string>; beforeEffect?: () => void },
  parentTask?: string): Promise<string> {
  if (!isBrowserAction(raw)) return "Unsupported browser action.";
  const session = await browserForJob(scope, parentTask ?? task, active, publicTransport, { requestTask: task });
  while (current === session && session.control !== "agent") {
    active();
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (current !== session) throw new Error("Browser session ended.");
  const result = await serial(session, async () => {
    try {
      active();
      const allowed = new Set((task.match(/https?:\/\/[^\s<>"']+/g) ?? []).flatMap(value => {
        try { return [publicBrowserUrl(value.replace(/[),.;]+$/, "")).origin]; } catch { return []; }
      }));
      session.requestOrigins = allowed;
      if (pageHasSite(session.page) && !allowed.has(new URL(session.page.url()).origin)) throw new Error("Website is outside this assignment.");
      if (session.control !== "agent") return "Browser is waiting for explicit owner handback.";
      if (session.verificationDeferred) return "Verification was deferred. Use an authorised alternative.";
      if (session.verification) return "Waiting for owner verification. Do not retry.";
      if (pageHasSite(session.page) && await checkVerification(session)) return waitingForVerification;
      if (session.needsInspection && raw.action !== "inspect") return "Inspect the page and reconcile the owner's changes before continuing.";
      if (raw.action === "inspect") session.needsInspection = false;
      const key = JSON.stringify(raw);
      session.repeat = session.repeat?.key === key ? { key, count: session.repeat.count + 1 } : { key, count: 1 };
      if (session.repeat.count > 3) return "Repeated action stopped. Reinspect the page and choose a different step.";
      session.status = "loading";
      let page = session.page;
      const index = raw.index;
      const target = () => {
        if (!Number.isInteger(index) || index! < 0 || index! >= 150) throw new Error("Invalid control index.");
        return page.locator("a,button,input,select,textarea,[role=button]").nth(index!);
      };
      if (raw.action === "tab-new" || raw.action === "tab-switch" || raw.action === "tab-close") {
        const rotate = () => {
          session.generation = randomInt(1, 2 ** 48);
          session.pointer = null; session.lastStep = undefined;
          session.sensitive = true; session.needsInspection = false;
        };
        if (raw.action === "tab-new") {
          if (session.tabs.length >= session.tabLimit) throw new Error("The tab limit has been reached.");
          if (!browserMemoryAvailable()) throw new Error("Memory pressure prevents opening another tab.");
          let destination: URL | undefined;
          if (raw.url) {
            destination = publicBrowserUrl(raw.url);
            if (destination.search) throw new Error("Use the read-only search action for query navigation.");
            if (!session.origins.has(destination.origin) || !allowed.has(destination.origin)) throw new Error("Site is outside the approved task.");
          }
          const next = await session.context.newPage();
          session.tabs.push({ id: randomUUID(), page: next });
          session.watchTab?.(next);
          session.page = page = next;
          rotate();
          if (destination) await page.goto(destination.href, { waitUntil: "domcontentloaded", timeout: 20000 });
        } else {
          if (!Number.isInteger(index) || index! < 0 || index! >= session.tabs.length) throw new Error("Invalid tab index.");
          const tab = session.tabs[index!]!;
          if (pageHasSite(tab.page) && !allowed.has(new URL(tab.page.url()).origin)) throw new Error("Tab is outside this assignment.");
          if (raw.action === "tab-switch") {
            session.page = page = tab.page;
            rotate();
          } else {
            if (session.tabs.length <= 1) throw new Error("Keep at least one tab open.");
            session.tabs.splice(index!, 1);
            if (session.page === tab.page) session.page = session.tabs[0]!.page;
            page = session.page;
            rotate();
            await tab.page.close();
          }
        }
      } else if (raw.action === "search") {
        if (!raw.text?.trim() || raw.text.length > 200 || /[\x00-\x1f\x7f]/.test(raw.text)) throw new Error("Invalid search.");
        const form = await target().evaluate(element => {
          const input = element as HTMLInputElement;
          const form = input.form;
          return form && (input.type === "search" || input.getAttribute("role") === "searchbox") ?
            { url: form.action, method: form.method, name: input.name } : null;
        });
        if (!form || form.method.toUpperCase() !== "GET" || !/^(?:q|query|search)$/i.test(form.name)) throw new Error("Choose a read-only search field.");
        const url = publicBrowserUrl(form.url);
        if (url.origin !== new URL(page.url()).origin || !allowed.has(url.origin) ||
          !/(?:^|\/)(?:search|results?)(?:\/|$)/i.test(url.pathname) || url.search) throw new Error("Search form is outside the approved site.");
        url.searchParams.set(form.name, raw.text.trim());
        session.safeGetUrl = url.href;
        try { await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 15000 }); }
        finally { session.safeGetUrl = null; }
      } else if (raw.action === "sign-in") {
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
      } else if (raw.action === "navigate") {
        const url = publicBrowserUrl(raw.url ?? "");
        if (url.search) throw new Error("Use the read-only search action for query navigation.");
        if (!session.origins.has(url.origin) || !allowed.has(url.origin)) throw new Error("Site is outside the approved task.");
        await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 20_000 });
        session.readableSignedInPage = session.signedInOrigin === url.origin &&
          !await sensitivePage(page) && new URL(page.url()).origin === url.origin;
        session.reloads = 0;
      } else if (raw.action === "click") {
        const isSubmit = await target().evaluate(e => {
          const el = e as HTMLButtonElement;
          return Boolean(el.form && (el.type === "submit" || el.tagName === "BUTTON" && !el.getAttribute("type")));
        });
        if (isSubmit) throw new Error("Use the approved submission action.");
        const step = await target().evaluate(e => ({ role: e.getAttribute("role") ?? e.tagName.toLowerCase(),
          label: e.getAttribute("aria-label") ?? (e as HTMLElement).innerText ?? "" }));
        session.lastStep = session.protected ? "Click control" : safeControlLabel(step.role, step.label);
        const box = await target().boundingBox();
        if (box) { session.pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; await page.mouse.move(session.pointer.x, session.pointer.y); }
        await target().click({ timeout: 4000 });
      } else if (raw.action === "fill") {
        if (typeof raw.text !== "string" || raw.text.length > 2000) throw new Error("Invalid text.");
        const sensitive = await target().evaluate(e => /password|secret|token|credit|email/i.test(
          [e.getAttribute("type"),e.getAttribute("name"),e.getAttribute("autocomplete")].join(" ")));
        if (sensitive) throw new Error("Use a protected credential operation.");
        await target().fill(raw.text, { timeout: 4000 });
      } else if (raw.action === "reload") {
        if (session.reloads >= 3) throw new Error("The safe reload limit has been reached.");
        if (session.protected || !pageHasSite(page)) throw new Error("Sensitive or unavailable pages cannot be reloaded automatically.");
        const url = publicBrowserUrl(page.url());
        const db = openBrowserRecords();
        try {
          if (db.prepare("SELECT 1 FROM grants WHERE agentId=? AND jobId=? AND state IN ('submitted','uncertain') LIMIT 1")
            .get(scope.agentId, scope.jobId)) throw new Error("Reconcile the original submission before reloading.");
        } finally { db.close(); }
        if (url.search) throw new Error("Reload of a page with parameters requires inspection.");
        session.reloads++;
        await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
      } else if (raw.action === "dismiss-overlay") {
        const dialog = page.getByRole("dialog").filter({ hasText: /newsletter|promotional offer|advertisement|subscribe to updates/i });
        if (await dialog.count() !== 1 || await dialog.getByText(/consent|privacy|terms|purchase|payment|contract/i).count()) {
          throw new Error("No recognised nonessential overlay was found.");
        }
        const close = dialog.getByRole("button", { name: /^(close|dismiss)( dialog| popup| window)?$/i });
        if (await close.count() !== 1 || await close.evaluate(element => (element as HTMLButtonElement).type === "submit")) {
          throw new Error("The overlay close control needs inspection.");
        }
        await close.click({ timeout: 4000 });
      } else if (raw.action === "scroll") {
        await page.mouse.wheel(0, 600);
      } else if (raw.action === "request-registration" || raw.action === "registration-status") {
        if (!/\b(?:register|registration|sign[ -]?up|create (?:an? )?account)\b/i.test(task) ||
          !/\b(?:free|no.cost)\b/i.test(task) || /\b(?:purchase|pay|payment|paid|invoice|sales|mail|order|subscription|credit card)\b/i.test(task)) {
          throw new Error("The task does not authorize a free registration.");
        }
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
        if (!/\b(?:register|registration|sign[ -]?up|create (?:an? )?account)\b/i.test(task) ||
          !/\b(?:free|no.cost)\b/i.test(task) || /\b(?:purchase|pay|payment|paid|invoice|sales|mail|order|subscription|credit card)\b/i.test(task)) {
          throw new Error("The task does not authorize a free registration.");
        }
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
      } else if (raw.action === "upload") {
        if (!files || !raw.path) throw new Error("File provenance is required.");
        const bytes = openWorkspace(files.workspace, 1024 * 1024).readBytes(raw.path);
        const proof = files.conversationId ? currentFileWrite(files.db, { ...scope, conversationId: files.conversationId, path: raw.path }) : undefined;
        if (!files.readOnlyFiles.includes(raw.path.toLowerCase()) && !files.writtenFiles?.has(raw.path) &&
          !(proof?.status === "recorded" && proof.digest === createHash("sha256").update(bytes).digest("hex"))) throw new Error("File provenance is required.");
        files.beforeEffect?.();
        await target().setInputFiles({ name: raw.path.split("/").at(-1)!, mimeType: "application/octet-stream", buffer: bytes });
      } else if (raw.action === "credential" || raw.action === "confirm") {
        if (!/\b(?:register|registration|sign[ -]?up|create (?:an? )?account)\b/i.test(task) ||
          !/\b(?:free|no.cost)\b/i.test(task) || /\b(?:purchase|pay|payment|paid|invoice|sales|mail|order|subscription|credit card)\b/i.test(task)) {
          throw new Error("The task does not authorize a free registration.");
        }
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
      } else if (raw.action === "download") {
        if (!files || !raw.url || !raw.path || files.readOnlyFiles.includes(raw.path.toLowerCase())) throw new Error("A scoped output path is required.");
        const url = publicBrowserUrl(raw.url);
        if (url.search || !allowed.has(url.origin) || /(?:^|\/)(?:pay|payment|checkout|purchase|billing|transfer|send|mail|orders?|subscribe|delete|unsubscribe)(?:\/|$)/i.test(url.pathname)) {
          throw new Error("Download is outside the approved site.");
        }
        const cookies = await session.context.cookies(url.href);
        const headers: Record<string, string> = cookies.length ? { cookie: cookies.map(cookie => cookie.name + "=" + cookie.value).join("; ") } : {};
        const response = await session.transport({ url: url.href, method: "GET", headers });
        const mime = (response.headers["content-type"] ?? "").split(";")[0]!.toLowerCase();
        if (response.status !== 200 || response.body.length > 1024 * 1024 ||
          !["text/plain","text/csv","application/pdf","application/json"].includes(mime)) throw new Error("Download type or size is not supported.");
        if (mime === "application/pdf" && response.body.subarray(0, 5).toString() !== "%PDF-") throw new Error("Invalid PDF.");
        if (mime.startsWith("text/") || mime === "application/json") {
          const content = new TextDecoder("utf-8", { fatal: true }).decode(response.body);
          if (content.includes("\0")) throw new Error("Invalid text download.");
          if (mime === "application/json") JSON.parse(content);
        }
        const workspace = openWorkspace(files.workspace);
        const operation = files.conversationId ? beginFileOperation(files.db, scope.jobId, "write_file", raw.path) : undefined;
        try {
          workspace.writeBytes(raw.path, response.body, files.beforeEffect ?? active);
          if (operation !== undefined) finishFileOperation(files.db, operation, "succeeded", "Browser download", createHash("sha256").update(response.body).digest("hex"));
          files.writtenFiles?.add(raw.path);
        } catch (error) {
          if (operation !== undefined) finishFileOperation(files.db, operation, "failed", "Browser download failed");
          throw error;
        }
      } else if (raw.action !== "inspect") throw new Error("Unsupported browser action.");
      if (await checkVerification(session)) return waitingForVerification;
      const sensitiveForm = await sensitivePage(page);
      session.sensitive = session.protected || sensitiveForm;
      if (session.signedInOrigin && pageHasSite(page)) {
        const currentUrl = new URL(page.url());
        session.readableSignedInPage = currentUrl.origin === session.signedInOrigin && !sensitiveForm &&
          (!currentUrl.search || raw.action === "search");
      }
      session.status = "live";
      if (raw.action !== "click") session.lastStep = raw.action;
      record(session, raw.action, "Completed");
      checkpointBrowser(session, raw.action);
      if (["inspect","navigate","click","submit","search","tab-new","tab-switch","tab-close"].includes(raw.action)) {
        if (!pageHasSite(page)) return JSON.stringify({ site: null, controls: [], tabs: session.tabs.map((tab, index) => ({ index, active: tab.page === page })) });
        const readable = session.readableSignedInPage && session.signedInOrigin === new URL(page.url()).origin &&
          !await sensitivePage(page);
        let text = session.sensitive && !readable ? "Sensitive form. Page text withheld." :
          (await page.locator("body").innerText({ timeout: 3000 })).slice(0, 5000);
        for (const secret of session.redactions) if (secret) text = text.split(secret).join("[redacted]");
        const site = new URL(page.url()).origin;
        const guide = savedBrowserGuide(scope.agentId, site);
        const tabs = session.tabs.flatMap((tab, index) => {
          let site: string | null = null;
          try { site = publicBrowserUrl(tab.page.url()).origin; } catch {}
          if (site && !allowed.has(site)) return [];
          return [{ index, site, active: tab.page === page }];
        });
        return JSON.stringify({ site, text, controls: await controls(page), tabs, ...(guide.length ? { approvedGuide: guide, guidanceOnly: true } : {}) });
      }
      return "Browser action completed.";
    } catch (error) {
      if (await checkVerification(session).catch(() => false)) return waitingForVerification;
      session.status = "blocked";
      record(session, raw.action, "Blocked or unconfirmed");
      return !session.protected && error instanceof Error && !/locator|call log|password|https?:\/\//i.test(error.message) ? error.message.slice(0, 180) :
        "Browser action blocked or unconfirmed. Reinspect before continuing.";
    } finally { idle(session); }
  });
  if (result === waitingForVerification) return waitForVerification(session, active);
  if (raw.action !== "request-registration") return result;
  let requestId: string | undefined;
  try { requestId = (JSON.parse(result) as { requestId?: string }).requestId; } catch {}
  if (!requestId) return result;
  if (session.timer) clearTimeout(session.timer);
  session.status = "paused";
  const until = Date.now() + 120_000;
  try {
    while (current === session && Date.now() < until) {
      active();
      const rows = browserRegistrationRequests(scope.agentId, scope.jobId) as Array<{ id: string; state: string; grantId: string | null }>;
      const row = rows.find(entry => entry.id === requestId);
      if (row?.state === "approved" && row.grantId) return JSON.stringify({ status: "approved", grantId: row.grantId });
      if (row?.state === "declined") return JSON.stringify({ status: "declined" });
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return JSON.stringify({ status: "pending", requestId });
  } finally {
    if (current === session && session.control === "agent") { session.status = "live"; idle(session); }
  }
}
