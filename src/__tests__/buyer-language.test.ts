import {expect,it} from "vitest";
import {chromium,webkit} from "playwright";
import {createDeliveryServer} from "../dashboard/service-delivery.js";

async function listener(){
  const server=createDeliveryServer("https://buyer.example.invalid");
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const base="http://127.0.0.1:"+(server.address() as {port:number}).port;
  return {base,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}

it("serves private language controls on both existing buyer routes",async()=>{
  const {base,close}=await listener();
  try{
    for(const path of ["/download","/order"]){
      const response=await fetch(base+path),html=await response.text();
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'nonce-");
      expect(html).toContain('id="buyer-language"');
      expect(html).toContain("location.hash.slice(1)");
    }
  }finally{await close();}
});

it.runIf(process.env.MAKO_BROWSER==="1")("switches buyer languages while retaining the private fragment and pending correction",async()=>{
  const {base,close}=await listener();
  try{
    for(const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{
        const page=await browser.newPage({locale:"es-ES"});
        const token="private-test-token";
        const calls:{path:string;body:Record<string,unknown>}[]=[];
        let accepted=false,open=false,fail=false;
        await page.route("**/order/**",async route=>{
          const req=route.request(),path=new URL(req.url()).pathname;
          calls.push({path,body:req.postDataJSON()});
          if(fail)return route.fulfill({status:404,body:"Unavailable"});
          if(path==="/order/accept")accepted=true;
          if(path==="/order/correction")open=true;
          return route.fulfill({json:path==="/order/status"?{service:"CSV cleanup",payment:"settled",
            processing:"verified",availability:"available",correction:open?"requested":"none",
            acceptance:accepted?"accepted":"pending",support:open?"open":"no open request",version:1}:{ok:true}});
        });
        await page.route("**/download",async route=>{
          if(route.request().method()==="GET")return route.continue();
          const req=route.request();calls.push({path:"/download",body:req.postDataJSON()});
          return route.fulfill({status:200,headers:{"Content-Disposition":'attachment; filename="test.csv"'},body:"a,b"});
        });
        await page.goto(base+"/download#"+token);
        await expect.poll(()=>page.locator("h1").innerText()).toBe("Tu pedido");
        expect(await page.locator("#details").innerText()).toContain("Pagado");
        await page.locator("#message").fill("Please check the columns");
        for(const [locale,title] of [["fr","Votre commande"],["pt","O seu pedido"],["en","Your order"]] as const){
          await page.selectOption("#buyer-language",locale);
          expect(await page.locator("h1").innerText()).toBe(title);
          expect(await page.locator("#message").inputValue()).toBe("Please check the columns");
          expect(page.url()).toBe(base+"/download#"+token);
        }
        const download=page.waitForEvent("download");
        await page.getByRole("button",{name:"Download file"}).click();
        expect((await download).suggestedFilename()).toBe("test.csv");
        await page.getByRole("button",{name:"Accept delivery"}).click();
        await expect.poll(()=>page.locator("#notice").innerText()).toBe("Delivery acceptance recorded.");
        await page.getByRole("button",{name:"Submit request"}).click();
        await expect.poll(()=>page.locator("#notice").innerText()).toBe("Correction request received.");
        await page.selectOption("#buyer-language","fr");
        expect(await page.locator("#notice").innerText()).toBe("Demande de correction reçue.");
        expect(calls.every(c=>c.body.token===token)).toBe(true);
        expect(calls.some(c=>c.path==="/order/correction" && c.body.message==="Please check the columns")).toBe(true);
        fail=true;
        await page.goto(base+"/order#"+token);
        await expect.poll(()=>page.locator("#notice").innerText()).toContain("no está disponible");
      }finally{await browser.close();}
    }
  }finally{await close();}
},120000);

it.runIf(process.env.MAKO_BROWSER==="1")("renders translated milestone actions using the existing stage endpoints",async()=>{
  const {base,close}=await listener();
  try{
    for(const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{
        const page=await browser.newPage({locale:"fr-FR"});
        const calls:{path:string;body:Record<string,unknown>}[]=[];
        let correction=false;
        await page.route("**/*",async route=>{
          const req=route.request(),path=new URL(req.url()).pathname;
          if(req.method()==="GET")return route.continue();
          calls.push({path,body:req.postDataJSON()});
          if(path==="/order/status")return route.fulfill({json:{service:"CSV cleanup",payment:"outstanding",
            processing:"verified",availability:"pending",correction:"none",acceptance:"pending",support:"no open request",hasMilestones:true,version:1}});
          if(path==="/order-status")return route.fulfill({json:{currency:"AUD",totalCents:3000,outstandingCents:2000,
            stages:[{ordinal:0,label:"First export",amountCents:1000,outstandingCents:0,paid:true,released:true,eligible:true,filename:"first.csv",correctionPending:correction},
              {ordinal:1,label:"Final export",amountCents:2000,outstandingCents:2000,paid:false,released:false,eligible:false,filename:"final.csv"}]}});
          if(path==="/correction"){correction=true;return route.fulfill({json:{ok:true}});}
          if(path==="/download")return route.fulfill({headers:{"Content-Disposition":'attachment; filename="first.csv"'},body:"a,b"});
          return route.fulfill({status:404});
        });
        await page.goto(base+"/download#stage-token");
        await expect.poll(()=>page.locator("#milestones article").count()).toBe(2);
        expect(await page.getByRole("button",{name:"Télécharger l’étape"}).nth(1).isDisabled()).toBe(true);
        await page.locator("#milestones textarea").fill("Check first row");
        await page.selectOption("#buyer-language","pt");
        expect(await page.locator("#milestones textarea").inputValue()).toBe("Check first row");
        const download=page.waitForEvent("download");
        await page.getByRole("button",{name:"Descarregar etapa"}).first().click();
        expect((await download).suggestedFilename()).toBe("first.csv");
        await page.getByRole("button",{name:"Pedir correção"}).click();
        await expect.poll(()=>page.locator("#notice").innerText()).toBe("Correção pedida.");
        expect(calls.some(c=>c.path==="/download" && c.body.ordinal===0)).toBe(true);
        expect(calls.some(c=>c.path==="/correction" && c.body.ordinal===0 && c.body.evidence==="Check first row")).toBe(true);
        expect(calls.every(c=>c.body.token==="stage-token")).toBe(true);
        expect(page.url()).toBe(base+"/download#stage-token");
      }finally{await browser.close();}
    }
  }finally{await close();}
},120000);
