import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { fulfilService, verifyService } from "./service-catalog.js";
import { products } from "./products/index.js";
import { editionsFor } from "./product-editions.js";

// Only static art and printable games. No executable content, instruction
// manuals, listing feeds, personal records or buyer-specific work.
export const printableIds = [
  "pet-portraits", "botanical-art", "bedtime", "digital-paper", "stock-art",
  "wall-art", "stickers", "hobby-shirts", "word-search", "reunion-trivia"
];
const hash=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
export function editionTemplate(serviceId:string, edition:number) {
  if(!printableIds.includes(serviceId)||!Number.isSafeInteger(edition)||edition<0)
    throw Error("Unsupported print edition.");
  const sample=editionsFor(serviceId)[edition];
  if(!sample)throw Error("Unknown print edition.");
  const file="etsy-"+serviceId+"-"+edition+".json";
  return {file,sample,guide:products.get(serviceId)!.inputGuide};
}
function artwork(serviceId:string,edition:number){
  const {file,sample}=editionTemplate(serviceId,edition);
  const input:unknown=JSON.parse(privateRead(file)??"null")?.sellerInput;
  if(typeof input!=="string" || !input.trim())throw Error("Enter the original seller design.");
  const delivery=fulfilService(serviceId,input);
  if(!verifyService(serviceId,input,delivery)||
    !["image/svg+xml","text/plain"].includes(delivery.mime)||
    [...editionsFor(serviceId).map(s=>s.input),products.get(serviceId)!.example].some(v=>
      fulfilService(serviceId,v).content===delivery.content))throw Error("Use original seller artwork.");
  const source=hash(delivery.content);
  const dir=join(fleetDirectory(),"etsy-prints",serviceId+"-"+edition,source);
  return {source,dir,sample,delivery};
}
export function printFiles(serviceId:string,edition:number){
  const {source,dir,sample}=artwork(serviceId,edition);
  const pdf=readFileSync(join(dir,"etsy.pdf")),image=readFileSync(join(dir,"preview.jpg"));
  const manifest=JSON.parse(readFileSync(join(dir,"manifest.json"),"utf8"));
  if(manifest.source!==source||manifest.pdf!==hash(pdf)||manifest.image!==hash(image)||
    pdf.length>20_000_000||image.length>20_000_000)throw Error("Check the print edition.");
  return {source,pdf,image,example:{title:sample.title,description:sample.summary}};
}
export async function preparePrint(serviceId:string,edition:number){
  const {file,guide,sample}=editionTemplate(serviceId,edition);
  if(privateRead(file)===undefined){
    privateWrite(file,JSON.stringify({guide,sampleInput:sample.input,sellerInput:""},null,2));
    return {edit:join(fleetDirectory(),file),next:"Enter original sellerInput and repeat prepare."};
  }
  const {chromium}=await import("playwright");
  const {dir,source,delivery}=artwork(serviceId,edition);
  const result={serviceId,edition,dir,format:"Static A4 PDF. Review both files before requesting publication."};
  if(existsSync(join(dir,"manifest.json"))){
    printFiles(serviceId,edition);
    return result;
  }
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({offline:true,javaScriptEnabled:false,viewport:{width:900,height:720},deviceScaleFactor:3});
    const escape=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
    const art=delivery.mime==="image/svg+xml";
    const pages=art?[delivery.content]:delivery.content.split("\f").map(s=>"<pre>"+escape(s.trim())+"</pre>");
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
      @page{size:A4;margin:0}body{margin:0}section{box-sizing:border-box;width:210mm;height:296mm;padding:14mm;break-after:page}
      section:last-child{break-after:auto}svg{display:block;width:100%;height:100%}
      pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:#163f3b;font:16px/1.4 monospace}
    @media screen {
      body{display:grid;place-items:center;overflow:hidden;height:100vh;background:#e1e5dd}
      section{position:absolute;top:50%;left:50%;background:white;box-shadow:0 24px 64px #163f3b33;
        transform:translate(-50%,-50%) rotate(-3deg) scale(.55)}
      section+section{display:none}
    }</style></head><body>${pages.map(s=>"<section>"+s+"</section>").join("")}</body></html>`);
    await page.emulateMedia({media:"print"});
    if(!await page.locator("section").evaluateAll(ss=>ss.every(s=>s.scrollHeight<=s.clientHeight&&s.scrollWidth<=s.clientWidth)))
      throw Error("Shorten the artwork to fit the print page.");
    const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});
    // Show the actual first page, reduced in a frame. Never expose the
    // full-resolution print sheet or a game's answer key as the shop image.
    await page.emulateMedia({media:"screen"});
    const image=await page.screenshot({type:"jpeg",quality:90});
    mkdirSync(dir,{recursive:true,mode:0o700});
    for(const [name,data] of Object.entries({"etsy.pdf":pdf,"preview.jpg":image,
      "manifest.json":JSON.stringify({source,pdf:hash(pdf),image:hash(image)})}))
      writeFileSync(join(dir,name),data,{mode:0o600});
    return result;
  }finally{await browser.close();}
}
