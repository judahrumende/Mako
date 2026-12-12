import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { checkoutStyles } from "./checkout-styles.mjs";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const root = "../../src/dashboard/public/";
const read = (path) => readFileSync(path, "utf8");
const data = (path, type) =>
  "data:" + type + ";base64," + readFileSync(root + path).toString("base64");
const assets = read(root + "design-system/styles/assets.css");
const react = await build({
  absWorkingDir: process.cwd(),
  entryPoints: ["react/mount.tsx"],
  tsconfig: "react/checkout/tsconfig.json",
  bundle: true,
  format: "iife",
  globalName: "composerUI",
  jsx: "automatic",
  write: false,
  outdir: "inline",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
const js = react.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = [
  await checkoutStyles(),
  react.outputFiles.find((file) => file.path.endsWith(".css")).text,
  read(root + "design-system/styles/tokens.css"),
  assets.replace(
    /url\("\.\.\/(assets\/[^"]+)"\)/g,
    (_, path) =>
      "url(" +
      data(
        "design-system/" + path,
        path.endsWith("woff2") ? "font/woff2" : "image/png",
      ) +
      ")",
  ),
  read(root + "workspace-theme.css").replace(/^@import.*$/gm, ""),
  read(root + "workspace-library.css"),
  read("gallery.css"),
].join("\n");
const icons = [...assets.matchAll(/\.ph\.ph-([\w-]+)::before/g)].map(
  (match) => match[1],
);
const result = await build({
  absWorkingDir: process.cwd(),
  entryPoints: ["gallery.js"],
  write: false,
  bundle: true,
  format: "iife",
  define: { ICON_NAMES: JSON.stringify(icons) },
});
const logo = data("favicon.svg", "image/svg+xml");
writeFileSync(
  "index.html",
  `<!doctype html>
<html lang="en" class="ac-scope" data-theme="dark"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Archipelago · Component library</title><link rel="icon" href="${logo}">
<style>${css}</style>
<header><div class="brand"><img width="34" height="34" alt="" src="${logo}">Archipelago <b>/</b> <span>Design system</span></div><div id="theme"></div></header>
<main><div class="title"><div><h1>Component library</h1><div class="subtitle"><span id="count" aria-live="polite"></span> · Demo data · Use the copy icon for code and guidance</div></div>
<label class="search"><i aria-hidden="true" class="ph ph-magnifying-glass"></i><input id="search" type="search" placeholder="Search this section" aria-label="Search this section"></label></div>
<nav id="tabs" aria-label="Categories"></nav><div id="grid"></div></main>
<script>${js}</script><script>${result.outputFiles[0].text}</script></html>`,
);
