import { button, el, get, jobPath, link, workspaceIcon } from "./workspace-ui.js";

const parent = path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
const child = (path, name) => path === "." ? name : `${path}/${name}`;
const icon = name => {
  const node = el("i", `ph ph-${name}`);
  node.setAttribute("aria-hidden", "true");
  return node;
};
const notice = text => el("p", "agents-empty", text);
const extension = name => name.includes(".") ? name.split(".").at(-1).toLowerCase() : "";
const fileIcon = name => {
  const ext = extension(name);
  if (["csv", "tsv"].includes(ext)) return "file-csv";
  if (["txt", "md", "log", "rtf"].includes(ext)) return "file-text";
  if (["json", "yaml", "yml", "js", "ts", "jsx", "tsx", "html", "css", "py", "xml", "sh"].includes(ext)) return "file-code";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "file-image";
  if (ext === "pdf") return "file-pdf";
  if (["zip", "gz", "tar", "7z"].includes(ext)) return "file-archive";
  return "files";
};
function itemError(error, type) {
  if (error.status === 404) return `${type} is missing.`;
  if (error.status === 403) return `${type} is inaccessible.`;
  return `${type} status unavailable. Retrying…`;
}

function agentExplorer(agentId, work) {
  const scoped = Boolean(work);
  const root = el("section", "agents-file-explorer");
  const tree = el("div", "agents-file-tree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Workspace files");
  tree.tabIndex = 0;
  const listingStatus = el("div", "agents-file-status");
  listingStatus.setAttribute("role", "status");
  const filename = el("strong", "agents-file-path");
  const provenance = el("div", "agents-meta");
  const scopeNotice = notice("");
  const download = link("Download file", "", "ac-button");
  download.download = "";
  const close = button("Close preview", () => {
    const row = rows.get(selected);
    selected = null;
    preview.hidden = true;
    text.textContent = "";
    renderTree();
    (row?.isConnected ? row : tree).focus();
  }, "ac-button");
  const status = notice("");
  status.setAttribute("role", "status");
  const text = el("pre", "agents-file-preview");
  text.tabIndex = 0;
  text.setAttribute("aria-label", "Read-only file preview");
  const preview = el("section", "agents-file-detail", filename, provenance, el("div", "agents-file-actions", download, close), status, text);
  preview.setAttribute("aria-label", "Selected file");
  preview.hidden = true;
  root.append(el("header", "agents-file-heading", icon("folder-open"), el("strong", "", "Workspace")),
    scopeNotice, tree, listingStatus, preview);

  const expanded = new Set(["."]);
  const directories = new Map();
  const requests = new Map();
  const rows = new Map();
  let selected = null, focused = null, previewRequest = null, refreshing = false, outputPath = null;
  let evidence, associations = new Map(), included = new Set();
  let visible = [];
  const url = (path, mode) => `/api/agents/${encodeURIComponent(agentId)}/workspace?${new URLSearchParams({
    path, ...(mode ? { [mode]: "1" } : {}),
    ...(mode && path === outputPath && work?.kind === "job" ? { job: work.id } : {}),
  })}`;

  function renderTree() {
    const items = [], messages = [];
    function walk(path, level) {
      const directory = directories.get(path);
      const candidates = directory?.entries?.filter(entry => !scoped || included.has(child(path, entry.name)));
      if (!directory || directory.error || !candidates.length) {
        const label = path === "." ? "Workspace" : path;
        const message = !directory ? "Loading files…" : directory.error || (scoped ? "No linked files in this folder." : "No files in this folder.");
        messages.push([label, message]);
        return;
      }
      const entries = [...candidates].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
      for (const entry of entries) {
        const pathName = child(path, entry.name);
        items.push({ ...entry, path: pathName, level });
        if (entry.directory && expanded.has(pathName)) walk(pathName, level + 1);
      }
    }
    walk(".", 1);
    visible = items;
    const active = document.activeElement;
    const hadFocus = tree.contains(active);
    if (!items.some(item => item.path === focused)) {
      while (focused && focused !== "." && !items.some(item => item.path === focused)) focused = parent(focused);
      if (!items.some(item => item.path === focused)) focused = items[0]?.path ?? null;
    }
    const keep = new Set();
    for (const [index, item] of items.entries()) {
      let row = rows.get(item.path);
      if (!row) {
        row = button("", () => activate(item.path), "agents-file-row");
        row.setAttribute("role", "treeitem");
        row.dataset.path = item.path;
        rows.set(item.path, row);
      }
      keep.add(item.path);
      const opened = item.directory && expanded.has(item.path);
      const type = item.directory ? opened ? "folder-open" : "folder-simple" : fileIcon(item.name);
      const ext = item.directory ? "" : extension(item.name);
      const origin = associations.has(item.path) ? "Observed in work" : evidence ? "Origin unknown" : "Origin unavailable";
      const signature = `${type}:${item.name}:${ext}:${origin}`;
      if (row.dataset.signature !== signature) {
        row.dataset.signature = signature;
        row.replaceChildren(
          item.directory ? icon(opened ? "caret-down" : "caret-right") : el("span", "agents-file-spacer"),
          ["file-code", "file-image", "file-pdf", "file-archive"].includes(type) ? workspaceIcon(type, "agents-file-symbol") : icon(type),
          el("span", "agents-truncate", item.name), ...(!item.directory ? [el("small", "agents-file-type", [ext, origin].filter(Boolean).join(" · "))] : []),
        );
      }
      row.title = item.directory ? item.path : `${item.path} · ${origin}`;
      row.setAttribute("aria-label", item.name);
      row.setAttribute("aria-level", String(item.level));
      if (item.directory) row.setAttribute("aria-expanded", String(opened));
      else row.removeAttribute("aria-expanded");
      row.setAttribute("aria-selected", String(selected === item.path && !item.directory));
      row.style.setProperty("--file-indent", `${Math.min(item.level - 1, 12) * 16}px`);
      row.tabIndex = focused === item.path ? 0 : -1;
      if (tree.children[index] !== row) tree.insertBefore(row, tree.children[index] ?? null);
    }
    for (const [path, row] of rows) {
      if (!keep.has(path)) { row.remove(); rows.delete(path); }
    }
    tree.tabIndex = items.length ? -1 : 0;
    if (hadFocus && document.activeElement !== active) {
      (rows.get(focused) ?? tree).focus({ preventScroll: true });
    }
    const description = messages.map(([path, message]) => `${path}: ${message}`).join("\n");
    if (listingStatus.dataset.description !== description) {
      listingStatus.dataset.description = description;
      listingStatus.replaceChildren(...messages.map(([path, message]) => notice(path === "Workspace" ? message : `${path} · ${message}`)));
    }
    if (selected) renderProvenance();
  }

  function renderProvenance() {
    const records = associations.get(selected) ?? [];
    const signature = JSON.stringify([selected, Boolean(evidence), records.map(record => [record.jobId, record.operation])]);
    if (provenance.dataset.signature === signature) return;
    provenance.dataset.signature = signature;
    provenance.replaceChildren(...(records.length ? records.slice(0, 5).map(record =>
      el("div", "", `${{ write_file: "Written", read_file: "Read", mkdir: "Folder created or observed" }[record.operation]} in `,
        link("job record", jobPath(agentId, record.jobId), "ws-link"),
        " · ", link("Conversation", `/agents?${new URLSearchParams({ bot: agentId, chat: record.conversationId })}`, "ws-link")))
      : [document.createTextNode(evidence ? "Originating work unknown." : "File provenance unavailable.")]));
  }

  async function loadFolder(path) {
    if (requests.has(path)) return requests.get(path);
    const request = (async () => {
      try {
        const data = await get(url(path));
        directories.set(path, { entries: data.entries });
      } catch (error) {
        directories.set(path, { error: itemError(error, path === "." ? "Workspace" : "Folder") });
      } finally {
        requests.delete(path);
        renderTree();
      }
    })();
    requests.set(path, request);
    return request;
  }

  function previewState(message, downloadable = false, content = null) {
    const hadFocus = document.activeElement;
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    text.hidden = content === null;
    if (text.textContent !== (content ?? "")) text.textContent = content ?? "";
    download.hidden = !downloadable;
    if (downloadable) download.href = url(selected, "download");
    else download.removeAttribute("href");
    if ((!downloadable && hadFocus === download) || (content === null && hadFocus === text)) close.focus({ preventScroll: true });
  }
  async function loadPreview() {
    const path = selected;
    if (!path || previewRequest?.path === path) return;
    const request = { path };
    previewRequest = request;
    try {
      const data = await get(url(path, "preview"));
      if (previewRequest === request && selected === path) previewState(data.text ? "" : "Empty file.", true, data.text);
    } catch (error) {
      if (previewRequest !== request || selected !== path) return;
      if (path === outputPath && [403, 413, 503].includes(error.status)) {
        previewState("Recorded output contents could not be verified. Browse All agent work to inspect current workspace files.");
      } else if (error.status === 415 || error.status === 413) {
        previewState(error.status === 415 ? "Preview unavailable for this file type." : "File exceeds the preview size limit.", true);
      } else previewState(itemError(error, "File"));
    } finally {
      if (previewRequest === request) previewRequest = null;
    }
  }

  function activate(path) {
    const item = visible.find(item => item.path === path);
    if (!item) return;
    focused = path;
    if (item.directory) {
      if (expanded.has(path)) expanded.delete(path);
      else {
        expanded.add(path);
        void loadFolder(path);
      }
      renderTree();
    } else {
      selectPreview(path);
      renderTree();
    }
  }

  function selectPreview(path) {
    if (selected === path) return;
    selected = path;
    filename.textContent = path;
    renderProvenance();
    preview.hidden = false;
    previewState("Opening file…");
    void loadPreview();
    preview.scrollIntoView({ block: "nearest" });
  }

  function focusRow(path) {
    if (!rows.has(path)) return;
    focused = path;
    for (const [name, row] of rows) row.tabIndex = name === path ? 0 : -1;
    rows.get(path)?.focus();
  }
  tree.addEventListener("focusin", event => {
    const path = event.target.dataset.path;
    if (path && focused !== path) focusRow(path);
  });
  let typed = "", typedAt = 0;
  tree.addEventListener("keydown", event => {
    const index = visible.findIndex(item => item.path === event.target.dataset.path);
    if (index === -1) return;
    const item = visible[index];
    let next;
    switch (event.key) {
      case "ArrowDown": next = visible[index + 1]?.path; break;
      case "ArrowUp": next = visible[index - 1]?.path; break;
      case "Home": next = visible[0]?.path; break;
      case "End": next = visible.at(-1)?.path; break;
      case "ArrowRight":
        if (item.directory && !expanded.has(item.path)) activate(item.path);
        else if (visible[index + 1]?.level > item.level) next = visible[index + 1].path;
        break;
      case "ArrowLeft":
        if (item.directory && expanded.has(item.path)) activate(item.path);
        else next = parent(item.path);
        break;
      default:
        if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) return;
        typed = (Date.now() - typedAt < 700 ? typed : "") + event.key.toLowerCase();
        typedAt = Date.now();
        next = [...visible.slice(index + 1), ...visible.slice(0, index + 1)].find(entry => entry.name.toLowerCase().startsWith(typed))?.path;
    }
    event.preventDefault();
    focusRow(next);
  });

  function ancestorsOpen(path) {
    while (path !== ".") {
      path = parent(path);
      if (!expanded.has(path)) return false;
    }
    return true;
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await Promise.all([...[...expanded].filter(ancestorsOpen).map(loadFolder), loadPreview()]);
    } finally { refreshing = false; }
  }
  renderTree();
  return {
    root, refresh,
    openReference(path) {
      outputPath = associations.get(path)?.some(record => record.operation === "write_file") ? path : null;
      for (let folder = parent(path); folder !== "."; folder = parent(folder)) expanded.add(folder);
      selectPreview(path);
      renderTree();
    },
    setEvidence(records) {
      evidence = records;
      associations = new Map();
      included = new Set();
      for (const record of records ?? []) {
        const existing = associations.get(record.path) ?? [];
        associations.set(record.path, [...existing, record]);
        let path = record.path;
        while (path !== ".") {
          included.add(path);
          path = parent(path);
        }
      }
      scopeNotice.textContent = scoped ? "Files observed in selected work · Current workspace contents."
        : evidence ? "Agent-wide files · Origin shown where recorded." : "Agent-wide files · Provenance unavailable.";
      renderTree();
    },
    hide() {
      previewRequest = null;
      if (selected) previewState("Checking file…");
    },
  };
}

export function createFileExplorer() {
  const element = el("div", "agents-file-panel");
  let owner, explorer, contextNotice;
  const explorers = new Map();
  return {
    element,
    hide() { explorer?.hide(); },
    update(agentId, work, records, message, requestedFile) {
      if (owner !== agentId) {
        owner = agentId;
        explorers.clear();
        contextNotice = null;
      }
      const key = work ? `${work.kind}:${work.id}` : "agent";
      if (!explorers.has(key)) explorers.set(key, agentExplorer(agentId, work));
      const next = explorers.get(key);
      if (explorer !== next) {
        explorer?.hide();
        explorer = next;
        contextNotice = null;
      }
      if (message) {
        if (contextNotice !== message || element.contains(explorer.root)) {
          explorer.hide();
          element.replaceChildren(notice(message), notice("Select All agent work to browse files whose originating work is unknown."));
          contextNotice = message;
        }
        return;
      }
      if (!element.contains(explorer.root)) element.replaceChildren(explorer.root);
      explorer.setEvidence(records);
      if (requestedFile) explorer.openReference(requestedFile);
      void explorer.refresh();
    },
  };
}
