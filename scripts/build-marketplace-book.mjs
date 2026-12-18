// Local only. Run with node --import tsx scripts/build-marketplace-book.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { privateRead,privateWrite } from "../src/inference/chatgpt-session.ts";
import { media } from "../src/commerce/products/media.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "artifacts/marketplace-book");
const font = await readFile(join(root, "src/dashboard/public/fonts/InstrumentSans-latin.woff2"), "base64");
const title = "Australian Wildlife";
const subtitle = "A Colouring Book";
const prompts = [
  "Give the sunbeams three shades of yellow.",
  "Can you make the stars look hotter than the sun?",
  "Colour one side like sunrise and the other like sunset.",
  "Draw a pair of sunglasses over my eyes.",
  "Try orange rays against a bright blue sky.",
  "Add tiny bubbles between the waves.",
  "Make a pattern with two colours of sea foam.",
  "Draw a little boat on the water.",
  "Use the darkest blue for the deepest water.",
  "Can you hide a fish in the waves?",
  "Leave a little snow on the peaks.",
  "Draw a flag on the tallest mountain.",
  "Try a different shade of green on each slope.",
  "Add a winding path up the mountain.",
  "Draw a flock of birds above the peaks.",
  "Make the moon glow with a ring of yellow.",
  "Join three stars to make a triangle.",
  "Draw a shooting star with a long tail.",
  "Try purple for the sky and gold for the stars.",
  "Count the stars as you colour them.",
  "Draw tiny veins on each gum leaf.",
  "Add a ladybird to the biggest leaf.",
  "Mix yellow and blue to make your own leaf colour.",
  "Try one fresh green leaf and one dry brown leaf.",
  "Draw drops of rain on the leaves.",
  "Add little clouds at the ends of the rainbow.",
  "Invent a rainbow with your favourite colours.",
  "Try a stripy rainbow and a spotty sky.",
  "Make the inner arch lighter than the outer one.",
  "Draw another band inside the rainbow.",
  "Add a tiny house on the hills.",
  "Try a pink sky over purple hills.",
  "Draw tufts of grass across the nearest hill.",
  "Turn the hillside into a patchwork quilt.",
  "Make one hill sunny and one shady.",
  "Draw petals around the little flower heads.",
  "Hide a tiny snail in the garden.",
  "Give every flower a different centre.",
  "Add a butterfly between the plants.",
  "Fill the garden with all your favourite colours.",
];
// A seller can author their own creative challenges before approving an edition.
if (process.argv.includes("--prepare-edition")) {
  if (privateRead("wildlife-prompts.json") === undefined)
    privateWrite("wildlife-prompts.json", JSON.stringify(prompts,null,2)+"\n");
  console.log("Edit wildlife-prompts.json in your private fleet folder. Run again with --seller-edition to render.");
  process.exit(0);
}
if (process.argv.includes("--seller-edition")) {
  const authored = JSON.parse(privateRead("wildlife-prompts.json") ?? "null");
  assert(Array.isArray(authored) && authored.length === prompts.length &&
    authored.every(p=>typeof p==="string" && p.trim().length>=4 && p.length<=55 &&
      /^[\p{L}\p{N} .,!?'-]+$/u.test(p)) &&
    new Set(authored.map(p=>p.trim().toLowerCase())).size===prompts.length &&
    authored.some((p,i)=>p.trim()!==prompts[i]), "Use 40 distinct, short, plain-text challenges, including your own original work.");
  prompts.splice(0,prompts.length,...authored.map(p=>p.trim()));
}
const pages = 2 + 2 * prompts.length;
const spine = pages * 0.002252;
const width = 17.25 + spine;
const common = `
@font-face{font-family:Book;src:url(data:font/woff2;base64,${font})}
*{box-sizing:border-box}body,h1,h2,p{margin:0}body{font:20px Book;text-align:center;color:black}
b{display:block;text-transform:uppercase;letter-spacing:.18em;font-size:16px}
h1{font-size:92px;line-height:.89;letter-spacing:-.045em}h2{font-size:36px;letter-spacing:-.03em}
section{break-after:page;display:flex;align-items:center;justify-content:center;flex-direction:column}
section:last-child{break-after:auto}svg{display:block}
`;
const colours = { ink:"#163f3b", cream:"#fff5d7", orange:"#fc8654", mint:"#6ac9ae" };
const { ink, cream, orange, mint } = colours;
const browser = await chromium.launch();
await mkdir(output, { recursive:true });
const temp = await mkdtemp(join(output, ".build-"));
try {
  const page = await browser.newPage({offline:true});
  await page.setContent(media.find(item => item.id === "colouring").build("Everyone").content);
  // Discard personalised front matter. Only the original line art and captions are used.
  const drawings = await page.locator("section:has(h2)").evaluateAll(nodes => nodes.map(node => ({
    caption:node.querySelector("h2").textContent,
    svg:node.querySelector("svg").outerHTML.replaceAll("#162636", "black"),
  })));
  assert.equal(drawings.length, 40);
  assert.equal(new Set(drawings.map(x => x.svg)).size, prompts.length);
  assert.equal(new Set(drawings.map(x => x.caption)).size, prompts.length);
  const koala = await page.locator("section:first-of-type svg").evaluate(node => {
    const g = node.querySelector("g");
    g.setAttribute("fill", "#98b9b9");
    g.querySelectorAll("circle").forEach(c => {
      if (c.getAttribute("r") === "42") c.setAttribute("fill", "#98b9b9");
      if (c.getAttribute("r") === "27") c.setAttribute("fill", "#ffb093");
    });
    g.querySelector("ellipse").setAttribute("fill","#162636");
    return node.outerHTML;
  });
  async function render(css, body) {
    await page.setContent(`<!doctype html><html lang="en"><title>${title}</title><style>${common}${css}</style><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => [...document.fonts].every(f => f.status==="loaded") &&
      [...document.querySelectorAll("section")].every(s=>s.scrollHeight<=s.clientHeight && s.scrollWidth<=s.clientWidth)));
  }
  const sha256 = {};
  async function save(name, data) {
    await writeFile(join(temp,name),data);
    sha256[name] = createHash("sha256").update(data).digest("hex");
  }
  async function pdf(name, count, w, h) {
    const bytes = await page.pdf({preferCSSPageSize:true,printBackground:true,tagged:false});
    // Chromium emits uncompressed page dictionaries and rounds sizes to device pixels.
    const raw = bytes.toString("latin1");
    const boxes = [...raw.matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
    assert.equal(boxes.length,count,name);
    if (name==="kdp-cover.pdf") {
      // Print slightly past the outer bleed, then trim Chromium's pixel rounding.
      // PDF delimiters need no space. Preserve the original xref offsets.
      const [box] = boxes;
      assert(+box[1] >= w*72 && +box[2] >= h*72);
      const exact = `/MediaBox[0 0 ${(w*72).toFixed(6)} ${h*72}]`;
      assert(exact.length <= box[0].length);
      bytes.write(exact.padEnd(box[0].length), box.index, "ascii");
    }
    assert(boxes.every(([,x,y])=>Math.abs(Number(x)-w*72)<1.1 && Math.abs(Number(y)-h*72)<1.1));
    assert(raw.includes("/FontFile") || raw.includes("/CharProcs"));
    assert(!raw.includes("file:///"));
    if (name==="etsy.pdf") assert(bytes.length<20_000_000);
    // Remove volatile timestamps without shifting PDF cross-reference offsets.
    for (const match of raw.matchAll(/\/(?:CreationDate|ModDate) \(D:\d{14}[^)]*\)/g)) {
      bytes.fill(32, match.index, match.index + match[0].length);
    }
    await save(name, bytes);
  }
  const intro = `<section><b>${subtitle}</b><h1 style="margin:40px 0">Australian<br>Wildlife</h1>
    ${drawings[0].svg.replace('viewBox="0 0 480 600"', 'style="width:3.3in" viewBox="0 0 480 600"')}
    <p style="margin:50px 0 16px">This book belongs to</p><div style="border-bottom:2px solid;width:4in;height:46px"></div></section>
    <section><b>Before you begin</b><h2 style="margin:30px 0">Find your wild colours</h2>
    <p>Meet five friends in eight different places.<br>Each time a face comes back, try a new colour.<br>What would a koala look like in moonlight?</p>
    <div style="margin:55px 0;display:flex;gap:22px">${[0,6,12].map(n=>drawings[n].svg.replace("<svg",'<svg style="width:1.9in"')).join("")}</div>
    <p>Test your pencils in the circles below.<br>Slide a spare sheet behind your picture if you use pens.</p>
    <div style="display:flex;gap:20px;margin-top:45px">${'<div style="width:72px;height:72px;border:2px solid;border-radius:50%"></div>'.repeat(6)}</div></section>`;
  const sheet = (i) => `<section class="sheet"><b>Picture ${String(i+1).padStart(2,"0")} / 40</b>
    <h2>${drawings[i].caption}</h2>${drawings[i].svg}<p>${prompts[i]}</p></section>`;
  const sheetCSS = ".sheet{width:8.25in;height:10.98in;gap:.1in}.sheet svg{width:6.6in}.sheet h2{margin-bottom:.06in}";
  for (const print of [true,false]) {
    const size = print ? "8.5in 11in" : "A4";
    await render(`@page{margin:0;size:${size}}${sheetCSS}section,section.sheet{width:100%;height:${print?"10.98in":"296mm"}}`,
      intro + drawings.map((_,i)=>sheet(i)+(print?"<section></section>":"")).join(""));
    if (print) await pdf("kdp-interior.pdf",pages,8.5,11);
    else await pdf("etsy.pdf",42,210/25.4,297/25.4);
  }

  const burst = '<svg viewBox="0 0 100 100" width="80"><path fill="#fff5d7" d="M50 0Q52 48 100 50Q52 52 50 100Q48 52 0 50Q48 48 50 0"/></svg>';
  await render(`@page{size:${width + 0.012}in 11.25in;margin:0}
    body{background:${ink};color:${cream};display:flex;justify-content:space-between;padding:0 .125in}
    section{width:8.5in;height:11.23in;break-after:auto}h1{font-size:138px;color:${cream};margin:28px 0}
    h2{font-size:54px;line-height:1.02}b{font-size:22px;color:${mint}}p{font-size:25px;line-height:1.4}
    .sun{display:grid;place-items:center;background:${orange};width:490px;height:490px;border-radius:50%}
    .sun svg{width:440px}.art{display:flex;align-items:center;gap:28px;margin:36px 0}
    .samples{display:flex;gap:20px;margin:45px 0}.samples svg{width:190px}
    `,`<section style="padding-bottom:1.45in"><b>40 pictures to colour</b>
    <h2 style="margin-top:35px">What colour is<br>a moonlit koala?</h2>
    <div class="samples">${[3,14,16].map(i=>drawings[i].svg).join("")}</div>
    <p>Take a koala, kangaroo, wombat, platypus and<br>cockatoo through eight playful settings. Try a new<br>colour or add your own details with a little drawing<br>challenge on every picture.</p>
    <p style="margin-top:32px;color:${mint}">Each picture has a blank back.</p></section>
    <section><h1>Australian<br>Wildlife</h1><b>${subtitle}</b>
    <div class="art">${burst}<div class="sun">${koala}</div>${burst}</div>
    <p>Five familiar faces &nbsp; · &nbsp; Eight adventures</p></section>`);
  await pdf("kdp-cover.pdf",1,width,11.25);
  await page.setViewportSize({width:2700,height:2160});
  await render(`${sheetCSS}body{background:${mint};overflow:hidden;color:${ink}}
    header{font-size:170px;font-weight:bold;letter-spacing:-.05em;padding:135px 0 22px}
    b{font-size:52px}main{display:flex;justify-content:center;margin-top:200px}
    section{color:black;background:white;box-shadow:0 36px 65px #15363344;flex-shrink:0}
    section b{font-size:16px}section:first-child{transform:rotate(-9deg)}section:last-child{transform:rotate(9deg)}
    section:nth-child(2){transform:scale(1.13);z-index:1}
    footer{margin-top:210px;font-size:68px;font-weight:bold}
  `,`<header>${title}</header><b>40 colouring pictures</b><main>${sheet(14)}${sheet(15)}${sheet(6)}</main>
    <footer>A4 printable PDF &nbsp; · &nbsp; Digital download</footer>`);
  await save("preview.jpg",await page.screenshot({type:"jpeg",quality:94}));
  const summary = "Colour a koala in moonlight, give a kangaroo a rainbow sky or take a platypus to the mountains. Five animal portraits repeat across eight settings, each with a different drawing or colouring prompt.";
  const listing = {
    etsy:{
      title:"Australian Wildlife Colouring Book for Kids, 40 Printable Animal Pictures, A4 PDF",
      description:summary+"\n\nOne 42-page A4 PDF with a title page, pencil test page and 40 black and white pictures. Print single-sided at home. Digital download only. No physical book will be sent.\n\nThe text and illustrations were generated using AI and vector drawing code.",
      tags:["australian animals","colouring pages","koala printable","kangaroo art","wombat","platypus","cockatoo","kids activity","animal colouring","printable pdf","rainy day activity","a4 colouring","wildlife art"],
    },
    kdp:{
      title,subtitle,description:summary+" The 40 pictures have blank backs. A pencil test page lets you try out colours before you start.",
      keywords:["koala","kangaroo","wombat","platypus","cockatoo","kids drawing prompts","nature pencil activities"],
      pages,trimInches:[8.5,11],spineInches:spine,coverInches:[width,11.25],interiorBleed:false,
      paper:"White",ink:"Black and white",aiGenerated:["text","cover images","interior images"],
    },
    sha256,
  };
  await writeFile(join(temp,"listing.json"),JSON.stringify(listing,null,2)+"\n");
  await writeFile(join(temp,"review.md"),`# Private edition review

No publication or pricing authority. Confirm seller identity, rights, author credit, territories, tax details, costs and price before release. Credits and ISBN have deliberately been left out of this unsigned proof. Check all artwork, prompts and the five recurring portraits for quality and suitability.

## Paperback

Upload kdp-interior.pdf and kdp-cover.pdf only through the [KDP Bookshelf workflow](https://kdp.amazon.com/en_US/help/topic/GHKDSCW2KQ3K4UU4). The builder has no verified automated submission channel. Use the title and subtitle in listing.json. Declare AI-generated text and images including the cover and interior per [KDP content guidelines](https://kdp.amazon.com/en_US/help/topic/G200644110).

Choose black ink on white paper, 8.5 × 11 in, no interior bleed, ${pages} pages. Check [trim and margins](https://kdp.amazon.com/en_US/help/topic/GVBQ3CMEQW3W2VL6). The [wrap](https://kdp.amazon.com/en_US/help/topic/G201953020) includes 0.125 in outer bleed, a ${spine.toFixed(6)} in spine without lettering and clear room for KDP’s barcode. Confirm dimensions against the official template and check the Print Previewer, page order, blank backs, colours and barcode placement before submitting. No physical proof has been reviewed.

## Digital download

Only etsy.pdf goes to the buyer. preview.jpg shows three actual sheets. Test print on A4. Confirm that the seller's creative contribution qualifies under [Etsy Creativity Standards](https://www.etsy.com/legal/creativity) and [AI rules](https://www.etsy.com/hk-en/seller-handbook/article/1522733284810). Etsy prohibits bot-generated listings without human involvement. The seller must direct the design, review and prepare their own listing and retain explicit AI disclosure. If eligibility is unclear, keep private.
`);
  // Publish the manifest last so consumers can reject a partial refresh by digest.
  for (const name of [...Object.keys(sha256),"review.md","listing.json"]) {
    await rename(join(temp,name),join(output,name));
  }
  console.log(output);
} finally {
  await browser.close();
  await rm(temp,{recursive:true,force:true});
}
