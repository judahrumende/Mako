import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,webkit} from "playwright";

const home=mkdtempSync(join(tmpdir(),"mako-scoreboard-browser-"));
process.env.ARCHIPELAGO_HOME=home;
delete process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN;
const {createDashboardServer}=await import("../src/dashboard/server.ts");
const server=createDashboardServer();
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
try{
  for(const [name,engine] of Object.entries({chromium,webkit})){
    const browser=await engine.launch();
    try{
      for(const width of [390,1280])for(const theme of ["light","dark"]){
        const page=await browser.newPage({viewport:{width,height:900},reducedMotion:"reduce"});
        const errors=[];
        page.on("pageerror",e=>errors.push(String(e)));
        await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        await page.goto(origin+"/settings?theme="+theme+"#commercial");
        const summary=page.getByText("Portfolio financial scoreboard",{exact:true});
        await summary.waitFor({timeout:10000});
        await summary.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("heading",{name:"USD bank evidence"}).waitFor();
        if(!await page.getByText("Bank balance unknown.",{exact:true}).isVisible())throw Error("Missing unknown bank state");
        await page.getByText("Record a USD bank statement",{exact:true}).click();
        if(!await page.getByRole("button",{name:"Record statement reconciliation"}).isVisible())throw Error("Missing reconciliation form");
        if(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth))throw Error("Horizontal overflow");
        if(errors.length)throw Error(errors.join("\n"));
        await page.close();
        console.log(name,width,theme,"passed");
      }
    }finally{await browser.close();}
  }
}finally{
  await new Promise(r=>server.close(r));
  rmSync(home,{recursive:true,force:true});
}
