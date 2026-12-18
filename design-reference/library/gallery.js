import * as ui from "../../src/dashboard/public/workspace-library.js";
import { el } from "../../src/dashboard/public/workspace-ui.js";
import { examples } from "./examples.js";

const $ = (id) => document.getElementById(id);
const query = $("search"),
  grid = $("grid"),
  nav = $("tabs");
const media = matchMedia("(prefers-color-scheme: dark)");
const categories = ["Overview", "Controls", "Work", "Data", "Feedback", "Owner checkout", "Foundations"];
const slug = name => name.toLowerCase().replaceAll(" ", "-");
const currentCategory = () => categories.find(name => location.hash === "#" + slug(name)) ?? "Overview";
let preference = "Dark", category = currentCategory();
function theme(p) {
  preference = p;
  document.documentElement.dataset.theme =
    p === "System" ? (media.matches ? "dark" : "light") : p.toLowerCase();
  if (category === "Foundations") render();
}
media.onchange = () => theme(preference);
$("theme").append(
  ui.segments("Preview theme", ["Dark", "Light", "System"], preference, theme),
);
function copyButton(text) {
  return ui.action(
    "Copy",
    async (e) => {
      const button = e.currentTarget;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = "Copied";
      } catch {
        const box = el("textarea", "ar-input");
        box.readOnly = true;
        box.value = text;
        button.replaceWith(box);
        box.select();
      }
    },
    "secondary",
    "copy",
  );
}
function source([group, name, description, make]) {
  const react = make.toString().includes("composerUI.mount");
  const code = react
    ? {
        "Owner checkout":
          'import { ContactlessPaymentShowcase } from "./react/checkout/Showcase";\n\n<ContactlessPaymentShowcase />',
        Composer:
          'import { Composer } from "./react/Composer";\n\n<Composer onSend={({ text, model, configuration }) => console.log(model.label, configuration)} />',
        "Hold to delete":
          'import { DeleteAction } from "./react/DeleteAction";\nimport "./react/composer.css";\n\n<DeleteAction />',
        "Tactile button":
          'import { TactileButton } from "./react/Composer";\n\n<TactileButton>Continue →</TactileButton>',
      }[name]
    : 'import * as ui from "/workspace-library.js";\n\nconst render = ' +
      make.toString() +
      ";\n\nconst component = render(ui);";
  ui.dialog(
    name,
    ui.meta(group + " · Demo data"),
    description,
    ui.meta(
      name === "Owner checkout"
        ? "Use react/checkout with its dependencies and @ alias. See README.md for the Tailwind theme."
        : react
          ? "Copy the react folder from design-reference/library. Requires React, Base UI and Tailwind CSS v4."
          : "Load workspace-theme.css, workspace-library.css and cloud.css in the workspace shell.",
    ),
    el("pre", "", code),
    ui.row(
      ui.grow(ui.meta(react ? "React · TSX" : "JavaScript · ES module")),
      copyButton(code),
    ),
  );
}
function foundations() {
  const entries = [];
  for (const [title, roles] of Object.entries({
    Cloud: "chat-glass cloud-panel cloud-ink cloud-dim cloud-mint cloud-field cloud-radius cloud-rim cloud-inner cloud-blur",
    Surfaces:
      "canvas sidebar inspector surface raised hover selected owner edge control",
    Text: "ink body muted quiet accent on-accent focus",
    States: "working success waiting attention failed neutral",
    Series: "0 1 2 3 4",
    Spacing: "space-1 space-2 space-3 space-4 space-5 space-6 space-8 space-10",
    Radius: "r-panel r-control r-composer r-pill",
    Layout: "nav rail reading touch bp-rail bp-nav bp-dock",
    Motion: "fast panel-enter ease spin",
  })) {
    const tokens = roles
      .split(" ")
      .map((role) => (title === "Cloud" ? "--" : title === "Series" ? "--ar-series-" : "--ac-") + role);
    entries.push([
      title + " " + tokens.join(" "),
      ui.card(
        ui.label(title),
        ...tokens.map((key) => {
          const value = getComputedStyle(document.documentElement)
            .getPropertyValue(key)
            .trim();
          const chip = el("span", "swatch");
          if (CSS.supports("color", value)) chip.style.background = value;
          else if (title === "Spacing")
            chip.style.cssText =
              "height:.375rem;background:var(--ac-muted);width:" + value;
          else if (title === "Radius") chip.style.borderRadius = value;
          else chip.hidden = true;
          return ui.row(
            chip,
            ui.grow(el("code", "", key), ui.meta(value)),
            copyButton("var(" + key + ")"),
          );
        }),
      ),
    ]);
  }
  entries.unshift([
    "Typography Geist mono",
    ui.card(
      ui.label("Typography"),
      ui.metric("1,196.00", "Metric · tabular"),
      ui.label("Section heading · 14 / 18"),
      ui.message("Geist · 14 / 23\nPublic activity and owner messages"),
      ui.meta("Metadata · 12 / 16"),
      el("code", "", "SF Mono · 13 / 20"),
    ),
  ]);
  entries.push([
    "Icons Phosphor",
    ui.card(
      ui.label("Phosphor"),
      ...ICON_NAMES.map((name) => ui.row(ui.icon(name), ui.meta(name))),
    ),
  ]);
  return entries;
}
function render() {
  composerUI.clear();
  const term = query.value.trim().toLowerCase();
  grid.replaceChildren();
  const checkout = category === "Owner checkout";
  grid.classList.toggle("single-checkout", checkout);
  const columns = Array.from(
    {
      length: checkout ? 1 : innerWidth >= 1000 ? 3 : innerWidth >= 660 ? 2 : 1,
    },
    () => ui.stack(),
  );
  grid.append(...columns);
  let count = 0;
  function add(node) {
    columns[count++ % columns.length].append(node);
  }
  if (category === "Foundations") {
    for (const [text, card] of foundations())
      if (text.toLowerCase().includes(term)) add(card);
  } else {
    for (const item of examples) {
      const [group, name, description, make] = item;
      if (
        checkout
          ? name !== category
          : category !== "Overview" && group !== category
      )
        continue;
      if (
        ![
          group,
          name,
          description,
          make.toString().replace("composerUI.mount", ""),
        ]
          .join(" ")
          .toLowerCase()
          .includes(term)
      )
        continue;
      const heading = el(
        "div",
        "spec-heading",
        el("h2", "", name === "Owner checkout" ? "Owner checkout · No charge" : name),
        ui.iconButton("copy", "View code for " + name, () => source(item)),
      );
      add(
        el(
          "article",
          make.toString().includes("composerUI.mount") ? "react-demo" : "",
          heading,
          make(ui),
        ),
      );
    }
  }
  if (!count)
    grid.replaceChildren(
      ui.label("No matches in " + category),
      ui.action("Clear search", () => {
        query.value = "";
        render();
        query.focus();
      }),
    );
  $("count").textContent =
    count +
    (category === "Foundations"
      ? " groups"
      : count === 1
        ? " example"
        : " examples");
  for (const node of nav.children)
    node.setAttribute("aria-pressed", String(node.textContent === category));
}
function selectCategory(name) {
  category = name;
  query.value = "";
  render();
}
window.addEventListener("hashchange", () => selectCategory(currentCategory()));
for (const name of categories) {
  nav.append(
    ui.action(
      name,
      () => {
        if (category !== name) history.pushState(null, "", "#" + slug(name));
        selectCategory(name);
      },
      "quiet",
    ),
  );
}
query.oninput = render;
let width = innerWidth;
window.onresize = () => {
  if (width !== innerWidth) {
    const bp = (w) => (w >= 1000 ? 3 : w >= 660 ? 2 : 1);
    if (category !== "Owner checkout" && bp(width) !== bp(innerWidth)) {
      const cards = [...grid.querySelectorAll(":scope > .ar-stack > article")];
      if (cards.length) {
        const old = [...grid.children];
        const ordered = cards.map(
          (_, i) => old[i % old.length].children[Math.floor(i / old.length)],
        );
        const cols = Array.from({ length: bp(innerWidth) }, () => ui.stack());
        ordered.forEach((card, i) => cols[i % cols.length].append(card));
        grid.replaceChildren(...cols);
      } else render();
    }
    width = innerWidth;
  }
};
render();
