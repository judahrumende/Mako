import {afterEach,describe,expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
const mocks=vi.hoisted(()=>({directory:""}));
vi.mock("../fleet-paths.js",()=>({fleetDirectory:()=>mocks.directory}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(reference:string)=>({reference,fulfilment:"csv"})}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:(_now:number,reference:string)=>({
  payments:[{reference,state:reference==="refund"?"reversed":"settled",netCents:100,currency:"AUD"}]
})}));
import {leadPaidFeedback} from "../commerce/lead-finder-feedback.js";
const hash=(email:string)=>createHash("sha256").update("email:"+email).digest("hex");
afterEach(()=>{if(mocks.directory)rmSync(mocks.directory,{recursive:true,force:true});mocks.directory="";});
describe("scoped paid feedback",()=>{
  it("joins exact buyer and trial, excludes other businesses and reversed receipts",()=>{
    mocks.directory=mkdtempSync(join(tmpdir(),"lead-feedback-"));
    const sales=new Database(join(mocks.directory,"sales.db"));
    sales.exec("CREATE TABLE accepted_proposals(reference TEXT,terms TEXT,acceptedAt INTEGER)");
    for(const [ref,trial,email] of [["paid",1,"a@example.com"],["refund",1,"b@example.com"],
      ["other",2,"c@example.com"],["unmatched",1,"x@example.com"]]){
      sales.prepare("INSERT INTO accepted_proposals VALUES(?,?,1)").run(ref,JSON.stringify({experimentId:trial,recipient:email,serviceId:"csv"}));
    }
    sales.close();
    const db=new Database(":memory:");
    try{
      db.exec(`CREATE TABLE discovery_trial_bindings(trialId INTEGER,businessId TEXT);
        INSERT INTO discovery_trial_bindings VALUES(1,'A'),(2,'B');
        CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
        CREATE TABLE portfolio_buyer_seen(business TEXT,buyer TEXT);
        CREATE TABLE portfolio_buyers(id TEXT,review INTEGER);
        INSERT INTO portfolio_buyers VALUES('a',0),('b',0),('c',0);
        INSERT INTO portfolio_buyer_seen VALUES('A','a'),('A','b'),('B','c');`);
      for(const name of ["a","b","c"])db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(hash(name+"@example.com"),name);
      const result=leadPaidFeedback(db,"A",100);
      expect(result.available).toBe(true);
      if(!result.available)throw Error("Missing sample");
      expect(result.references).toBe(2);
      expect(result.unresolved).toBe(1);
      expect(result.groups[0]).toMatchObject({currency:"AUD",buyers:1,top:null,bottom:null});
      expect(leadPaidFeedback(db,"B",100)).toMatchObject({references:1,unresolved:0});
    }finally{db.close();}
  });
});
