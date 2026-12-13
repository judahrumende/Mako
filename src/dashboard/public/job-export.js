export const reportFormats = [
  { format: "printable", label: "Printable report", extension: "txt", type: "text/plain" },
  { format: "csv", label: "Changes CSV", extension: "csv", type: "text/csv" },
  { format: "json", label: "Report JSON", extension: "json", type: "application/json" },
];

export function downloadJob(text, filename = "archipelago-result.md", type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyJob(text) {
  try {
    await navigator.clipboard.writeText(text);
    return "Copied.";
  } catch {
    return "Couldn’t copy automatically. Select the result or download it.";
  }
}

export function workerProposal(output) {
  const block = /^```worker-proposal\s*\n([^\n]+)\n```[ \t]*$/m.exec(output ?? "");
  if (!block) return null;
  try {
    const proposal = JSON.parse(block[1]);
    const name = proposal?.name?.trim();
    const instructions = proposal?.instructions?.trim();
    if (name && name.length <= 120 && instructions && instructions.length <= 8000) {
      return { name, instructions };
    }
  } catch {
    return null;
  }
  return null;
}

const inlineTokens = new RegExp([
  /(?<![\\`])`(?<code>[^`]+)`(?!`)/,
  /\[\[source:(?<sourceId>src-[0-9a-f]{32})\]\]/,
  /(?<![\\!\[])\[(?<label>[^\[\]]+)\]\((?<href>(?:[^()\s]|\([^()\s]*\))+)\)/,
  /(?<![\\*])(?<stars>\*\*|\*)(?![\s*])(?<starText>[^*]+?)(?<!\s)\k<stars>(?!\*)/,
  /(?<![\\\w_])(?<underscores>__|_)(?![\s_])(?<underscoreText>[^_]+?)(?<!\s)\k<underscores>(?![\w_])/,
].map(pattern => pattern.source).join("|"), "g");

function appendInline(parent, text, sources) {
  let end = 0;
  for (const match of text.matchAll(inlineTokens)) {
    if (match.index > end) parent.append(text.slice(end, match.index));
    end = match.index + match[0].length;
    const { code, label, href, stars, starText, underscores, underscoreText, sourceId } = match.groups;
    if (sourceId !== undefined) {
      const source = sources.find(item => item.sourceId === sourceId && item.attempts.some(attempt => attempt.status === "cited"));
      if (!source) {
        parent.append(match[0]);
        continue;
      }
      const embedded = document.body.classList.contains("ws-agents-workspace");
      const chip = document.createElement(embedded ? "button" : "a");
      chip.className = "ac-chip source-reference";
      chip.dataset.sourceId = sourceId;
      const caption = document.createElement("span");
      caption.className = "ac-chip__label";
      caption.textContent = source.title;
      chip.append(caption);
      chip.setAttribute("aria-label", `Source: ${source.title}`);
      if (embedded) {
        chip.type = "button";
        chip.addEventListener("click", () => chip.dispatchEvent(new CustomEvent("archipelago-source-reference", { bubbles: true, detail: source })));
      } else {
        chip.href = `/agents?${new URLSearchParams({ bot: source.agentId, run: source.jobId, source: source.sourceId })}`;
      }
      parent.append(chip);
    } else if (href !== undefined) {
      let url;
      try { url = new URL(href); } catch { /* Leave malformed links as text. */ }
      if (!url || !/^https?:\/\//i.test(href) || !/^https?:$/.test(url.protocol) || url.username || url.password) {
        parent.append(match[0]);
        continue;
      }
      const link = document.createElement("a");
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.textDecoration = "underline";
      link.textContent = label;
      parent.append(link);
    } else {
      const tag = code !== undefined ? "code" : (stars ?? underscores).length === 2 ? "strong" : "em";
      const node = document.createElement(tag);
      node.textContent = code ?? starText ?? underscoreText;
      parent.append(node);
    }
  }
  if (end < text.length) parent.append(text.slice(end));
}

export function renderJobDraft(container, text, sources = []) {
  container.replaceChildren();
  let list;
  let code;
  let codeCopy;
  let paragraph;
  function append(tag, value, parent = container) {
    const node = document.createElement(tag);
    appendInline(node, value, sources);
    parent.append(node);
    return node;
  }
  const lines = text.split(/\r?\n/);
  const cells = line => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^\s*```([^`]*)$/.exec(line);
    if (fence) {
      if (code) {
        codeCopy.hidden = false;
        code = codeCopy = undefined;
      } else {
        const card = document.createElement("section");
        card.className = "ws-code-block";
        const header = document.createElement("div");
        header.className = "ws-code-header";
        const language = document.createElement("span");
        language.textContent = fence[1].trim() || "Text";
        const pre = document.createElement("pre");
        pre.tabIndex = 0;
        pre.setAttribute("aria-label", "Code");
        const copy = document.createElement("button");
        copy.className = "button button-quiet";
        copy.type = "button";
        copy.textContent = "Copy code";
        copy.hidden = true;
        copy.addEventListener("click", async () => {
          copy.textContent = await copyJob(pre.textContent) === "Copied." ? "Copied" : "Select code to copy";
        });
        header.append(language, copy);
        card.append(header, pre);
        container.append(card);
        code = pre;
        codeCopy = copy;
      }
      list = paragraph = undefined;
      continue;
    }
    if (code) {
      code.textContent += line + "\n";
      continue;
    }
    if (line.includes("|") && index + 1 < lines.length) {
      const titles = cells(line);
      const delimiter = cells(lines[index + 1]);
      if (titles.length > 1 && titles.length === delimiter.length && delimiter.every(cell => /^:?-{3,}:?$/.test(cell))) {
        const wrapper = document.createElement("div");
        wrapper.className = "ws-output-table";
        wrapper.tabIndex = 0;
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute("aria-label", "Result table");
        const table = document.createElement("table");
        const head = table.createTHead().insertRow();
        const alignment = delimiter.map(cell => cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "end") : "start");
        titles.forEach((title, column) => {
          const th = append("th", title, head);
          th.scope = "col";
          th.dataset.align = alignment[column];
        });
        const body = table.createTBody();
        index++;
        while (lines[index + 1]?.includes("|") && cells(lines[index + 1]).length === titles.length) {
          const row = body.insertRow();
          cells(lines[++index]).forEach((cell, column) => {
            const td = append("td", cell, row);
            td.dataset.align = alignment[column] === "start" && /^\s*[+-]?[$€£]?\d[\d,.]*%?\s*$/.test(cell) ? "end" : alignment[column];
          });
        }
        wrapper.append(table);
        container.append(wrapper);
        list = paragraph = undefined;
        continue;
      }
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const item = /^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/.exec(line);
    if (item) {
      const tag = item[2] ? "OL" : "UL";
      if (list?.tagName !== tag) list = append(tag, "");
      append("li", item[3], list);
      paragraph = undefined;
    } else {
      list = undefined;
      if (heading) {
        append("h3", heading[1]);
        paragraph = undefined;
      } else if (!line.trim()) {
        paragraph = undefined;
      } else if (paragraph) {
        paragraph.append("\n");
        appendInline(paragraph, line, sources);
      } else {
        paragraph = append("p", line);
      }
    }
  }
}

export function renderConversationAnswer(turn, output, sources) {
  const signature = JSON.stringify([output, sources]);
  if (turn.output === signature) return;
  turn.output = signature;
  const draft = document.createElement("div");
  renderJobDraft(draft, output, sources);
  const oldNodes = [...turn.answer.childNodes];
  const newNodes = [...draft.childNodes];
  let prefix = 0;
  while (prefix < oldNodes.length && prefix < newNodes.length && oldNodes[prefix].isEqualNode(newNodes[prefix])) prefix++;
  const focused = document.activeElement;
  const focusedBlock = oldNodes.findIndex(node => node.contains(focused));
  for (const node of oldNodes.slice(prefix)) node.remove();
  turn.answer.append(...newNodes.slice(prefix));
  if (focusedBlock >= prefix && !focused.isConnected) {
    const block = turn.answer.childNodes[focusedBlock];
    const match = [block, ...(block?.querySelectorAll("a, button, [tabindex]") ?? [])]
      .find(node => node?.isEqualNode(focused));
    turn.answer.tabIndex = -1;
    (match || turn.answer).focus({ preventScroll: true });
  }
}
