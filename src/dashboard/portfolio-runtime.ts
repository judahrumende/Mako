// This runtime has a dedicated practice database. It cannot write through the
// fleet, financial, account, or external messaging adapters.
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { existsSync, mkdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import type { Server } from "node:http";
import { fleetDirectory } from "../fleet-paths.js";
import { authority } from "../commerce/authority.js";
import { operations, practiceHearing } from "../commerce/operations.js";
import { storefront } from "../commerce/storefront.js";
import { portfolioFinance, type Statement } from "../commerce/portfolio-finance.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

type Command = Record<string, unknown>;
export async function startPortfolio(file:string, now=Date.now) {
  if (existsSync(file) && !lstatSync(file).isFile()) throw Error("Invalid practice store");
  const db = new Database(file);
  try {
    db.pragma("foreign_keys=ON");
    db.pragma("journal_mode=WAL");
    db.exec(`CREATE TABLE IF NOT EXISTS practice_time(id INTEGER PRIMARY KEY, offset INTEGER NOT NULL);
      INSERT OR IGNORE INTO practice_time VALUES(1,0);
      CREATE TABLE IF NOT EXISTS practice_statements(id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS practice_actions(id TEXT PRIMARY KEY, body TEXT NOT NULL);`);
    const time = () => now() + Number(db.prepare("SELECT offset FROM practice_time WHERE id=1").pluck().get());
    const roles = authority(db);
    const ops = operations(db,time);
    const shop = storefront(db, () => !!calendar().launch && !ops.snapshot().paused, time);
    const calendar = () => db.prepare<[],{launch:number|null}>("SELECT launch FROM pf_calendar").get()!;
    const position = () => ({orders:shop.snapshot().orders, mandate:roles.snapshot().mandate});
    function readProof(id:string): Statement|undefined {
      const row=db.prepare("SELECT body FROM practice_statements WHERE id=?").pluck().get(id);
      if(typeof row==="string") return JSON.parse(row);
    }
    const finance = portfolioFinance(db,position,readProof,"sample-owner",time);
    const legacy = {chiefId:"chief",reserveAudCents:1000,monthlyAudCents:1000,teams:[
      {businessId:"audit",managerId:"mira",chiefId:"mira",ledgerId:"audit-history",workerIds:["analyst","reviewer"],pending:[],evidence:"Practice audit roster"},
      {businessId:"stock",managerId:"sol",chiefId:"sol",ledgerId:"stock-history",workerIds:["catalogue"],pending:[],evidence:"Practice stock roster"},
    ]};
    const preview = () => roles.apply({action:"preview",legacy});
    // Fixed fixture statement adapter. The buyer's cleared credits, delivery
    // acceptance and the Owner's separate record are required for attribution.
    const observe = db.transaction(()=>{
      const f=finance.snapshot();
      // Assign each unverified dollar once. Reprice pending offers after a
      // reversal or budget change, invalidating any stale confirmation button.
      const pending = db.prepare<[],{body:string}>(
        "SELECT body FROM practice_statements WHERE id NOT IN (SELECT id FROM pf_receipt)"
      ).all().map(row=>JSON.parse(row.body) as Statement);
      let available = f.payableCents;
      const statements:Statement[]=[];
      for(const o of f.orders) {
        if(!o.accepted || o.totalCents!==o.settledCents || o.costCents===null || !available) continue;
        const paid=f.receipts.filter(r=>r.orderId===o.id).reduce((n,r)=>n+r.cents,0);
        const cents=Math.min(available,o.totalCents-o.costCents-paid);
        if(cents<1) continue;
        available-=cents;
        const credits=o.stages.map(s=>s.creditId!);
        const prior=pending.find(p=>p.orderId===o.id && p.cents===cents && JSON.stringify(p.credits)===JSON.stringify(credits));
        if(prior) { statements.push(prior); continue; }
        const statement:Statement={id:"sample-"+randomUUID(),orderId:o.id,destination:"sample-owner",currency:"AUD",
          at:f.now,cents,credits};
        db.prepare("INSERT INTO practice_statements VALUES(?,?)").run(statement.id,JSON.stringify(statement));
        statements.push(statement);
      }
      for(const p of pending) if(!statements.includes(p)) db.prepare("DELETE FROM practice_statements WHERE id=?").run(p.id);
      if(f.launch && !ops.snapshot().paused){
        const hours=Math.floor((f.now-f.launch)/3600000);
        // Measure actual sample enquiries. A page view is never a lead.
        for(const team of roles.snapshot().teams){
          const orders=f.orders.filter(o=>o.businessId===team.businessId);
          if(!orders.length || hours<24 || orders.some(o=>o.costCents===null)) continue;
          const day=Math.floor(hours/24);
          const id="daily-"+team.businessId+"-"+day;
          if(ops.snapshot().experiments.some(e=>e.id===id)) continue;
          ops.apply({id,action:"experiment",businessId:team.businessId,managerId:team.managerId,
            exposure:orders.length,enquiries:orders.length,hours, paymentDays:day,
            receiptCents:orders.reduce((n,o)=>n+(o.accepted?o.settledCents:0),0),
            costCents:orders.reduce((n,o)=>n+o.costCents!,team.spentCents),refundCents:0,
            constraint:"Accepted practice orders only",gap:orders.filter(o=>!o.accepted).length,
            alternative:"Test a simpler offer for the same enquiries",success:"Positive accepted net earnings",
            evidence:"Cumulative practice orders through day "+day});
        }
      }
      if(f.launch) ops.tick(f.now,[...f.clock.milestones,{...f.profitGoal,deadline:f.profitGoal.deadline!,metric:"profit"}]);
      return statements;
    }).immediate;

    const command = db.transaction((c:Command)=>{
      if(typeof c.id!=="string" || !/^[a-zA-Z0-9-]{1,80}$/.test(c.id)) throw Error("Missing action identity");
      const prior = db.prepare("SELECT body FROM practice_actions WHERE id=?").pluck().get(c.id);
      if(prior) {
        if(prior!==JSON.stringify(c)) throw Error("Conflicting action");
        return;
      }
      const active = calendar().launch;
      const paused = ops.snapshot().paused;
      if(c.action==="launch" && !active) {
        if(c.digest!==preview().digest || c.confirmed!==true) throw Error("Preview the migration");
        roles.apply({action:"migrate",digest:c.digest,legacy});
        finance.launch({seller:true,payment:true,delivery:true}); // fixture capabilities only
      } else if(!active) throw Error("Launch the rehearsal first");
      else if(c.action==="pause" || c.action==="resume") ops.apply(c);
      else if(c.action==="advance") db.prepare("UPDATE practice_time SET offset=offset+86400000 WHERE id=1").run();
      else if(c.action==="shop") {
        const detail=c.detail as Command;
        if(paused && detail.action!=="reverse") throw Error("Paused");
        shop.apply(detail);
      } else if(c.action==="verify" && typeof c.proof==="string") { observe(); finance.verify(c.proof); }
      else if(c.action==="protect") roles.apply(c);
      else if(paused) throw Error("Paused");
      else if(c.action==="hearing") ops.apply(practiceHearing(c.id));
      else if(c.action==="reserve") {
        const hearing=ops.snapshot().cases.find(h=>h.id===c.hearing);
        const winner=hearing?.proposals.find(p=>p.businessId===hearing.winner);
        if(!winner || !hearing || c.confirmed!==true) throw Error("No approved proposal");
        roles.apply({action:"reserve",effectId:hearing.id,businessId:winner.businessId,managerId:winner.managerId,amountCents:winner.requestCents});
      } else if(c.action==="settle") roles.apply(c);
      else if(c.action==="review") {
        const detail=c.detail as Command;
        if(!["experiment","performance","retention","review-dispute","retain","retire"].includes(String(detail.action))) throw Error("Unknown review");
        if(detail.action==="retire" && shop.snapshot().orders.some(o=>!["accepted","reversed","suppressed"].includes(o.status))) throw Error("Open commitments");
        ops.apply({...detail,id:c.id});
      } else throw Error("Unavailable command");
      db.prepare("INSERT INTO practice_actions VALUES(?,?)").run(c.id,JSON.stringify(c));
      observe();
    }).immediate;
    observe();
    const listener = once(shop.server,"listening");
    shop.server.listen(0,"127.0.0.1");
    await listener;
    const address=shop.server.address();
    if(!address || typeof address==="string") throw Error("No buyer address");
    const origin="http://127.0.0.1:"+address.port;
    function snapshot() {
      const statements=observe();
      const financial=finance.snapshot();
      const {orders,...funds}=financial;
      return {practice:true, origin:funds.launch?origin:null, authority:roles.snapshot(),preview:funds.launch?null:preview(),
        operations:ops.snapshot(),finance:funds,shop:shop.snapshot(),
        statements};
    }
    let failed=false;
    const timer=setInterval(()=>{
      try {observe();failed=false;} catch {failed=true;}
    },15_000);
    timer.unref();
    return {snapshot,command,clock:()=>{const f=finance.snapshot();return {clock:f.clock,now:f.now,launch:f.launch,created:f.created,failed};},
      async close(){
        clearInterval(timer);
        await new Promise<void>(done=>{shop.server.close(()=>done());shop.server.closeAllConnections();});
        db.close();
      }};
  } catch(error){db.close();throw error;}
}

export function portfolioRoutes(server:Server): RouteHandler {
  const root=fleetDirectory();
  const file=join(root,"private-practice.db");
  let pending:ReturnType<typeof startPortfolio>|undefined;
  function open() {
    mkdirSync(root,{recursive:true,mode:0o700});
    return pending ??= startPortfolio(file).catch(error=>{pending=undefined;throw error;});
  }
  if(existsSync(file)) void open().catch(()=>console.warn("Practice portfolio unavailable"));
  server.once("close",()=>{void pending?.then(p=>p.close()).catch(()=>{});});
  return async ({request,response,pathname})=>{
    if (!["/api/portfolio-lab","/api/portfolio-lab/clock"].includes(pathname)) return false;
    if(!localReadOrMutation(request) || !["GET","POST"].includes(request.method??"")) return sendJson(response,403,{error:"Local workspace only"});
    try {
      if(request.method==="GET"&&!pending) return sendJson(response,200,{practice:true,open:false});
      const cmd = request.method==="POST" ? await readJsonBody(request,8192) as Command : null;
      if(request.method==="POST" && (!cmd || pathname.endsWith("/clock"))) throw Error("Invalid request");
      if(cmd && !pending && cmd.action!=="open") throw Error("Open practice first");
      const lab=await open();
      if(cmd && cmd.action!=="open") lab.command(cmd);
      sendJson(response,200,pathname.endsWith("/clock")?lab.clock():lab.snapshot());
    }catch{
      sendJson(response,request.method==="POST"?409:503,{error:"Check the current practice records and permissions before retrying."});
    }
  };
}
