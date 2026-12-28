const navigation = [
  ["Home", "/workspace", "home"],
  ["Chief of Staff", "/chief", "chief"],
  ["Agents", "/agents", "agents"],
  ["Live", "/live", "activity"],
  ["Pay", "/pay", "pay"],
  ["Finance", "/finance", "finance"],
  ["Settings", "/settings", "settings"],
] as const;

const recordSections = [
  ["Jobs", "/jobs", "activity"],
  ["Inbox", "/inbox", "inbox"],
  ["Help", "/help", "help"],
] as const;

const sections = [...navigation, ...recordSections];
export type WorkspaceSection = typeof sections[number][0];

function icon(name: string): string {
  return `<svg aria-hidden="true" focusable="false"><use href="/workspace-icons.svg#${name}"/></svg>`;
}

function links(active: WorkspaceSection, expanded = false): string {
  return navigation.filter(([,path]) => !expanded || path !== "/pay").map(([label, path, symbol]) => `<a href="${path === "/agents" ? "/agents?view=teams" : path}"${label === active ? ' aria-current="page"' : ""} data-label="${label}">
    ${icon(symbol)}<span>${path === "/chief" ? "Chief chat" : label}</span></a>`).join("");
}

function sidebar(active: WorkspaceSection, agentWorkspace = false): string {
  return `<aside class="ws-rail" id="ws-rail" aria-label="Workspace destinations">
    <a class="cloud-logo" href="/" aria-label="Mako home" data-label="Mako"><img src="/favicon.svg" width="36" height="22" alt=""></a>
    <nav class="ws-navigation" aria-label="Main navigation">${links(active)}</nav>
    <div class="ws-rail-tools">
      <button type="button" class="ws-icon-control" id="ws-rail-search" data-search data-label="Search workspace" aria-label="Search workspace">${icon("search")}</button>
      <button type="button" class="ws-icon-control" id="ws-expand" data-label="Expand sidebar" aria-label="Expand sidebar" aria-controls="ws-sidebar" aria-expanded="false">${icon("sidebar")}</button>
      <a class="cloud-profile" href="/settings" data-label="Workspace preferences" aria-label="Workspace preferences"><span class="cloud-orb"></span></a>
    </div>
  </aside>
  <span id="ws-rail-tooltip" class="ws-rail-tooltip" hidden aria-hidden="true"></span>
  <div id="ws-sidebar-slot">
    <aside class="ws-sidebar" id="ws-sidebar" aria-label="Workspace shortcuts" hidden>
      <header class="ws-panel-head">
        <a class="ws-brand" href="/"><img src="/favicon.svg" width="22" height="22" alt="">Mako</a>
        <div class="ws-panel-controls">
          <button type="button" class="ws-icon-control" id="ws-collapse" aria-label="Collapse sidebar" title="Collapse sidebar">${icon("sidebar")}${icon("close")}</button>
        </div>
      </header>
      <div class="ws-panel-scroll">
        <button type="button" class="ws-sidebar-search" data-search aria-label="Search workspace">${icon("search")}<span>Search</span><kbd id="ws-search-shortcut"></kbd></button>
        <nav class="ws-navigation ws-mobile-destinations" aria-label="Main navigation">${links(active,true)}</nav>
        <nav class="ws-record-links" aria-label="Payments, records and help">
          <a href="/pay" data-label="Pay"${active === "Pay" ? ' aria-current="page"' : ""}>${icon("pay")}<span>Pay</span></a>
          <a href="/finance/live" data-label="Receipts view">${icon("finance")}<span>Receipt view</span></a>
          <a href="/workspace?business=1" data-label="Businesses">${icon("work")}<span>Businesses</span></a>
          <div class="coast-business-links"></div>
          ${recordSections.map(([label, path, symbol]) => `<a href="${path}" data-label="${label}"${label === active ? ' aria-current="page"' : ""}>${icon(symbol)}<span>${label}</span></a>`).join("")}
        </nav>
        <div id="ws-primary-action"></div>
        ${agentWorkspace ? '<div id="ws-agent-tree"></div>' : ""}
        <div id="ws-chief-shortcuts"></div>
        <div id="ws-shortcuts"></div>
      </div>
    </aside>
  </div>
  <dialog class="ws-sidebar-drawer" id="ws-drawer" aria-label="Workspace navigation"></dialog>
  <link rel="stylesheet" href="/workspace-command.css">
  <dialog class="ws-search" id="ws-search" aria-labelledby="ws-search-title">
    <header>
      <h2 id="ws-search-title">Search workspace</h2>
      <button type="button" class="ws-icon-control" id="ws-search-close" aria-label="Close search">${icon("close")}</button>
    </header>
    <div id="ws-command"></div>
  </dialog>`;
}

function businessName() {
  return (process.env.ARCHIPELAGO_BUSINESS_NAME ?? "").replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("$", "&#36;");
}

function toolbar(active: WorkspaceSection, action = ""): string {
  if (active === "Chief of Staff") {
    return `<div class="ws-toolbar ws-chief-toolbar">
      <button class="ws-icon-control ws-menu" id="ws-menu" type="button" aria-label="Menu" title="Workspace navigation" aria-expanded="false" aria-haspopup="dialog" aria-controls="ws-drawer">${icon("menu")}</button>
      ${process.env.ARCHIPELAGO_FIXTURE_URL ? '<span class="ws-mode-label">Test fixture</span>' : ""}
    </div>`;
  }
  const section = sections.find(([label]) => label === active);
  const mode = process.env.ARCHIPELAGO_FIXTURE_URL
    ? '<span class="ws-mode-label">Test fixture</span>'
    : "";
  return `<header class="ws-toolbar">
    <button class="ws-icon-control ws-menu" aria-label="Menu" id="ws-menu" type="button" aria-expanded="false" aria-haspopup="dialog" aria-controls="ws-drawer">${icon("menu")}</button>
    <a class="ws-location" href="${section?.[1] ?? "/"}" aria-current="page">${active}${businessName() ? `<span class="business-context"> · ${businessName()}</span>` : ""}</a>
    <div class="ws-toolbar-end">${action || mode}${action && process.env.ARCHIPELAGO_FIXTURE_URL ? mode : ""}</div>
  </header>`;
}

const themeColor = `<meta property="csp-nonce"><meta name="archipelago-business" content="${businessName()}">` + '<meta name="theme-color" content="#fafafa"><script src="/workspace-theme.js"></script>';
const cloud = ["cloud", "cloud-fleet", "cloud-work", "cloud-setup", "cloud-chat", "coast", "workspace-interactions", "fleet-polish", "pay-polish", "money-graph", "mako", "mako-stickers"]
  .map(name => `<link rel="stylesheet" href="/${name}.css">`).join("");
const skip = '<a class="skip-link" href="#main-content">Skip to content</a>';
const sharedAssets = ["workspace-ui", "workspace-command", "workspace-sidebar", "workspace-activity", "workspace-library", "workspace-dom"]
  .map(name => `<link rel="modulepreload" href="/${name}.js">`).join("") + '<script type="module" src="/workspace-interactions.js"></script><link rel="stylesheet" href="/workspace-theme.css"><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/workspace-run-activity.css"><link rel="stylesheet" href="/workspace-agent-cards.css"><link rel="stylesheet" href="/workspace-controls.css"><link rel="stylesheet" href="/workspace-notices.css"><script defer src="/mako-stickers.js"></script><script type="module" src="/workspace-shell.js"></script>';

export function workspacePage(section: WorkspaceSection, file: string, module: string, guided = false): string {
  const agentWorkspace = section === "Agents" && module === "workspace-pages.js";
  const routeModule = module === "workspace-pages.js" && ["Home", "Jobs", "Agents"].includes(section)
    ? "workspace-" + (section === "Jobs" ? "job-pages" : section.toLowerCase()) : null;
  const homeStyle = section === "Home" ? '<link rel="stylesheet" href="/workspace-home.css">' : "";
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="modulepreload" href="/${module}">
    ${routeModule ? `<link rel="modulepreload" href="/${routeModule}.js">` : ""}
    ${["Home", "Finance", "Agents", "Jobs", "Inbox", "Settings"].includes(section) ? '<link rel="modulepreload" href="/workspace-numbers.js">' : ""}
    ${themeColor}<script type="module" src="/${module}"></script><title>${section} · Mako</title>
    <link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/dashboard.css">${sharedAssets}${homeStyle}${agentWorkspace ? '<link rel="stylesheet" href="/workspace-agents.css">' : ""}
    ${cloud}
  </head><body class="workspace-ui ws-${section === "Chief of Staff" ? "chief" : section.toLowerCase()}${agentWorkspace ? " ws-agents-workspace" : ""}${guided ? " ws-guided" : ""}">${skip}${guided ? "" : sidebar(section, agentWorkspace) + toolbar(section)}
    <main class="ws-content" id="main-content" tabindex="-1">${file}</main>
  </body></html>`;
}

export function existingWorkspacePage(section: WorkspaceSection, html: string, guided = false): string {
  const withSidebar = html.replace(skip, "").replace('<script src="/workspace-theme.js"></script>', "").replace(/<meta name="theme-color" content="[^"]*">/, "").replace("</head>", `${themeColor}${sharedAssets}${cloud}</head>`)
    .replace(/<body([^>]*)>/, (match, attrs: string) => {
      const body = attrs.includes('class="')
        ? match.replace('class="', 'class="workspace-ui ws-existing ')
        : '<body class="workspace-ui ws-existing">';
      return (guided ? body.replace("workspace-ui ", "workspace-ui ws-guided ") : body) + skip
        + (guided ? "" : sidebar(section));
    });
  const header = /<header class="topbar home-topbar">[\s\S]*?<\/header>/;
  if (section === "Home") return withSidebar.replace('<div class="dashboard-shell">', `${toolbar(section)}<div class="dashboard-shell">`);
  if (!header.test(withSidebar)) {
    return guided ? withSidebar : withSidebar.replace("<main ", `${toolbar(section)}<main `);
  }
  return withSidebar.replace(header, existing => {
    const pause = /<button[^>]+id="agent-pause"[\s\S]*?<\/button>/.exec(existing)?.[0];
    return guided ? "" : toolbar(section, pause);
  }).replaceAll('href="/#agents"', 'href="/agents"');
}
