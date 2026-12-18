import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { portfolioFinance, type Statement, type OrderEvidence } from "../commerce/portfolio-finance.js";

function fixture(total=29900) {
  const db=new Database(":memory:");
  let now=Date.UTC(2028,0,31);
  const order:OrderEvidence={id:"sale1",businessId:"audit",totalCents:total,settledCents:total,costCents:1000,accepted:true,
    stages:[{amountCents:total,creditId:"credit-1",released:true,reversed:false,reference:"test1"}]};
  const proof:Statement={orderId:order.id,id:"statement1",at:now,credits:["credit-1"],currency:"AUD",destination:"owner",cents:total-1000};
  const mandate={fundsCents:2000,spentCents:0,reservedCents:0,protectedCents:1000};
  const f=portfolioFinance(db,()=>({orders:[order],mandate}),()=>proof,"owner",()=>now);
  const launch=()=>f.launch({seller:true,payment:true,delivery:true});
  return {db,f,launch,order,proof,mandate,week:()=>{now+=7*86400000+1;}};
}

it("requires verified earnings, protects the reserve, and never advances merely for a sale",()=>{
  const {f,db,order,proof,mandate,launch}=fixture();
  try {
    expect(()=>f.launch({seller:true,payment:false,delivery:true})).toThrow();
    expect(()=>f.verify(proof.id)).toThrow();
    launch();
    expect(f.snapshot().clock.paidCents).toBe(0);
    for(const invalid of [{destination:"other"},{currency:"USD"},{credits:["other"]},{cents:29900},{at:proof.at+1}]) {
      const original={...proof};
      Object.assign(proof,invalid);
      expect(()=>f.verify(proof.id)).toThrow();
      Object.assign(proof,original);
    }
    order.costCents=null;
    expect(f.snapshot().profitCents).toBeNull();
    expect(()=>f.verify(proof.id)).toThrow();
    order.costCents=1000;
    mandate.reservedCents=500;
    expect(()=>f.verify(proof.id)).toThrow();
    mandate.reservedCents=0;
    order.accepted=false;
    expect(f.snapshot().payableCents).toBe(0);
    order.accepted=true;
    expect(f.verify(proof.id).clock.remainingCents).toBe(71100);
    expect(f.verify(proof.id).receipts).toHaveLength(1);
    proof.cents--;
    expect(()=>f.verify(proof.id)).toThrow();
  } finally {db.close();}
});

it("protects surplus until receipt and preserves deadline evidence after reversal",()=>{
  const {db,f,proof,week,order,launch}=fixture(201000);
  try {
    const at=launch();
    expect(f.snapshot()).toMatchObject({growthCents:0,reserveCents:0,payableCents:150000});
    proof.cents=150000;
    expect(f.verify(proof.id)).toMatchObject({growthCents:30000,reserveCents:20000,payableCents:0});
    week();
    expect(launch()).toBe(at);
    order.stages[0].reversed=true;
    order.settledCents=0;
    order.accepted=false;
    const state=f.snapshot();
    expect(state.profitCents).toBe(-1000);
    expect(state.clock).toMatchObject({paidCents:0,missed:[],remainingCents:1000000,status:"recovery"});
    expect(state.clock.milestones[0].gapAtDeadlineCents).toBe(0);
    expect(f.verify(proof.id).clock.paidCents).toBe(0);
  }finally{db.close();}
});

it("releases a held balance once, caps attribution per order and reverses every slice",()=>{
  const {db,f,order,proof,mandate,launch}=fixture();
  try {
    launch();
    mandate.reservedCents=600;
    proof.cents=28300;
    expect(f.verify(proof.id).payableCents).toBe(0);
    proof.id="release";
    proof.cents=600;
    expect(()=>f.verify(proof.id)).toThrow();
    mandate.reservedCents=0;
    expect(f.verify(proof.id).clock.paidCents).toBe(28900);
    expect(f.verify(proof.id).receipts).toHaveLength(2);
    proof.id="extra";
    expect(()=>f.verify(proof.id)).toThrow();
    order.stages[0].reversed=true;
    order.settledCents=0;
    const state=f.snapshot();
    expect(state.clock.paidCents).toBe(0);
    expect(state.receipts.every(r=>r.reversedAt===state.now)).toBe(true);
  } finally {db.close();}
});

it("rejects duplicate credits across businesses and prevents a partial receipt drawing another sale's profit",()=>{
  const {db,proof,order,mandate}=fixture();
  try {
    const other=structuredClone(order);
    other.id="second";
    other.businessId="stock";
    const f=portfolioFinance(db,()=>({orders:[order,other],mandate}),()=>proof,"owner",()=>proof.at);
    f.launch({seller:true,payment:true,delivery:true});
    other.stages[0].creditId=" CREDIT-1 ";
    expect(()=>f.snapshot()).toThrow(/credit/);
    other.stages[0].creditId="credit-2";
    mandate.spentCents=500;
    expect(f.verify(proof.id).payableCents).toBe(28400);
    proof.id="repeat";
    proof.cents=1;
    expect(()=>f.verify(proof.id)).toThrow(/attributed/);
    other.stages[0].reversed=true;
    expect(()=>f.snapshot()).toThrow(/Settlement/);
    other.settledCents=0;
    expect(f.snapshot().shortfallCents).toBe(1500);
  } finally {db.close();}
});

it("migrates the original single-receipt database without erasing credit locks",()=>{
  const {db,proof,order,mandate,launch,f}=fixture();
  try {
    launch();
    proof.cents=28000;
    f.verify(proof.id);
    db.exec(`
      ALTER TABLE pf_receipt RENAME TO seed;
      CREATE TABLE pf_receipt(id TEXT PRIMARY KEY,orderId TEXT UNIQUE,proof TEXT UNIQUE,cents INTEGER,at INTEGER,reversedAt INTEGER);
      INSERT INTO pf_receipt SELECT * FROM seed;
      DROP TABLE seed;
    `);
    const restored=portfolioFinance(db,()=>({orders:[order],mandate}),()=>proof,"owner",()=>proof.at);
    expect(restored.verify(proof.id).clock.paidCents).toBe(28000);
    proof.id="balance";
    proof.cents=900;
    expect(restored.verify(proof.id).clock.paidCents).toBe(28900);
    expect(db.prepare("SELECT receipt FROM pf_credit").pluck().all()).toEqual(["statement1"]);
  } finally {db.close();}
});

it("locks the separate three-month profit result before later reversals",()=>{
  const {f,db,order,launch,week}=fixture();
  try{
    launch();
    const before=f.snapshot();
    expect(before.profitGoal.deadline).toBe(Date.UTC(2028,3,30));
    expect(before.profitGoal.earnedCents).toBe(28900);
    expect(before.clock.paidCents).toBe(0);
    for(let i=0;i<13;i++)week();
    order.stages[0].reversed=true;
    order.settledCents=0;
    order.accepted=false;
    expect(f.snapshot().profitGoal).toMatchObject({earnedCents:-1000,gapAtDeadlineCents:10000000-28900});
  }finally{db.close();}
});
