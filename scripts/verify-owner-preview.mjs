import { chromium, webkit } from "playwright";
import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";

const origin = process.env.LIBRARY_ORIGIN || "http://127.0.0.1:4274";
const root = "artifacts/design-system-verification";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: {width: 1280, height: 1100} });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    let capturing = false;
    page.on("console", m => {
      if (m.type() !== "error") return;
      // Playwright's WebKit screenshot helper injects a temporary stylesheet.
      if (capturing && engine === webkit && m.text().startsWith("Refused to apply a stylesheet")) {
        console.log("WebKit screenshot style blocked by CSP");
        return;
      }
      errors.push(m.text());
    });
    const button = name => page.getByRole("button", {name, exact:true});
    const captures = [];
    for (const reference of [true,false]) {
      if (reference) {
        await page.goto(new URL("../design-reference/library/index.html",import.meta.url).href);
        await button("Owner checkout").click();
      } else {
        await page.goto(origin+"/settings");
        await page.getByRole("link",{name:"Open checkout demo"}).click();
        await page.route("**/api/**",route=>{errors.push(route.request().url());return route.abort()});
      }
      await button("Next card").waitFor();
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(800);
      const wallet = page.locator(".owner-checkout");
      console.log("Rendered wallet",await wallet.boundingBox());
      await wallet.evaluate(node=>{
        document.body.style.backgroundColor = "#0d0f13";
        const scene = document.getElementById("workspace-background");
        if (scene) scene.hidden = true;
        Object.assign(node.style,{position:"fixed",top:"0",left:"0",width:`${node.clientWidth}px`,zIndex:"100"});
      });
      capturing = true;
      captures.push(await wallet.screenshot({
        caret: "initial",
        path:`${root}/wallet-${engine.name()}-${reference?"reference":"app"}.png`
      }));
      capturing = false;
      await wallet.evaluate(node=>{
        document.body.style.removeProperty("background-color");
        const scene = document.getElementById("workspace-background");
        if (scene) scene.hidden = false;
        node.removeAttribute("style");
      });
    }
    const diff = await page.evaluate(async images => {
      const pixels = await Promise.all(images.map(async source => {
        const img = new Image();
        img.src = "data:image/png;base64,"+source;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img,0,0);
        return {width:img.width,height:img.height,data:ctx.getImageData(0,0,img.width,img.height).data};
      }));
      const [a,b] = pixels;
      let changed=0;
      for(let i=0;i<a.data.length;i+=4) if(a.data.slice(i,i+4).some((c,j)=>c!==b.data[i+j])) changed++;
      return {dimensions:pixels.map(p=>[p.width,p.height]),changed};
    },captures.map(c=>c.toString("base64")));
    console.log(engine.name(),diff);
    await writeFile(`${root}/wallet-${engine.name()}.json`,JSON.stringify(diff));
    assert.deepEqual(...diff.dimensions);
    assert.equal(diff.changed,0);
    await button("Mute the chime").click();
    await button("Next card").click();
    const card = page.getByRole("button",{name:/^Pay with .*8210$/});
    await card.click();
    await button("Accept").click();
    for(const stage of ["processing","printing","complete"]) await page.locator(`[data-stage=${stage}]`).waitFor();
    assert.match(await page.locator(".printer-paper").innerText(),/8210/);
    capturing = true;
    await page.screenshot({caret:"initial",path:`${root}/receipt-${engine.name()}.png`});
    capturing = false;
    await button("Home").click();
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.setViewportSize({width:320,height:480});
    await button("Next card").waitFor();
    await page.getByRole("button",{name:/^Pay with /}).click();
    await button("Accept").click();
    await page.locator("[data-stage=complete]").waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}
