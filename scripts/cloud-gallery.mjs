import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [baseline, migrated] = process.argv.slice(2);
const root = "artifacts/cloud";
const pairs = [];
for (const file of await readdir(join(root, "chromium/before"))) {
  if (!file.endsWith(".jpg")) continue;
  pairs.push({ name: file.slice(0, -4), path: `chromium/PHASE/${file}` });
}
const original = new Set(await readdir(baseline));
for (const file of await readdir(migrated)) {
  if (!original.has(file) || !file.endsWith(".png")) continue;
  for (const [phase, dir] of [["before", baseline], ["after", migrated]]) {
    await mkdir(join(root, "flows", phase), { recursive: true });
    await copyFile(join(dir, file), join(root, "flows", phase, file));
  }
  pairs.push({ name: file.slice(0, -4), path: `flows/PHASE/${file}` });
}
const sections = pairs.map(({name, path}) => {
  const title = name.replaceAll("-", " ");
  const images = ["before", "after"].map(phase => {
    const url = path.replace("PHASE", phase);
    return `<figure><figcaption>${phase}</figcaption><a href="${url}"><img loading="lazy" src="${url}" alt="${title} ${phase}"></a></figure>`;
  });
  return `<section id="${name}"><h2>${title}</h2><div>${images.join("")}</div></section>`;
});
await writeFile(join(root, "index.html"), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Archipelago · Cloud UI comparison</title>
<style>
body{background:#101516;color:#f8faf9;font:16px system-ui;margin:3vw}
h1,h2{letter-spacing:-.03em}h2,figcaption{text-transform:capitalize}
section{padding:1rem 0;border-top:1px solid #fff3}
div{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2vw}
figure{margin:0}figcaption,p{color:#c3d0ce;margin:0 0 1rem}
img{display:block;width:100%;height:auto;max-height:85vh;object-fit:contain;object-position:top;border-radius:12px}
input{font:inherit;padding:.7rem 1rem;border-radius:12px;border:0;margin-bottom:2rem}
@media(max-width:680px){div{grid-template-columns:1fr}}
</style>
<h1>Archipelago · Cloud UI</h1>
<p>${pairs.length} comparisons from disposable dashboard runs. Select an image for full resolution.</p>
<input type="search" aria-label="Filter screens" placeholder="Filter screens">
${sections.join("\n")}
<script>document.querySelector("input").oninput = event => {
  for (const section of document.querySelectorAll("section")) section.hidden =
    !section.querySelector("h2").textContent.includes(event.target.value.toLowerCase().trim());
}</script></html>`);
console.log(`${pairs.length} pairs in ${root}/index.html`);
