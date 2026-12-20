import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {importOrganisationCheckpoint} from "../commerce/organisation-import-checkpoint.js";
import {organisationStore} from "../commerce/organisation-index.js";
vi.mock("../commerce/customer-finder.js",()=>({finderAssignment:()=>({status:"active"})}));
vi.mock("../commerce/commercial-mandate.js",()=>({commercialEnabled:()=>true}));
vi.mock("../commerce/global-refresh.js",()=>({publicResearchActive:()=>true}));
it("resumes at a committed CSV byte boundary and rejects a changed input",async()=>{
  const home=mkdtempSync(join(tmpdir(),"org-checkpoint-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const csv=join(home,"input.csv"),checkpoint=join(home,"checkpoint.json");
    const mapping={kind:"register",feed:"sample",businessId:"b",permission:"Licensed export",confirmed:true,
      country:"CA",allowedHost:"registry.example.org",columns:{key:"id",name:"name",url:"url"}};
    const lines=Array.from({length:1201},(_,i)=>i===500?'500,"École, ""Nord""\nLtd",https://registry.example.org/500':
      i+",Organisation "+i+",https://registry.example.org/"+i);
    writeFileSync(csv,"\uFEFFid,name,url\r\n"+lines.join("\r\n")+"\r\n");
    const first=await importOrganisationCheckpoint(csv,mapping,checkpoint,501);
    expect(first).toMatchObject({read:501,changed:501,complete:false});
    const rest=await importOrganisationCheckpoint(csv,mapping,checkpoint);
    expect(rest).toMatchObject({read:700,changed:700,rowsProcessed:1201,complete:true});
    expect((await importOrganisationCheckpoint(csv,mapping,checkpoint)).read).toBe(0);
    expect(organisationStore(false,db=>db.prepare("SELECT count(*) n FROM organisations").get())).toEqual({n:1201});
    expect(JSON.parse(readFileSync(checkpoint,"utf8")).seen).toBe(1201);
    const foreign=join(home,"other.json");
    writeFileSync(foreign,'{"unrelated":true}',{mode:0o600});
    await expect(importOrganisationCheckpoint(csv,mapping,foreign)).rejects.toThrow("does not match");
    expect(readFileSync(foreign,"utf8")).toBe('{"unrelated":true}');
    writeFileSync(csv,"id,name,url\n");
    await expect(importOrganisationCheckpoint(csv,mapping,checkpoint)).rejects.toThrow("does not match");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it.skipIf(process.env.MAKO_ORG_SCALE!=="1")("imports 100,000 synthetic rows in resumable batches",async()=>{
  const {appendFileSync}=await import("node:fs");
  const home=mkdtempSync(join(tmpdir(),"org-scale-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const start=Date.now();
  try{
    const csv=join(home,"input.csv"),checkpoint=join(home,"checkpoint.json");
    const mapping={kind:"register",feed:"scale",businessId:"b",permission:"Synthetic test",confirmed:true,
      country:"CA",allowedHost:"registry.example.org",columns:{key:"id",name:"name",url:"url"}};
    writeFileSync(csv,"id,name,url\n");
    for(let n=0;n<100000;n+=1000)appendFileSync(csv,Array.from({length:1000},(_,i)=>
      (n+i)+",Example "+(n+i)+",https://registry.example.org/"+(n+i)+"\n").join(""));
    for(let n=0;n<4;n++){
      const result=await importOrganisationCheckpoint(csv,mapping,checkpoint,25000);
      expect(result.changed).toBe(25000);
    }
    expect(organisationStore(false,db=>db.prepare("SELECT count(*) n FROM organisations").get())).toEqual({n:100000});
    console.log("Synthetic organisation import", {rows:100000,elapsedMs:Date.now()-start});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},120000);

it.skipIf(process.env.MAKO_ORG_MULTISHARD!=="1")("imports two million synthetic rows across disposable shards",async()=>{
  const {appendFileSync}=await import("node:fs");
  const root=mkdtempSync(join(tmpdir(),"org-shards-"));
  const start=Date.now();let total=0;
  try{
    for(let shard=0;shard<20;shard++){
      const home=join(root,String(shard));
      const {mkdirSync}=await import("node:fs");mkdirSync(home);
      vi.stubEnv("ARCHIPELAGO_HOME",home);
      const csv=join(home,"input.csv"),checkpoint=join(home,"checkpoint.json");
      const mapping={kind:"register",feed:"scale",businessId:"b",permission:"Synthetic test",confirmed:true,
        country:"CA",allowedHost:"registry.example.org",columns:{key:"id",name:"name",url:"url"}};
      writeFileSync(csv,"id,name,url\n");
      for(let n=0;n<100000;n+=1000)appendFileSync(csv,Array.from({length:1000},(_,i)=>{
        const id=shard*100000+n+i;
        return id+",Example "+id+",https://registry.example.org/"+id+"\n";
      }).join(""));
      for(let n=0;n<4;n++)total+=(await importOrganisationCheckpoint(csv,mapping,checkpoint,25000)).changed;
      expect(organisationStore(false,db=>db.prepare("SELECT count(*) n FROM organisations").get())).toEqual({n:100000});
      rmSync(home,{recursive:true,force:true});
    }
    expect(total).toBe(2000000);
    console.log("Synthetic sharded organisation import",{rows:total,shards:20,rowsPerShard:100000,elapsedMs:Date.now()-start});
  }finally{vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});}
},240000);
