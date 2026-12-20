import {afterEach,expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileVentures} from "../commerce/ventures.js";
import {ventureCapacity} from "../commerce/venture-capacity.js";
import {demandStore} from "../sales-demand.js";

afterEach(()=>vi.unstubAllEnvs());

it("validates the configured capacity",()=>{
  vi.stubEnv("MAKO_VENTURE_CAPACITY","");
  expect(ventureCapacity()).toBe(3000);
  for(const invalid of ["0","10001","3001.5"," 3001","NaN"]){
    vi.stubEnv("MAKO_VENTURE_CAPACITY",invalid);
    expect(()=>ventureCapacity()).toThrow();
  }
  vi.stubEnv("MAKO_VENTURE_CAPACITY","3001");
  expect(ventureCapacity()).toBe(3001);
});

it("migrates the fixed trigger and enforces the new capacity on inserts",()=>{
  const db=new Database(":memory:");
  try{
    db.exec("CREATE TABLE sales_demand_test(id INTEGER PRIMARY KEY,startedAt INTEGER,hypothesis TEXT)");
    vi.stubEnv("MAKO_VENTURE_CAPACITY","3000");
    demandStore(db);
    db.exec("DROP TRIGGER demand_capacity_v3; CREATE TRIGGER demand_capacity_v2 BEFORE INSERT ON demand_experiments WHEN 1=0 BEGIN SELECT RAISE(ABORT,'old'); END");
    demandStore(db);
    const insert=db.prepare(`INSERT INTO demand_experiments
      (hypothesis,market,channel,startedAt,timeLimitMinutes,automatic) VALUES('Need','Global','inbound',1,30,1)`);
    db.transaction(()=>{for(let i=0;i<3000;i++)insert.run();})();
    expect(()=>insert.run()).toThrow("3000");
    vi.stubEnv("MAKO_VENTURE_CAPACITY","3001");
    demandStore(db);
    expect(()=>insert.run()).not.toThrow();
    expect(()=>insert.run()).toThrow("3001");
    vi.stubEnv("MAKO_VENTURE_CAPACITY","3000");
    demandStore(db);
    expect(()=>insert.run()).toThrow("3000");
  }finally{db.close();}
});

it("admits a 3,001st venture under the configured limit",()=>{
  const home=mkdtempSync(join(tmpdir(),"venture-capacity-"));
  try{
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    vi.stubEnv("MAKO_VENTURE_CAPACITY","3001");
    const now=Date.now();
    const inputs=Array.from({length:3002},(_,i)=>({key:"demand:"+i,name:"Opportunity "+i,
      brief:"Private",startedAt:now-1000,exposure:0,netCents:null,pending:false,
      completed:false,priority:3002-i,evidence:"Test"}));
    expect(reconcileVentures(inputs,now)).toMatchObject({active:3001,capacity:3001});
    expect(reconcileVentures(inputs,now+1)).toMatchObject({active:3001,capacity:3001});
    vi.stubEnv("MAKO_VENTURE_CAPACITY","3000");
    expect(reconcileVentures(inputs,now+2)).toMatchObject({active:3001,capacity:3000});
  }finally{rmSync(home,{recursive:true,force:true});}
});
