import { verifiedExperimentScope, type PrivateExperimentScopeResolver } from "./private-experiment-route.js";
import { localCommandsEnabled } from "../conversations/command-records.js";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { getDemoPortfolio } from "./demo-data.js";
import { existingWorkspacePage, workspacePage, type WorkspaceSection } from "./workspace-shell.js";
import { agentPagePattern, jobPagePattern, proposalPagePattern } from "./dashboard-paths.js";
import { send, type RouteContext } from "./dashboard-http.js";

const publicDirectory = resolve(process.cwd(), "src/dashboard/public");
const profilePath = /^\/agents\/[a-z][a-z0-9-]{0,31}\/profile$/;
const assets = new Map([
  ["/finance/live", { file: "mako-live/index.html", type: "text/html; charset=utf-8" }],
  ["/mako-live/app.js", { file: "mako-live/app.js", type: "text/javascript; charset=utf-8" }],
  ["/mako-live/style.css", { file: "mako-live/style.css", type: "text/css; charset=utf-8" }],
  ["/mako-live/type.woff2", { file: "mako-live/type.woff2", type: "font/woff2" }],
  ["/mako-live/sans.woff2", { file: "mako-live/sans.woff2", type: "font/woff2" }],
  ["/landing", { file: "landing/index.html", type: "text/html; charset=utf-8" }],
  ["/landing/", { file: "landing/index.html", type: "text/html; charset=utf-8" }],
  ["/landing/site.css", { file: "landing/site.css", type: "text/css; charset=utf-8" }],
  ["/landing/layers.css", { file: "landing/layers.css", type: "text/css; charset=utf-8" }],
  ["/landing/site.js", { file: "landing/site.js", type: "text/javascript; charset=utf-8" }],
  ["/fonts/hanken-grotesk.woff2", { file: "fonts/hanken-grotesk.woff2", type: "font/woff2" }],
  ["/fonts/geist-mono.woff2", { file: "fonts/geist-mono.woff2", type: "font/woff2" }],
  ["/commercial-referrals.js", { file: "commercial-referrals.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-signals.js", { file: "commercial-signals.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-tenders.js", { file: "commercial-tenders.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-marketplace.js", { file: "commercial-marketplace.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-directory.js", { file: "commercial-directory.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-json-import.js", { file: "commercial-json-import.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-public-requests.js", { file: "commercial-public-requests.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-finders.js", { file: "commercial-finders.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-introductions.js", { file: "commercial-introductions.js", type: "text/javascript; charset=utf-8" }],
  ["/evidence-form.js", { file: "evidence-form.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-proof.js", { file: "commercial-proof.js", type: "text/javascript; charset=utf-8" }],
  ["/offer-validation.js", { file: "offer-validation.js", type: "text/javascript; charset=utf-8" }],
  ["/commercial-operation.js", { file: "commercial-operation.js", type: "text/javascript; charset=utf-8" }],
  ["/portfolio-lab.js", { file: "portfolio-lab.js", type: "text/javascript; charset=utf-8" }],
  ["/portfolio-clock.js", { file: "portfolio-clock.js", type: "text/javascript; charset=utf-8" }],
  ["/portfolio-lab.css", { file: "portfolio-lab.css", type: "text/css; charset=utf-8" }],
  ["/workspace-rehearsal.js", { file: "workspace-rehearsal.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-rehearsal.css", { file: "workspace-rehearsal.css", type: "text/css; charset=utf-8" }],
  ["/settings/owner-checkout", { file: "workspace-checkout.html", type: "text/html; charset=utf-8" }],
  ["/workspace-connectors.js", { file: "workspace-connectors.js", type: "text/javascript; charset=utf-8" }],
  ["/classic", { file: "home.html", type: "text/html; charset=utf-8" }],
  ["/agents", { file: "agent.html", type: "text/html; charset=utf-8" }],
  ["/run", { file: "run.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout", { file: "sandbox-checkout.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout.js", { file: "sandbox-checkout.js", type: "text/javascript; charset=utf-8" }],
  ["/supplier-orders.js", { file: "supplier-orders.js", type: "text/javascript; charset=utf-8" }],
  ["/work.css", { file: "work.css", type: "text/css; charset=utf-8" }],
  ["/run.js", { file: "run.js", type: "text/javascript; charset=utf-8" }],
  ["/job-export.js", { file: "job-export.js", type: "text/javascript; charset=utf-8" }],
  ["/agent.js", { file: "agent.js", type: "text/javascript; charset=utf-8" }],
  ["/dashboard.css", { file: "dashboard.css", type: "text/css; charset=utf-8" }],
  ["/dashboard-base.css", { file: "dashboard-base.css", type: "text/css; charset=utf-8" }],
  ["/dashboard-classic.css", { file: "dashboard-classic.css", type: "text/css; charset=utf-8" }],
  ["/dashboard-forms.css", { file: "dashboard-forms.css", type: "text/css; charset=utf-8" }],
  ["/fix-guide.js", { file: "fix-guide.js", type: "text/javascript; charset=utf-8" }],
  ["/home.js", { file: "home.js", type: "text/javascript; charset=utf-8" }],
  ["/revenue-goals.js", { file: "revenue-goals.js", type: "text/javascript; charset=utf-8" }],
  ["/manual-payments.js", { file: "manual-payments.js", type: "text/javascript; charset=utf-8" }],
  ["/favicon.svg", { file: "favicon.svg", type: "image/svg+xml" }],
  ["/workspace-icons.svg", { file: "workspace-icons.svg", type: "image/svg+xml" }],
  ["/art/chief-avatar.png", { file: "art/chief-avatar.png", type: "image/png" }],
  ["/art/penguin.svg", { file: "art/penguin.svg", type: "image/svg+xml" }],
  ["/art/archipelago-sky.jpg", { file: "art/archipelago-sky.jpg", type: "image/jpeg" }],
]);

for (const name of ["pay", "checkout", "composer", "delete", "background", "notices", "numbers", "command", "interactions"]) {
  const file = `workspace-${name}`;
  assets.set(`/${file}.js`, { file: `${file}.js`, type: "text/javascript; charset=utf-8" });
  assets.set(`/${file}.css`, { file: `${file}.css`, type: "text/css; charset=utf-8" });
}
assets.set("/workspace-controls.css", { file: "workspace-controls.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-dom.js", { file: "workspace-dom.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-notification-centre.js", { file: "workspace-notification-centre.js", type: "text/javascript; charset=utf-8" });

for (const file of ["portfolio-scoreboard.js", "workspace-agents.js", "workspace-theme.js", "workspace-run-activity.js", "workspace-shell.js", "workspace-sidebar.js", "workspace-ui.js", "workspace-activity.js", "workspace-pages.js", "workspace-job-pages.js", "workspace-chief-panels.js", "workspace-setup.js", "workspace-finance.js", "workspace-agent.js", "workspace-agent-cards.js", "workspace-agent-id.js", "workspace-onlinepay.js", "workspace-sales.js", "workspace-growth.js", "chief-forecast.js", "chief-forecast-visual.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["workspace-profile.js", "profile-identity.js", "profile-usage.js", "profile-navigation.js", "profile-finance.js", "profile-story.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["fleet-polish.css", "pay-polish.css", "money-graph.css", "workspace-profile.css", "profile-identity.css", "profile-usage.css", "profile-story.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
for (const file of ["workspace-library.js", "workspace-home.js", "workspace-receipt-chart.js", "workspace-owner-setup.js", "workspace-owner-tools.js", "owner-operating-model.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["workspace-library.css", "workspace-home.css", "workspace-owner-setup.css", "owner-operating-model-scene.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
assets.set("/kit/owner-operating-model.css", { file: "owner-operating-model.css", type: "text/css; charset=utf-8" });
// Stylesheets imported by the workspace and Agents entry points retain their
// original cascade order. Serve only the named public assets.
for (const name of ["shell", "components", "work", "navigation", "guide", "commercial", "interaction", "settings", "roles",
  "agents-tree", "agents-frame", "agents-inspector", "agents-observation", "agents-conversation", "agents-controls",
  "checkout-host", "checkout-utilities", "checkout-island"]) {
  const file = `workspace-${name}.css`;
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
for (const name of ["directory", "inspector", "observation"]) {
  const file = `workspace-agent-${name}.js`;
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
assets.set("/workspace.css", { file: "workspace.css", type: "text/css; charset=utf-8" });
for (const file of ["cloud.css", "cloud-chat.css", "cloud-setup.css", "cloud-fleet.css", "cloud-work.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
for (const file of ["mako.css", "art/mako-0.svg", "art/mako-coin.svg", "art/mako-2.svg", "mako-stickers.css", "mako-stickers.js", "art/mako-stickers.png", "coast.css", "coast.js", "coast-chart.js", "coast/archipelago.svg",
  ...["orbit", "drop", "cloud", "peak", "pebble", "berry", "tile"].map(id => `coast/mascots/${id}.svg`),
  ..."A1 B1 D1 E1 F1 G1 H1 H2 I1 J1 K2 L2 M1 N1 O1 P3 Q1 R3 T1".split(" ").map(id => `coast/mascots/${id}.webp`),
  ...["desert","field","flock","golden","midnight","paper","ruins","signal","spiral","valley"].map(id => `coast/landscapes/${id}.png`),
  ...[1,2,3,4,5,6].map(id => `coast/collection/${id}.png`)]) {
  const type = file.endsWith(".webp") ? "image/webp" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "image/png";
  assets.set("/" + file, { file, type });
}
assets.set("/halftone-clouds.png", { file: "halftone-clouds.png", type: "image/png" });
assets.set("/workspace-theme.css", { file: "workspace-theme.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-agent-cards.css", { file: "workspace-agent-cards.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-run-activity.css", { file: "workspace-run-activity.css", type: "text/css; charset=utf-8" });
assets.set("/fonts/dm.ttf", { file: "fonts/dm.ttf", type: "font/ttf" });
assets.set("/fonts/InterVariable.woff2", { file: "fonts/InterVariable.woff2", type: "font/woff2" });
for (const font of ["InstrumentSans", "IBMPlexMono"]) {
  for (const subset of ["latin", "latin-ext"]) {
    const file = `fonts/${font}-${subset}.woff2`;
    assets.set(`/${file}`, { file, type: "font/woff2" });
  }
}

assets.set("/job-walkthrough.js", { file: "job-walkthrough.js", type: "text/javascript; charset=utf-8" });
assets.set("/kit/job-walkthrough.css", { file: "job-walkthrough.css", type: "text/css; charset=utf-8" });
assets.set("/job-walkthrough-preview.png", { file: "job-walkthrough-preview.png", type: "image/png" });

assets.set("/job-walkthrough-scene.css", { file: "job-walkthrough-scene.css", type: "text/css; charset=utf-8" });
assets.set("/onlinepay-walkthrough.js", { file: "onlinepay-walkthrough.js", type: "text/javascript; charset=utf-8" });
assets.set("/onlinepay-walkthrough.css", { file: "onlinepay-walkthrough.css", type: "text/css; charset=utf-8" });
assets.set("/chief-forecast-visual.css", { file: "chief-forecast-visual.css", type: "text/css; charset=utf-8" });
for (const file of ["command-entry.js", "command-scope.js", "command-compound.js"]) {
  assets.set("/" + file, { file, type: "text/javascript; charset=utf-8" });
}
assets.set("/command-routing.js", { file: "command-routing.js", type: "text/javascript; charset=utf-8" });
assets.set("/art/mako-command.svg", { file: "art/mako-command.svg", type: "image/svg+xml" });
assets.set("/command-comparison.js", { file: "command-comparison.js", type: "text/javascript; charset=utf-8" });
assets.set("/command-answer.js", { file: "command-answer.js", type: "text/javascript; charset=utf-8" });
assets.set("/command-answer.css", { file: "command-answer.css", type: "text/css; charset=utf-8" });
assets.set("/command-approval.js", { file: "command-approval.js", type: "text/javascript; charset=utf-8" });
assets.set("/command-approval.css", { file: "command-approval.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-chief.js", { file: "workspace-chief.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-chief.css", { file: "workspace-chief.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-finance.css", { file: "workspace-finance.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-agents.css", { file: "workspace-agents.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-files.js", { file: "workspace-files.js", type: "text/javascript; charset=utf-8" });
for (const file of ["tokens.css", "assets.css", "components.css", "base.css"]) {
  assets.set(`/design-system/styles/${file}`, { file: `design-system/styles/${file}`, type: "text/css; charset=utf-8" });
}
for (const file of ["geist-variable.woff2", "phosphor.woff2"]) {
  assets.set(`/design-system/assets/${file}`, { file: `design-system/assets/${file}`, type: "font/woff2" });
}
for (const file of ["claude", "codex", "coral", "scout", "review", "ledger", "brief", "docs"]) {
  assets.set(`/design-system/assets/${file}.png`, { file: `design-system/assets/${file}.png`, type: "image/png" });
}
for (const file of ["openai", "openrouter"]) {
  assets.set(`/design-system/assets/${file}.svg`, { file: `design-system/assets/${file}.svg`, type: "image/svg+xml" });
}
assets.set("/command-inspector.js", { file: "command-inspector.js", type: "text/javascript; charset=utf-8" });
assets.set("/command-inspector.css", { file: "command-inspector.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-chief-models.js", { file: "workspace-chief-models.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-worker-chat.js", { file: "workspace-worker-chat.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-chat-pages.js", { file: "workspace-chat-pages.js", type: "text/javascript; charset=utf-8" });
assets.set("/command-continuity.js", { file: "command-continuity.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-conversation.js", { file: "workspace-conversation.js", type: "text/javascript; charset=utf-8" });

function workspaceRoute(pathname: string, query: URLSearchParams): {
  section: WorkspaceSection; file: string; module?: string;
} | undefined {
  if (pathname === "/portfolio") return { section: "Settings", file: "portfolio-lab.html", module: "portfolio-lab.js" };
  if (pathname === "/rehearsal") return { section: "Settings", file: "workspace-rehearsal.html", module: "workspace-rehearsal.js" };
  if (pathname === "/chief") return { section: "Chief of Staff", file: "workspace-chief.html", module: "workspace-chief.js" };
  if (pathname === "/agents/new" || pathname === "/agents/new/chief-of-staff")
    return { section: "Agents", file: "workspace-setup.html", module: "workspace-setup.js" };
  if (proposalPagePattern.test(pathname))
    return { section: "Inbox", file: "workspace-setup.html", module: "workspace-setup.js" };
  if (profilePath.test(pathname))
    return { section: "Agents", file: "workspace-profile.html", module: "workspace-profile.js" };
  if ((pathname === "/agents" && query.has("agent")) || agentPagePattern.test(pathname))
    return { section: "Agents", file: "agent.html" };
  if (pathname === "/agents") return { section: "Agents", file: "workspace-agents.html", module: "workspace-pages.js" };
  if (pathname === "/jobs/walkthrough")
    return { section: "Jobs", file: "workspace-walkthrough.html", module: "job-walkthrough.js" };
  if (pathname === "/jobs/new" || pathname === "/run")
    return { section: "Jobs", file: "run.html" };
  if (pathname === "/jobs/sales")
    return { section: "Jobs", file: "workspace-sales.html", module: "workspace-sales.js" };
  if (pathname === "/jobs/practice" || pathname === "/jobs/order")
    return { section: "Jobs", file: "supplier-order.html" };
  if (pathname === "/sandbox-checkout")
    return { section: "Jobs", file: "sandbox-checkout.html" };
  if (pathname === "/pay") return { section: "Pay", file: "workspace-pay.html", module: "workspace-pay.js" };
  if (pathname === "/finance")
    return { section: "Finance", file: "workspace-finance.html", module: "workspace-finance.js" };
  const section = pathname === "/" || pathname === "/workspace" ? "Home" : pathname === "/agents" ? "Agents"
    : pathname === "/jobs" || jobPagePattern.test(pathname) ? "Jobs"
    : pathname === "/inbox" ? "Inbox" : pathname === "/settings" ? "Settings"
    : pathname === "/help" ? "Help" : undefined;
  return section ? { section, file: "workspace-view.html", module: "workspace-pages.js" } : undefined;
}

for (const id of ["tidepool", "fieldnotes", "quietcurrent"]) {
  const file = `art/island-${id}.png`;
  assets.set(`/${file}`, { file, type: "image/png" });
}

for (const name of ["islands", "clouds", "market-stall", "print-shop", "storefront", "workshop", "ferris-wheel"]) {
  const file = `art/${name}.webp`;
  assets.set(`/${file}`, { file, type: "image/webp" });
}

export async function pageRoutes({ request, response, pathname, searchParams }: RouteContext, resolveScope?: PrivateExperimentScopeResolver): Promise<void> {
  if (request.method !== "GET") {
    response.setHeader("Allow", ["/api/agents", "/api/revenue-goals"].includes(pathname) ? "GET, POST" : "GET");
    send(response, 405, "Method not allowed");
    return;
  }
  // Preserve bookmarked orders, drafts, connector settings and practice returns.
  if (pathname === "/work") {
    const query = new URLSearchParams(searchParams);
    const view = query.get("view");
    const path = view === "sales" ? "/jobs/sales" : view === "sample" ? "/jobs/practice"
      : view === "new" || view === "implementation" || ["order", "repeat", "replace", "draft"].some(k => query.has(k))
        ? "/jobs/order" : "/jobs";
    if (path !== "/jobs/order") query.delete("view");
    response.setHeader("Location", path + (query.size ? "?" + query : ""));
    return send(response, 302, "Open Jobs.");
  }
  if (pathname === "/live") {
    response.setHeader("Location", "/agents");
    return send(response, 302, "Open agent activity.");
  }
  const oldProposal = searchParams.get("workerProposal");
  if ((pathname === "/" || pathname === "/classic") && oldProposal && proposalPagePattern.test(`/inbox/worker-proposals/${oldProposal}`)) {
    response.setHeader("Location", `/inbox/worker-proposals/${oldProposal}`);
    return send(response, 302, "Open the suggested agent.");
  }
  const page = workspaceRoute(pathname, searchParams);
  if (page) {
    try {
      let html = await readFile(resolve(publicDirectory, page.file), "utf8");
      if (page.file === "workspace-view.html") {
        html = html.replace(">Workspace</h1>", `>${page.section}</h1>`);
      }
      if (page.file === "workspace-agents.html") {
        const chief = await readFile(resolve(publicDirectory, "workspace-chief.html"), "utf8");
        html += `<template id="agents-chief-template">${chief}</template>`;
      }
      const guided = page.file === "workspace-setup.html" || pathname === "/jobs/practice";
      const nonce = randomBytes(18).toString("base64");
      const document = page.module
        ? workspacePage(page.section, html, page.module, guided)
        : existingWorkspacePage(page.section, html, guided);
      let markup = localCommandsEnabled() ? document.replace("</head>", '<meta name="chief-local-commands"></head>') : document;
      if (page.section === "Home" && searchParams.get("business") === "1" && resolveScope) {
        const scope = await verifiedExperimentScope(request, resolveScope);
        if (scope) {
          const content = JSON.stringify({ workspaceId: scope.workspaceId, businessId: scope.businessId })
            .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
          markup = markup.replace("</head>", () => `<meta name="archipelago-private-experiment-scope" content="${content}"></head>`);
        }
      }
      return send(response, 200, markup.replace("<main ", `<main nonce="${nonce}" `), "text/html; charset=utf-8", nonce);
    } catch {
      return send(response, 500, "Dashboard assets are unavailable. Run this command from the project root.");
    }
  }
  if (pathname === "/api/demo/portfolio") {
    send(response, 200, JSON.stringify(getDemoPortfolio()), "application/json; charset=utf-8");
    return;
  }

  const asset = assets.get(pathname);
  if (!asset) {
    send(response, 404, "Not found");
    return;
  }

  try {
    const content = await readFile(resolve(publicDirectory, asset.file));
    if (pathname === "/settings/owner-checkout") {
      const nonce = randomBytes(18).toString("base64");
      const html = existingWorkspacePage("Settings", content.toString("utf8")).replace("<main ", `<main nonce="${nonce}" id="main-content" tabindex="-1" `);
      return send(response, 200, html, asset.type, nonce);
    }
    if (pathname === "/classic") {
      const html = existingWorkspacePage("Home", content.toString("utf8"));
      return send(response, 200, html, asset.type);
    }
    // Only the explicit public asset map may be reused between navigations.
    const reusable = /^(?:text\/(?:css|javascript)|font\/|image\/)/.test(asset.type);
    send(response, 200, content, asset.type, undefined, reusable);
  } catch {
    send(response, 500, "Dashboard assets are unavailable. Run this command from the project root.");
  }
}
