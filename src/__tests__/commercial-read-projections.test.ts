import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { growthSnapshot } from "../commerce/growth-snapshot.js";
import { salesDraftReviews } from "../sales-drafts.js";
import { withFinance } from "../manual-finance.js";
import { addSalesLead, defaultSalesDraft, qualifySalesLead, salesLead } from "../sales.js";
import { withSales } from "../sales-store.js";
import { salesService } from "../dashboard/sales-service.js";
import Database from "better-sqlite3";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"commercial-reads-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

it("observes an empty fleet without creating financial or sales storage",async()=>{
  expect(growthSnapshot()).toMatchObject({configured:false,acceptedCents:0});
  expect(salesDraftReviews([])).toEqual([]);
  await salesService();
  expect(readdirSync(home)).toEqual([]);
});

it("reviews saved drafts and growth without upgrading the ledger or sales store",()=>{
  withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
  const {lead}=addSalesLead({organization:"Buyer",sourceUrl:"https://buyer.example",evidence:"Requested a quote"});
  qualifySalesLead(lead.id,"buyer@buyer.example","Requested a quote");
  defaultSalesDraft(lead.id);
  const saved=salesLead(lead.id);
  // Older stores may lack indexes that command paths install.
  withSales(db=>db.exec("DROP INDEX IF EXISTS demand_quote_owner"));
  const files=["manual-finance.db","sales.db"];
  const before=files.map(file=>readFileSync(join(home,file)));
  expect(salesDraftReviews([saved])[0].review?.blocked).toBe(false);
  expect(growthSnapshot().configured).toBe(true);
  expect(files.map(file=>readFileSync(join(home,file)))).toEqual(before);
  // A read must leave the missing index untouched.
  expect(withSales(db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_quote_owner'").get())).toBeUndefined();
});

it("reads a legacy budget without installing newer financial tables",()=>{
  const file=join(home,"manual-finance.db");
  const db=new Database(file);
  db.exec(`CREATE TABLE purchase_budget(id INTEGER PRIMARY KEY, seedCents INTEGER, reserveCents INTEGER,
    reinvestPercent INTEGER, minimumReturnPercent INTEGER);
    INSERT INTO purchase_budget VALUES(1,2000,1000,50,200)`);
  db.close();
  const before=readFileSync(file);
  expect(growthSnapshot()).toMatchObject({configured:true,reserveCents:1000,acceptedCents:0});
  expect(readFileSync(file)).toEqual(before);
  expect(readdirSync(home)).toEqual(["manual-finance.db"]);
});
