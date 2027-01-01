import {confirmFixtureReadiness} from "./fixtures/commercial-readiness-fixture.js";
import {recordProposalCapacity,latestProposal,reviseServiceProposal} from "../commerce/service-proposals.js";
import {products,productServices} from "../commerce/products/index.js";
import {planCommand} from "../commerce/business-copies.js";
import {growthService} from "../commerce/growth-service.js";
import {fulfilService,verifyService} from "../commerce/service-catalog.js";
import {withSales} from "../sales-store.js";
import { it,expect,vi } from "vitest";
import { channel } from "node:diagnostics_channel";
import { performance } from "node:perf_hooks";
import { createServer, type Server } from "node:http";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfiguredAgent,setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { createDashboardServer } from "../dashboard/server.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { runningDeliveryOrigin,startDeliveryServer } from "../dashboard/service-delivery.js";
import * as sales from "../sales.js";
import * as mail from "../sales-mail.js";

// Keep real HTTP handlers, SQLite records and commercialTick, but never start
// provider workers, background timers or real mail polling in this fixture.
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
async function listen(server:Server){
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address||typeof address==="string")throw Error("Missing listener");
  return address.port;
}
async function stop(server:Server){
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
}

it("runs all fifty digital products from storefront enquiry to separate verified downloads",async()=>{
  const home=mkdtempSync(join(tmpdir(),"service-journey-"));
  const buyer="https://buyer.example.invalid";
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const probe=createServer();
  const port=await listen(probe);
  await stop(probe);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_PORT",String(port));
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN",buyer);
  const server=createDashboardServer();
  const diagnosticUnsubscribe:Array<()=>void>=[];
  try{
    startDeliveryServer(server);
    const diagnosticStartedAt=performance.now();
    const diagnosticEvents:Array<Record<string,unknown>>=[];
    const diagnosticSocketIds=new Map<import("node:net").Socket,number>();
    let diagnosticSocketsOpened=0;
    let diagnosticSocketsClosed=0;
    let diagnosticSocketErrors=0;
    let diagnosticGetRequests=0;
    const diagnosticEvent=(name:string,details:Record<string,unknown>={})=>{
      diagnosticEvents.push({name,elapsedMs:Math.round(performance.now()-diagnosticStartedAt),...details});
      if(diagnosticEvents.length>40)diagnosticEvents.shift();
    };
    server.on("connection",socket=>{
      const socketId=++diagnosticSocketsOpened;
      diagnosticSocketIds.set(socket,socketId);
      diagnosticEvent("socket-connected",{socketId,localPort:socket.localPort??null});
      socket.on("error",error=>{
        diagnosticSocketErrors++;
        const details=error as NodeJS.ErrnoException;
        diagnosticEvent("socket-error",{
          socketId,code:details.code??null,syscall:details.syscall??null,
          errno:typeof details.errno==="number"?details.errno:null
        });
      });
      socket.on("close",hadError=>{
        diagnosticSocketsClosed++;
        diagnosticEvent("socket-closed",{socketId,hadError,localPort:socket.localPort??null});
        diagnosticSocketIds.delete(socket);
      });
    });
    server.on("request",(request,response)=>{
      if(request.method!=="GET")return;
      const route=request.url==="/api/commercial-operation/services"?"services":
        request.url==="/api/commercial-operation"?"operation":"other";
      const getId=++diagnosticGetRequests;
      const socketId=diagnosticSocketIds.get(request.socket)??null;
      diagnosticEvent("server-get-start",{
        getId,route,socketId,
        clientSocketId:typeof request.socket.remotePort==="number"?
          diagnosticClientSocketsByPort.get(request.socket.remotePort)??null:null
      });
      response.once("finish",()=>diagnosticEvent("server-get-finish",{getId,route,socketId,status:response.statusCode}));
      response.once("close",()=>diagnosticEvent("server-get-close",{
        getId,route,socketId,finished:response.writableFinished
      }));
    });
    const ownerPort=await listen(server);
    diagnosticEvent("server-listening",{localPort:ownerPort,serverListening:server.listening});
    const owner="http://127.0.0.1:"+ownerPort;
    const url=owner+"/api/commercial-operation";
    const services=url+"/services";
    const isolated="http://127.0.0.1:"+port;
    const diagnosticOwnerAddress=new URL(owner);
    const diagnosticClientRequestIds=new WeakMap<object,number>();
    const diagnosticClientSocketIds=new WeakMap<object,number>();
    const diagnosticConnectionIdsByEndpoint=new Map<string,number[]>();
    const diagnosticClientSocketsByPort=new Map<number,number>();
    let diagnosticClientRequestSequence=0;
    let diagnosticClientSocketSequence=0;
    let diagnosticConnectionSequence=0;
    // The fixture awaits each selected GET before starting the next one.
    let diagnosticActiveReadId:number|null=null;
    const diagnosticSubscribe=(topic:string,handler:(message:any)=>void)=>{
      const subscriber=channel(topic);
      diagnosticUnsubscribe.push(()=>subscriber.unsubscribe(handler));
      subscriber.subscribe(handler);
    };
    const diagnosticClientSocketId=(socket:any)=>{
      if(!socket||typeof socket!=="object")return null;
      let socketId=diagnosticClientSocketIds.get(socket);
      if(socketId===undefined){
        socketId=++diagnosticClientSocketSequence;
        diagnosticClientSocketIds.set(socket,socketId);
        const localPort=socket.localPort;
        if(typeof localPort==="number"){
          diagnosticClientSocketsByPort.set(localPort,socketId);
          socket.once("close",()=>{
            if(diagnosticClientSocketsByPort.get(localPort)===socketId)diagnosticClientSocketsByPort.delete(localPort);
            diagnosticEvent("client-socket-close",{socketId,localPort});
          });
        }
      }
      return socketId;
    };
    const diagnosticConnectionKey=(connectParams:any)=>{
      if(!connectParams||typeof connectParams!=="object")return null;
      const hostname=connectParams.hostname;
      const port=connectParams.port;
      const protocol=connectParams.protocol;
      if(typeof hostname!=="string"||typeof port!=="string"||typeof protocol!=="string")return null;
      return JSON.stringify([protocol,hostname,port,connectParams.localAddress??null,connectParams.servername??null]);
    };
    const diagnosticIsOwnerConnection=(connectParams:any)=>
      connectParams?.protocol===diagnosticOwnerAddress.protocol&&
      connectParams?.hostname===diagnosticOwnerAddress.hostname&&
      String(connectParams?.port)===diagnosticOwnerAddress.port;
    const diagnosticTakeConnectionId=(key:string)=>{
      const connectionIds=diagnosticConnectionIdsByEndpoint.get(key);
      const connectionId=connectionIds?.shift();
      if(connectionIds?.length===0)diagnosticConnectionIdsByEndpoint.delete(key);
      return connectionId;
    };
    diagnosticSubscribe("undici:request:create",message=>{
      const request=message?.request;
      if(diagnosticActiveReadId===null||!request||request.method!=="GET"||request.origin!==owner||
        (request.path!=="/api/commercial-operation/services"&&request.path!=="/api/commercial-operation"))return;
      const requestId=++diagnosticClientRequestSequence;
      diagnosticClientRequestIds.set(request,requestId);
      diagnosticEvent("client-request-create",{readId:diagnosticActiveReadId,requestId,method:"GET"});
    });
    diagnosticSubscribe("undici:client:beforeConnect",message=>{
      const key=diagnosticConnectionKey(message?.connectParams);
      if(diagnosticActiveReadId===null||key===null||!diagnosticIsOwnerConnection(message.connectParams))return;
      const connectionId=++diagnosticConnectionSequence;
      // Node 22.23.5 emits distinct connectParams objects for the two phases.
      const connectionIds=diagnosticConnectionIdsByEndpoint.get(key)??[];
      if(connectionIds.length>=16)connectionIds.shift();
      connectionIds.push(connectionId);
      diagnosticConnectionIdsByEndpoint.set(key,connectionIds);
      diagnosticEvent("client-before-connect",{readId:diagnosticActiveReadId,connectionId});
    });
    diagnosticSubscribe("undici:client:connected",message=>{
      const key=diagnosticConnectionKey(message?.connectParams);
      if(key===null)return;
      const connectionId=diagnosticTakeConnectionId(key);
      if(connectionId===undefined)return;
      const socketId=diagnosticClientSocketId(message.socket);
      diagnosticEvent("client-connected",{connectionId,socketId});
    });
    diagnosticSubscribe("undici:client:connectError",message=>{
      const key=diagnosticConnectionKey(message?.connectParams);
      if(key===null)return;
      const connectionId=diagnosticTakeConnectionId(key);
      if(connectionId===undefined)return;
      const error=message.error;
      diagnosticEvent("client-connect-error",{
        connectionId,
        errorName:typeof error?.name==="string"?error.name.slice(0,64):null,
        errorCode:typeof error?.code==="string"?error.code.slice(0,64):null
      });
    });
    diagnosticSubscribe("undici:client:sendHeaders",message=>{
      const requestId=message?.request&&diagnosticClientRequestIds.get(message.request);
      if(requestId===undefined)return;
      const socketId=diagnosticClientSocketId(message.socket);
      diagnosticEvent("client-send-headers",{requestId,socketId});
    });
    diagnosticSubscribe("undici:request:headers",message=>{
      const requestId=message?.request&&diagnosticClientRequestIds.get(message.request);
      if(requestId===undefined)return;
      const status=message.response?.statusCode;
      diagnosticEvent("client-response-headers",{requestId,status:typeof status==="number"?status:null});
    });
    diagnosticSubscribe("undici:request:error",message=>{
      const requestId=message?.request&&diagnosticClientRequestIds.get(message.request);
      if(requestId===undefined)return;
      const error=message.error;
      diagnosticEvent("client-request-error",{
        requestId,
        errorName:typeof error?.name==="string"?error.name.slice(0,64):null,
        errorCode:typeof error?.code==="string"?error.code.slice(0,64):null,
        syscall:typeof error?.syscall==="string"?error.syscall.slice(0,64):null,
        errno:typeof error?.errno==="number"?error.errno:null
      });
    });
    await expect.poll(()=>runningDeliveryOrigin()).toBe(buyer);
    const post=(endpoint:string,body:object,origin=owner)=>fetch(endpoint,{
      method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)
    });
    let diagnosticReadId=0;
    const read=async(endpoint=services,phase="unspecified")=>{
      const readId=++diagnosticReadId;
      const route=endpoint===services?"services":endpoint===url?"operation":"other";
      diagnosticEvent("fetch-get-start",{readId,phase,route,localPort:ownerPort});
      try{
        diagnosticActiveReadId=readId;
        const response=await fetch(endpoint);
        diagnosticEvent("fetch-get-response",{readId,phase,route,status:response.status});
        const body=await response.json();
        diagnosticEvent("fetch-get-body-complete",{readId,phase,route});
        return body;
      }catch(error){
        const outer=error as NodeJS.ErrnoException&{cause?:unknown};
        const cause=outer.cause as NodeJS.ErrnoException|undefined;
        const address=server.address();
        console.error(JSON.stringify({
          diagnostic:"business-products-http",
          phase,readId,route,localPort:typeof address==="object"&&address?address.port:ownerPort,
          serverListening:server.listening,
          socketsOpened:diagnosticSocketsOpened,
          socketsClosed:diagnosticSocketsClosed,
          socketErrors:diagnosticSocketErrors,
          socketsActive:diagnosticSocketIds.size,
          serverGetRequests:diagnosticGetRequests,
          error:{name:outer.name??"unknown",code:outer.code??null,syscall:outer.syscall??null,
            causeName:cause?.name??null,causeCode:cause?.code??null,causeSyscall:cause?.syscall??null,
            causeErrno:typeof cause?.errno==="number"?cause.errno:null},
          events:diagnosticEvents
        }));
        throw error;
      }finally{
        diagnosticActiveReadId=null;
        diagnosticConnectionIdsByEndpoint.clear();
      }
    };
    const action=async(body:object)=>{
      const result=await post(services,body);
      if (result.status !== 200) {
        expect(result.status, JSON.stringify(body) + " " + await result.text()).toBe(200);
      }
      return result.json();
    };
    expect((await fetch(isolated+"/api/commercial-operation/services")).status).toBe(404);
    expect((await fetch(isolated+"/download")).status).toBe(200);
    expect((await post(services,{action:"select"},buyer)).status).toBe(403);
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales.",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
      f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });
    const state=await read(services,"fixture-start");
    expect(state.deliveryConfigured).toBe(true);
    expect(state.ids).toEqual([]);
    expect(productServices).toHaveLength(50);
    const ids=productServices.map(s=>s.id);
    expect(new Set(ids).size).toBe(50);
    expect(state.services).toHaveLength(56);
    const readiness=()=>JSON.parse(planCommand({action:"readiness",template:"colouring"},()=>{}));
    expect(readiness().blockers.length).toBeGreaterThan(0);
    const approved=await action({action:"select",version:state.version,catalogue:state.catalogue,ids,confirmed:true});
    expect(approved.ids).toEqual(ids);
    for(const service of productServices)recordProposalCapacity({serviceId:service.id,minutes:service.minutes,
      hourlyCents:1,otherCents:0,availableMinutes:1000000,turnaroundHours:48,
      validUntil:Date.now()+30*86400000,evidence:"Measured fixture delivery capacity",approved:true});
    const account="owner@example.invalid";
    vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email:account});
    confirmFixtureReadiness();
    const setup=await read(url,"after-catalogue-approval");
    expect((await post(url,{action:"start",revision:setup.revision,confirmation:setup.confirmation,confirmed:true})).status).toBe(200);
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL",account);
    expect(readiness().blockers).toEqual([]);
    expect((await fetch(isolated+readiness().localSample)).status).toBe(404);
    const html=await (await fetch(isolated+"/services")).text();
    expect((await fetch(isolated+"/services/csv-cleanup")).status).toBe(404);
    const links=[...html.matchAll(/href="(mailto:[^"]+)"/g)].map(m=>new URL(m[1].replaceAll("&amp;","&")));
    expect(links).toHaveLength(50);
    for(const s of productServices){
      const landing=await fetch(isolated+"/services/"+s.id);
      expect(landing.status).toBe(200);
      const listing=await landing.text();
      expect(listing).toContain("<h1>"+s.name+"</h1>");
      const buyerLinks = [...listing.matchAll(/href="(mailto:[^"]+)"/g)].map(match => new URL(match[1]!.replaceAll("&amp;", "&")));
      expect(buyerLinks.filter(link => link.pathname === account)).toHaveLength(1);
      expect(buyerLinks.filter(link => link.pathname === "")).toHaveLength(1);
      expect(buyerLinks).toHaveLength(2);
      const p=products.get(s.id)!;
      const sample=JSON.parse(planCommand({action:"sample",template:s.id},()=>{throw Error("Unexpected mutation")}));
      expect(sample.sample).toBe(true);
      const artifact=fulfilService(s.id,p.example);
      const local=await fetch(url+"/example/"+s.id);
      expect(local.headers.get("content-disposition")).toContain("sample-"+artifact.filename);
      expect(await local.text()).toBe(artifact.content);
      expect(verifyService(s.id,p.example,{...artifact,content:artifact.content+"x"})).toBe(false);
      expect(()=>fulfilService(s.id," ")).toThrow();
      const link=links.find(l=>l.searchParams.get("subject")===s.name+" enquiry")!;
      sales.recordBusinessInbound(account,{id:"web-"+s.id,threadId:s.id,from:"buyer@"+s.id+".example.invalid",
        subject:link.searchParams.get("subject")!,text:link.searchParams.get("body")!,receivedAt:Date.now()});
    }
    await commercialTick();
    const leads=sales.salesLeads();
    expect(leads).toHaveLength(50);
    for(const lead of leads){
      expect(lead.messages).toHaveLength(0);
      sales.qualifySalesLead(lead.id,lead.organization,"Direct enquiry requesting an exact quote");
    }
    for(let n=0;n<4;n++)await commercialTick();
    const admitted=withSales(db=>db.prepare("SELECT count(DISTINCT experimentId) n FROM business_copies WHERE id LIKE 'auto-%'").get());
    expect(admitted).toEqual({n:50});
    for(const s of productServices){
      const email="buyer@"+s.id+".example.invalid";
      const lead=sales.salesLead(leads.find(l=>l.organization===email)!.id);
      expect(lead.serviceId,s.id).toBe(s.id);
      expect(lead.messages,s.id).toHaveLength(1);
      const draft=lead.messages[0];
      const reviewed=reviseServiceProposal({messageId:draft.id,priceCents:s.priceCents,turnaroundHours:48,approved:true,
        expectedRevision:withSales(db=>latestProposal(db,draft.id)?.revision??0)});
      if(reviewed.blocked)throw Error(reviewed.reason);
      const line=reviewed.proposal.acceptance;
      const body=reviewed.proposal.body;
      const brand=withSales(db=>db.prepare<[string],{brand:string}>("SELECT brand FROM business_copies WHERE template=? AND id LIKE 'auto-%'").get(s.id)?.brand);
      expect(brand).toMatch(new RegExp("^Mako "+s.id+" [0-9]+$"));
      expect(draft.subject).toBe("Re: "+s.name+" enquiry");
      const prefix="I accept "+s.id+" AUD $"+(s.priceCents/100).toFixed(2)+" proposal ";
      expect(line.startsWith(prefix)).toBe(true);
      expect(line.slice(prefix.length)).toMatch(/^[1-9][0-9]* [a-f0-9]{20}$/);
      expect(body.startsWith(brand+" · ")).toBe(true);
      expect(body).toContain(line);
      expect(body).toContain(s.scope);
      expect(sales.salesLead(lead.id).messages.find(m=>m.id===draft.id)?.body).toBe(body);
      sales.claimSalesMail(draft.id,account,true,true);
      sales.finishSalesMail(draft.id,{id:"sent-"+s.id,threadId:s.id});
      sales.recordSalesReply(lead.id,{id:"reply-"+s.id,from:email,text:line+"\n"+products.get(s.id)!.example,receivedAt:Date.now()});
    }
    const requests=(await read(services,"after-50-product-replies")).requests;
    expect(requests).toHaveLength(50);
    const tokens=new Set<string>();
    let first;
    let missingCostEvidenceRejected=false;
    for(const s of productServices){
      const input=products.get(s.id)!.example;
      const request=requests.find((r:any)=>r.serviceId===s.id);
      const issue={action:"issue",...request,input,inputApproved:true,approved:true};
      const order=await action(issue);
      const {reference,token}=order;
      tokens.add(token);
      const download=()=>post(isolated+"/download",{token},buyer);
      expect((await download()).status).toBe(404);
      const payment={action:"confirm",approved:true,reference,statementId:"deposit-"+s.id,amountAud:(s.priceCents/100).toFixed(2),
        date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())};
      if(!first){
        expect((await action(issue)).token).toBe(token);
        expect((await post(services,{...payment,amountAud:"0.01"})).status).toBe(409);
        first={reference,download};
      }
      await action(payment);
      const response=await download();
      const expected=fulfilService(s.id,input);
      expect(response.status,s.id).toBe(200);
      expect(response.headers.get("content-disposition")).toContain(expected.filename);
      expect(await response.text()).toBe(expected.content);
      await action({action:"cost",reference,cents:0,evidence:"Local fixture execution",approved:true});
      if(!missingCostEvidenceRejected){
        expect((await post(services,{action:"accept",reference,evidence:"Fixture buyer acknowledged receipt",approved:true})).status).toBe(409);
        missingCostEvidenceRejected=true;
      }
      await action({action:"cost-component",reference,category:"acquisition",cents:0,
        sourceId:"fixture-acquisition-"+s.id,
        evidence:"Owner reviewed synthetic direct inbound web-"+s.id+"; no paid acquisition spend was incurred",approved:true});
      await action({action:"cost-component",reference,category:"fee",cents:0,
        sourceId:"fixture-bank-fee-"+s.id,
        evidence:"Owner matched synthetic manual bank deposit deposit-"+s.id+"; no hosted processor or transaction fee applied",approved:true});
      await action({action:"owner-labor",reference,minutes:0,hourlyCents:0,
        sourceId:"fixture-owner-labor-"+s.id,
        evidence:"Owner confirmed no separately incurred Owner labor for this synthetic product fixture order",approved:true});
      const evidence=(await read(services,"after-cost-evidence-"+s.id)).orders.find((o:any)=>o.reference===reference);
      expect(evidence.costComponents).toMatchObject({acquisitionRecorded:true,feeRecorded:true,acquisitionCents:0,feeCents:0});
      expect(evidence.ownerLabor).toMatchObject([expect.objectContaining({sourceId:"fixture-owner-labor-"+s.id,minutes:0,costCents:0})]);
      await action({action:"accept",reference,evidence:"Fixture buyer acknowledged receipt",approved:true});
    }
    expect(tokens.size).toBe(50);
    await action({action:"reverse",reference:first!.reference,reason:"Fixture refund",approved:true});
    expect((await first!.download()).status).toBe(404);
    const status=await read(services,"after-reversal");
    expect(status.orders.filter((o:any)=>o.accepted)).toHaveLength(49);
    expect((await fetch(isolated+"/services/"+ids[0])).status).toBe(404);
    // Reversal invalidates the previous accounting reconciliation. Review the
    // recorded costs before expecting unrelated proven services to be listed.
    growthService({action:"reconcile",approved:true,evidence:"Fixture costs and reversal reviewed",
      cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    expect((await fetch(isolated+"/services/"+ids[1])).status).toBe(200);
    await action({action:"select",version:approved.version,catalogue:approved.catalogue,ids:[],confirmed:true});
    expect((await fetch(isolated+"/services/"+ids[1])).status).toBe(404);
  }finally{
    for(const unsubscribe of diagnosticUnsubscribe.splice(0)){
      try{unsubscribe();}catch{}
    }
    await stop(server);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
},180000);

it("keeps earlier service approvals limited to the original catalogue",async()=>{
  const home=mkdtempSync(join(tmpdir(),"original-catalogue-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {createHash}=await import("node:crypto");
    const {services}=await import("../commerce/service-catalog.js");
    const {operationStore}=await import("../commerce/commercial-mandate.js");
    const {serviceMandate,selectServices}=await import("../commerce/service-mandate.js");
    const old=createHash("sha256").update(JSON.stringify(services)).digest("hex");
    operationStore(true,db=>{
      db.exec("CREATE TABLE service_decisions(version INTEGER PRIMARY KEY,catalogue TEXT,ids TEXT,at INTEGER)");
      db.prepare("INSERT INTO service_decisions VALUES(1,?,?,?)").run(old,JSON.stringify(["csv-cleanup","colouring"]),Date.now());
    });
    expect(serviceMandate()).toEqual({version:1,ids:["csv-cleanup"]});
    expect(()=>selectServices(["colouring"],1,old,true)).toThrow();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
