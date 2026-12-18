const navigation = [
  ["Home", "/workspace", "home"],
  ["Live", "/live", "activity"],
  ["Chief of Staff", "/chief", "chief"],
  ["Agents", "/agents", "agents"],
  ["Finance", "/finance", "finance"],
  ["Settings", "/settings", "settings"],
] as const;

const recordSections = [
  ["Jobs", "/jobs", "activity"],
  ["Inbox", "/inbox", "inbox"],
  ["Work", "/work", "work"],
  ["Help", "/help", "help"],
] as const;

const sections = [...navigation, ...recordSections];
export type WorkspaceSection = typeof sections[number][0];

function icon(name: string): string {
  return `<svg aria-hidden="true" focusable="false"><use href="/workspace-icons.svg#${name}"/></svg>`;
}

function links(active: WorkspaceSection): string {
  return navigation.map(([label, path, symbol]) => `<a href="${path}"${label === active ? ' aria-current="page"' : ""} data-label="${label}">
    ${icon(symbol)}<span>${label}</span></a>`).join("");
}

function sidebar(active: WorkspaceSection, agentWorkspace = false): string {
  return `<aside class="ws-rail" id="ws-rail" aria-label="Workspace destinations">
    <a class="cloud-logo" href="/" aria-label="Archipelago home" data-label="Archipelago"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="5" r="2.6" fill="currentColor" stroke="none"/><path d="M2 16c5-1 6-7 12-3s6 2 8 1M2 21c5-1 6-7 12-3s6 2 8 1"/></svg></a>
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
        <a class="ws-brand" href="/"><img src="/favicon.svg" width="22" height="22" alt="">Archipelago</a>
        <div class="ws-panel-controls">
          <button type="button" class="ws-icon-control" id="ws-collapse" aria-label="Collapse sidebar" title="Collapse sidebar">${icon("sidebar")}${icon("close")}</button>
        </div>
      </header>
      <div class="ws-panel-scroll">
        <button type="button" class="ws-sidebar-search" data-search aria-label="Search workspace">${icon("search")}<span>Search</span><kbd id="ws-search-shortcut"></kbd></button>
        <nav class="ws-navigation ws-mobile-destinations" aria-label="Main navigation">${links(active)}</nav>
        <nav class="ws-record-links" aria-label="Records and help">
          ${recordSections.map(([label, path]) => `<a href="${path}" data-label="${label}"${label === active ? ' aria-current="page"' : ""}>${label}</a>`).join("")}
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
    : '<span class="ws-local">Local workspace</span>';
  return `<header class="ws-toolbar">
    <button class="button button-quiet ws-menu" id="ws-menu" type="button" aria-expanded="false" aria-haspopup="dialog" aria-controls="ws-drawer">Menu</button>
    <a class="ws-location" href="${section?.[1] ?? "/"}">${active}</a>
    <div class="ws-toolbar-end">${action || mode}${action && process.env.ARCHIPELAGO_FIXTURE_URL ? mode : ""}</div>
  </header>`;
}

const themeColor = '<meta name="theme-color" content="#030303"><link rel="preload" href="/halftone-clouds.png" as="image"><script src="/workspace-theme.js"></script>';
const cloud = ["cloud", "cloud-fleet", "cloud-work", "cloud-setup", "cloud-chat"]
  .map(name => `<link rel="stylesheet" href="/${name}.css">`).join("");
const skip = '<a class="skip-link" href="#main-content">Skip to content</a>';
const sharedAssets = '<link rel="stylesheet" href="/workspace-theme.css"><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/workspace-receipts.css"><link rel="stylesheet" href="/workspace-sales.css"><link rel="stylesheet" href="/workspace-run-activity.css"><link rel="stylesheet" href="/workspace-agent-cards.css"><link rel="stylesheet" href="/workspace-controls.css"><link rel="stylesheet" href="/workspace-notices.css"><script type="module" src="/workspace-shell.js"></script>';

export function workspacePage(section: WorkspaceSection, file: string, module: string, guided = false): string {
  const agentWorkspace = section === "Agents" && module === "workspace-pages.js";
  const homeStyle = section === "Home" ? '<link rel="stylesheet" href="/workspace-home.css">' : "";
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    ${themeColor}<title>${section} · Archipelago</title>
    <link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/dashboard.css">${sharedAssets}${homeStyle}${agentWorkspace ? '<link rel="stylesheet" href="/workspace-agents.css">' : ""}
    ${cloud}<script type="module" src="/${module}"></script>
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
