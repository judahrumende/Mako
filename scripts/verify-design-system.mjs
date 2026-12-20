import { chromium, webkit } from "playwright";
import { writeFile, mkdir } from "node:fs/promises";

const phase = process.argv[2] || "after";
const theme = phase === "light" ? "light" : "dark";
const root = `artifacts/design-system-verification/${phase}`;
const origin = process.env.LIBRARY_ORIGIN || "http://127.0.0.1:4174";
const routes = ["/", "/workspace", "/agents", "/agents/new", "/agents/new/chief-of-staff", "/chief", "/jobs", "/jobs/new", "/jobs/walkthrough", "/jobs?orders=1", "/jobs/practice", "/jobs/sales", "/finance", "/finance?tab=checkout", "/settings", "/inbox", "/help", "/classic", "/sandbox-checkout"];
for (const engine of phase === "before" ? [chromium] : [chromium, webkit]) {
  const browser = await engine.launch();
  const dir = `${root}/${engine.name()}`;
  await mkdir(dir, {recursive:true});
  const results = [];
  try {
    for (const route of routes) {
      const p = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:"reduce",hasTouch:theme==="light"});
      await p.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
      p.on("pageerror", e => results.push({route,error:e.message}));
      await p.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
      const response = await p.goto(origin+route);
      if (!response.ok()) throw new Error(`${route}: ${response.status()}`);
      await p.evaluate(()=>document.fonts.ready);
      await p.waitForTimeout(300);
      for (const width of phase === "before" ? [1440,390] : [1440,1920,1280,1024,768,430,390,375,320]) {
        await p.setViewportSize({width,height:width===320 ? 480 : 900});
        await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        const observation = await p.evaluate(()=>{
          const button = document.querySelector("main .button,main button");
          const style = button && getComputedStyle(button);
          const controls = [...document.querySelectorAll("button,a[href],input,textarea,select,summary,[role=tab]")]
            .filter(node => node.getClientRects().length)
            .map(node => [node.id || node.name || node.tagName, node.getAttribute("aria-label") || node.labels?.[0]?.innerText || node.innerText || node.title, node.matches(":disabled,[aria-disabled=true]")]);
          return {theme:document.documentElement.dataset.theme,controls,overflow:document.documentElement.scrollWidth-innerWidth,heading:document.querySelector("h1")?.textContent,
            button:style && [style.font, style.backgroundColor,style.borderRadius,style.boxShadow,style.height]};
        });
        results.push({route,width,...observation});
        if ([1440,390].includes(width)) await p.screenshot({path:`${dir}/${route.slice(1).replace(/\W/g,"-")||"home"}-${width}.png`});
      }
      await p.close();
    }
    await writeFile(`${dir}/geometry.json`, JSON.stringify(results,null,2));
    const errors = results.filter(r=>r.error||r.overflow>0);
    console.log(engine.name(),errors.map(r=>[r.route,r.width,r.error||r.overflow]));
    if(errors.length) process.exitCode=1;
  } finally { await browser.close(); }
}
