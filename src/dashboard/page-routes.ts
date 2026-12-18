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
  ["/workspace-live-feed.js", { file: "workspace-live-feed.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-teams.js", { file: "workspace-teams.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-live-preferences.js", { file: "workspace-live-preferences.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-markers.js", { file: "workspace-markers.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-live-fullscreen.js", { file: "workspace-live-fullscreen.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-live-business.js", { file: "workspace-live-business.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-watchlist.js", { file: "workspace-watchlist.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-live-chart.js", { file: "workspace-live-chart.js", type: "text/javascript; charset=utf-8" }],
  ["/workspace-comparison.js", { file: "workspace-comparison.js", type: "text/javascript; charset=utf-8" }],
  ["/settings/owner-checkout", { file: "workspace-checkout.html", type: "text/html; charset=utf-8" }],
  ["/workspace-connectors.js", { file: "workspace-connectors.js", type: "text/javascript; charset=utf-8" }],
  ["/classic", { file: "home.html", type: "text/html; charset=utf-8" }],
  ["/agents", { file: "agent.html", type: "text/html; charset=utf-8" }],
  ["/run", { file: "run.html", type: "text/html; charset=utf-8" }],
  ["/work", { file: "work.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout", { file: "sandbox-checkout.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout.js", { file: "sandbox-checkout.js", type: "text/javascript; charset=utf-8" }],
  ["/work.js", { file: "work.js", type: "text/javascript; charset=utf-8" }],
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

for (const name of ["checkout", "composer", "delete", "background", "notices", "numbers", "command"]) {
  const file = `workspace-${name}`;
  assets.set(`/${file}.js`, { file: `${file}.js`, type: "text/javascript; charset=utf-8" });
  assets.set(`/${file}.css`, { file: `${file}.css`, type: "text/css; charset=utf-8" });
}
assets.set("/product-workflows.js", { file: "product-workflows.js", type: "text/javascript; charset=utf-8" });
assets.set("/product-workflows.css", { file: "product-workflows.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-controls.css", { file: "workspace-controls.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-dom.js", { file: "workspace-dom.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-mandate.js", { file: "workspace-mandate.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-notification-centre.js", { file: "workspace-notification-centre.js", type: "text/javascript; charset=utf-8" });

for (const file of ["workspace-agents.js", "workspace-theme.js", "workspace-run-activity.js", "workspace-shell.js", "workspace-sidebar.js", "workspace-ui.js", "workspace-activity.js", "workspace-pages.js", "workspace-job-pages.js", "workspace-chief-panels.js", "workspace-setup.js", "workspace-finance.js", "workspace-agent.js", "workspace-agent-cards.js", "workspace-agent-id.js", "workspace-onlinepay.js", "workspace-sales.js", "workspace-growth.js", "chief-forecast.js", "chief-forecast-visual.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const name of ["controls", "history", "lead", "message", "acceptance", "orders"]) {
  const file = `workspace-sales-${name}.js`;
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["workspace-receipts.css", "workspace-sales.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
for (const file of ["workspace-profile.js", "profile-identity.js", "profile-usage.js", "profile-navigation.js", "profile-finance.js", "profile-story.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["workspace-profile.css", "profile-identity.css", "profile-usage.css", "profile-story.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
for (const file of ["workspace-operating-finance.js", "workspace-screen.js", "workspace-expense-requests.js", "workspace-library.js", "workspace-connectivity.js", "workspace-live.js", "workspace-portfolio.js", "workspace-home.js", "workspace-receipt-chart.js", "workspace-owner-setup.js", "workspace-owner-tools.js", "owner-operating-model.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
for (const file of ["workspace-library.css", "workspace-live.css", "workspace-home.css", "workspace-owner-setup.css", "owner-operating-model-scene.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
assets.set("/kit/owner-operating-model.css", { file: "owner-operating-model.css", type: "text/css; charset=utf-8" });
assets.set("/workspace.css", { file: "workspace.css", type: "text/css; charset=utf-8" });
for (const file of ["cloud.css", "cloud-chat.css", "cloud-setup.css", "cloud-fleet.css", "cloud-work.css"]) {
  assets.set(`/${file}`, { file, type: "text/css; charset=utf-8" });
}
assets.set("/halftone-clouds.png", { file: "halftone-clouds.png", type: "image/png" });
assets.set("/workspace-theme.css", { file: "workspace-theme.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-agent-cards.css", { file: "workspace-agent-cards.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-run-activity.css", { file: "workspace-run-activity.css", type: "text/css; charset=utf-8" });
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
assets.set("/workspace-chief-models.js", { file: "workspace-chief-models.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-worker-chat.js", { file: "workspace-worker-chat.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-chat-pages.js", { file: "workspace-chat-pages.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-conversation.js", { file: "workspace-conversation.js", type: "text/javascript; charset=utf-8" });

function workspaceRoute(pathname: string, query: URLSearchParams): {
  section: WorkspaceSection; file: string; module?: string;
} | undefined {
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
  if (pathname === "/work" && query.get("view") === "sales")
    return { section: "Work", file: "workspace-sales.html", module: "workspace-sales.js" };
  if (pathname === "/work" || pathname === "/sandbox-checkout")
    return { section: "Work", file: pathname === "/work" ? "work.html" : "sandbox-checkout.html" };
  if (pathname === "/live")
    return { section: "Live", file: "workspace-live.html", module: "workspace-live.js" };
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

export async function pageRoutes({ request, response, pathname, searchParams }: RouteContext): Promise<void> {
  if (request.method !== "GET") {
    response.setHeader("Allow", ["/api/agents", "/api/revenue-goals"].includes(pathname) ? "GET, POST" : "GET");
    send(response, 405, "Method not allowed");
    return;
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
      if (page.file === "workspace-agents.html") {
        const chief = await readFile(resolve(publicDirectory, "workspace-chief.html"), "utf8");
        html += `<template id="agents-chief-template">${chief}</template>`;
      }
      const guided = page.file === "workspace-setup.html" || (pathname === "/work" && searchParams.get("view") === "sample");
      const nonce = randomBytes(18).toString("base64");
      const document = page.module
        ? workspacePage(page.section, html, page.module, guided)
        : existingWorkspacePage(page.section, html, guided);
      return send(response, 200, document.replace("<main ", `<main nonce="${nonce}" `), "text/html; charset=utf-8", nonce);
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
    send(response, 200, content, asset.type);
  } catch {
    send(response, 500, "Dashboard assets are unavailable. Run this command from the project root.");
  }
}
