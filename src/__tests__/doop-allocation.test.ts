import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { DoopAllocator, DoopCreationRejected, canvasFingerprint, type DoopAdapter, type DoopConfig } from "../commerce/doop-allocation.js";

it("reserves supplied canvases in order and creates a separate eleventh canvas only after acceptance", async () => {
  const home=mkdtempSync(join(tmpdir(),"doop-test-"));
  const canvases=new Map(Array.from({length:10},(_,i)=>["slot-"+i,{id:"slot-"+i,ownerId:"owner",content:{frames:[],tokens:[]}}]));
  let createdName="";
  const adapter:DoopAdapter={
    profile:async()=>({id:"owner"}),
    list:async()=>[...canvases.values()].map(c=>({id:c.id,ownerId:c.ownerId,name:c.id==="created"?createdName:c.id})),
    read:async id=>canvases.get(id)!.content,
    create:async name=>{const id="created";canvases.set(id,{id,ownerId:"owner",content:{frames:[],tokens:[]}});createdName=name;return id;}
  };
  const config:DoopConfig={accountId:"owner",implementationAccepted:false,
    slots:[...canvases.values()].map(c=>({canvasId:c.id,fingerprint:canvasFingerprint(c.content)})),
    creation:{allowed:true,maxAdditional:1,costCents:0,frameCostCents:0,privateCreationConfirmed:true}};
  const service=new DoopAllocator(home,adapter,()=>config,id=>({revision:"r1"}));
  try {
    await expect(service.reserve("business-0")).rejects.toThrow(/acceptance/i);
    config.implementationAccepted=true;
    for(let i=0;i<10;i++) expect((await service.reserve("business-"+i)).canvasId).toBe("slot-"+i);
    expect((await service.reserve("business-10")).canvasId).toBe("created");
    expect(canvases.size).toBe(11);
    expect((await service.reserve("business-10")).canvasId).toBe("created");
  } finally {rmSync(home,{recursive:true,force:true});vi.unstubAllEnvs();}
});

function fixture() {
  const home=mkdtempSync(join(tmpdir(),"doop-test-"));
  const content=new Map<string, {frames:Array<{id:string;name:string;html:string}>;tokens:string[]}>([
    ["first",{frames:[],tokens:[]}],["second",{frames:[{id:"draft",name:"Desktop",html:"approved"}],tokens:["brand"]}]
  ]);
  const owners=new Map([["first","owner"],["second","owner"]]);
  const names=new Map([["first","first"],["second","second"]]);
  let revision="r1", loseCreate=false, loseFrame=false, creates=0, frames=0;
  const adapter:DoopAdapter={
    profile:async()=>({id:"owner"}),
    list:async()=>[...content.keys()].map(id=>({id,ownerId:owners.get(id)!,name:names.get(id)!})),
    read:async id=>structuredClone(content.get(id)!),
    create:async name=>{
      creates++;
      content.set("new",{frames:[],tokens:[]});owners.set("new","owner");names.set("new",name);
      if(loseCreate)throw Error("lost acknowledgement");
      return "new";
    },
    createFrame:async(id,frame)=>{
      frames++;
      content.get(id)!.frames.push({id:"frame-"+frames,...frame});
      if(loseFrame)throw Error("lost acknowledgement");
    }
  };
  const config:DoopConfig={accountId:"owner",implementationAccepted:true,slots:[
    {canvasId:"first",fingerprint:canvasFingerprint(content.get("first"))},
    {canvasId:"second",fingerprint:canvasFingerprint(content.get("second")),preparedFor:{businessId:"b",revision:"r1"}}
  ],creation:{allowed:true,maxAdditional:1,costCents:0,frameCostCents:0,privateCreationConfirmed:true}};
  const service=new DoopAllocator(home,adapter,()=>config,()=>({revision}));
  return {home,content,owners,names,config,adapter,service,
    setRevision:(s:string)=>revision=s,loseCreate:()=>loseCreate=true,loseFrame:()=>loseFrame=true,
    counts:()=>({creates,frames}),close:()=>rmSync(home,{recursive:true,force:true})};
}

it("recovers lost canvas and frame acknowledgements without duplicate writes",async()=>{
  const f=fixture();
  try {
    await f.service.reserve("a");
    await f.service.reserve("b");
    f.loseCreate();
    await expect(f.service.reserve("c")).rejects.toThrow("lost acknowledgement");
    const restarted=new DoopAllocator(f.home,f.adapter,()=>f.config,()=>({revision:"r1"}));
    expect((await restarted.reserve("c")).canvasId).toBe("new");
    f.loseFrame();
    await expect(restarted.addFrame("b","r1",{name:"Mobile",html:"<main>Mobile</main>"})).rejects.toThrow("lost acknowledgement");
    expect((await f.service.reconcileFrame("b","r1","Mobile")).state).toBe("generated");
    await restarted.addFrame("b","r1",{name:"Mobile",html:"<main>Mobile</main>"});
    expect(f.counts()).toEqual({creates:1,frames:1});
    expect(f.content.get("second")!.frames[0].html).toBe("approved");
  } finally {f.close();}
});

it.each([
  ["missing", /unconfirmed/i],
  ["duplicate", /unconfirmed/i],
  ["changed-base", /unexpected canvas work/i],
] as const)("keeps a lost-ack frame intent pending when read-back is %s",async(readback,expected)=>{
  const f=fixture();
  const frame={name:"Mobile",html:"<main>Mobile</main>"};
  try {
    await f.service.reserve("b");
    f.loseFrame();
    await expect(f.service.addFrame("b","r1",frame)).rejects.toThrow("lost acknowledgement");
    const saved=f.content.get("second")!;
    if(readback==="missing")saved.frames=saved.frames.filter(item=>item.name!==frame.name);
    if(readback==="duplicate")saved.frames.push({id:"frame-duplicate",...frame});
    if(readback==="changed-base")saved.frames[0]!.html="changed after the saved base";

    const restarted=new DoopAllocator(f.home,f.adapter,()=>f.config,()=>({revision:"r1"}));
    await expect(restarted.reconcileFrame("b","r1",frame.name)).rejects.toThrow(expected);
    await expect(restarted.addFrame("b","r1",frame)).rejects.toThrow(expected);
    expect(f.counts().frames).toBe(1);
    expect(restarted.status().assignments.find(item=>item.businessId==="b")?.state).toBe("reserved");
    const db=new Database(join(f.home,"doop-allocations.db"),{readonly:true,fileMustExist:true});
    try {
      expect(db.prepare("SELECT state FROM frame_intents WHERE businessId='b' AND revision='r1' AND name='Mobile'").get())
        .toEqual({state:"pending"});
    } finally {db.close();}
  } finally {f.close();}
});

it("rejects changed, consumed and revoked canvases without overwriting work",async()=>{
  const f=fixture();
  try {
    f.content.get("first")!.tokens.push("unexpected");
    expect((await f.service.reserve("b")).canvasId).toBe("second");
    f.owners.set("second","other");
    await expect(f.service.check("b")).rejects.toThrow(/ownership/i);
    f.owners.set("second","owner");
    f.content.get("second")!.frames[0].html="edited";
    await expect(f.service.addFrame("b","r1",{name:"Mobile",html:"x"})).rejects.toThrow(/changed/i);
    f.config.implementationAccepted=false;
    await expect(f.service.reserve("a")).rejects.toThrow(/acceptance/i);
    expect(f.counts()).toEqual({creates:0,frames:0});
  } finally {f.close();}
});

it("serializes competing retries and respects creation cost and capacity limits",async()=>{
  const f=fixture();
  try {
    const results=await Promise.allSettled([f.service.reserve("a"),f.service.reserve("a")]);
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(2);
    await f.service.reserve("b");
    f.config.creation.costCents=1;
    await expect(f.service.reserve("c")).rejects.toThrow(/zero-cost/i);
    f.config.creation.costCents=0;f.config.creation.maxAdditional=0;
    await expect(f.service.reserve("c")).rejects.toThrow(/capacity/i);
    f.config.creation.maxAdditional=1;
    f.adapter.create=async()=>{throw Error("access denied");};
    await expect(f.service.reserve("c")).rejects.toThrow("access denied");
    await expect(f.service.reserve("c")).rejects.toThrow(/unconfirmed/i);
    expect(f.counts()).toEqual({creates:0,frames:0});
  } finally {f.close();}
});

it("honours an explicit prepared mapping even when an earlier empty slot exists",async()=>{
  const f=fixture();
  try {
    expect((await f.service.reserve("b")).canvasId).toBe("second");
    f.content.get("second")!.frames[0].html="changed";
    await expect(f.service.reserve("b")).rejects.toThrow(/changed/i);
    expect((await f.service.reserve("a")).canvasId).toBe("first");
    expect(f.counts()).toEqual({creates:0,frames:0});
  } finally {f.close();}
});

it("preserves prior frames when a validated revision advances",async()=>{
  const f=fixture();
  try {
    await f.service.reserve("b");
    await f.service.addFrame("b","r1",{name:"Mobile",html:"mobile"});
    f.setRevision("r2");
    await expect(f.service.check("b")).rejects.toThrow(/not ready/i);
    expect((await f.service.advanceRevision("b")).revision).toBe("r2");
    await f.service.addFrame("b","r2",{name:"Updated desktop",html:"updated"});
    const verified=await f.service.verifyRevision("b","r2",{
      desktop:true,mobile:true,enquiry:true,checkout:true,reference:"local-browser-check"
    });
    expect(verified.state).toBe("verified");
    expect(f.content.get("second")!.frames.map(x=>x.html)).toEqual(["approved","mobile","updated"]);
  } finally {f.close();}
});

it("retains confirmed provider rejection and retries only after explicit review",async()=>{
  const f=fixture();
  try {
    await f.service.reserve("a");await f.service.reserve("b");
    const create=f.adapter.create;
    f.adapter.create=async()=>{throw new DoopCreationRejected("capacity");};
    await expect(f.service.reserve("c")).rejects.toThrow(/capacity/);
    expect(f.service.status().assignments.find(a=>a.businessId==="c")?.state).toBe("blocked-capacity");
    await expect(f.service.retryRejectedCreation("c",false)).rejects.toThrow(/review/i);
    f.adapter.create=create;
    expect((await f.service.retryRejectedCreation("c",true)).canvasId).toBe("new");
    expect(f.counts().creates).toBe(1);
  } finally {f.close();}
});

it("requires zero-cost frame authority and rejects a changed retry",async()=>{
  const f=fixture();
  try {
    await f.service.reserve("b");
    f.config.creation.frameCostCents=2;
    await expect(f.service.addFrame("b","r1",{name:"Mobile",html:"mobile",width:390,fitToContent:"height"}))
      .rejects.toThrow(/zero-cost/i);
    f.config.creation.frameCostCents=0;
    await f.service.addFrame("b","r1",{name:"Mobile",html:"mobile"});
    await expect(f.service.addFrame("b","r1",{name:"Mobile",html:"changed"})).rejects.toThrow(/intent changed/i);
    expect(f.counts().frames).toBe(1);
  } finally {f.close();}
});

it("adopts ten explicitly associated desktop and mobile drafts without writing to supplied canvases",async()=>{
  const home=mkdtempSync(join(tmpdir(),"doop-prepared-"));
  const contents=new Map(Array.from({length:10},(_,i)=>["canvas-"+i,{
    frames:[{id:"d"+i,name:"Desktop",html:"desktop "+i},{id:"m"+i,name:"Mobile",html:"mobile "+i}],
    tokens:[{name:"brand",value:"color-"+i}],components:[{name:"Button",signature:"v1"}]
  }]));
  const names=new Map([...contents.keys()].map(id=>[id,id]));
  let writes=0;
  const adapter:DoopAdapter={
    profile:async()=>({id:"owner"}),
    list:async()=>[...contents.keys()].map(id=>({id,name:names.get(id)!,ownerId:"owner"})),
    read:async id=>structuredClone(contents.get(id)!),
    create:async name=>{writes++;throw Error("Unexpected creation: "+name);},
    createFrame:async()=>{writes++;throw Error("Unexpected frame write");}
  };
  const config:DoopConfig={accountId:"owner",implementationAccepted:false,slots:[...contents].map(([id,c],i)=>({
    canvasId:id,fingerprint:canvasFingerprint(c),preparedFor:{businessId:"b"+i,revision:"r1"}
  })),creation:{allowed:false,maxAdditional:0,costCents:0}};
  const service=new DoopAllocator(home,adapter,()=>config,()=>({revision:"r1"}));
  try {
    await expect(service.reserve("b0")).rejects.toThrow(/acceptance/i);
    expect(writes).toBe(0);
    config.implementationAccepted=true;
    for(let i=9;i>=0;i--) expect((await service.reserve("b"+i)).canvasId).toBe("canvas-"+i);
    expect(writes).toBe(0);
    await expect(service.reserve("b10")).rejects.toThrow(/zero-cost/i);
    expect(writes).toBe(0);
  } finally {rmSync(home,{recursive:true,force:true});}
});
