import { afterEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { createDashboardServer } from "../dashboard/server.js";
import Database from "better-sqlite3";
import { enrollManagedBudget, reserveManagedSpend } from "../commerce/managed-budget.js";
import { operationStore } from "../commerce/commercial-store.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
let home:string;
afterEach(()=>{vi.unstubAllEnvs();if(home)rmSync(home,{recursive:true,force:true});});

it.each([
  ["chromium","light"],["chromium","dark"],["webkit","light"],["webkit","dark"],
] as const)("shows work needing review in the Agents observation view in %s %s",async (engine,theme)=>{
  home=mkdtempSync(join(tmpdir(),"agents-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  await createConfiguredAgent({id:"alpha",name:"Alpha",instructions:"Review work.",openRouterKey:"fixture"});
  const db=createDatabase(stateFile(agentDirectory("alpha")));
  try {
    const id=new JobStore(db.raw).enqueue("Review the supplier quote");
    db.raw.prepare("UPDATE agent_jobs SET state='needs_review' WHERE id=?").run(id);
  } finally {db.close();}
  const server=createDashboardServer();
  server.listen(0,"127.0.0.1");
  const browser=await ({chromium,webkit})[engine].launch();
  try {
    if(!server.listening)await new Promise<void>(resolve=>server.once("listening",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("Expected local listener");
    const page=await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors:string[]=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/agents?bot=alpha&theme=${theme}`, {
      waitUntil: "domcontentloaded", timeout: 15000,
    });
    await page.getByRole("tab",{name:"Overview",exact:true}).click();
    const heading=page.getByRole("heading",{name:"Needs you",exact:true});
    try { await heading.waitFor(); }
    catch(error){throw Error(`${String(error)}; page: ${(await page.locator("body").innerText()).slice(0,2500)}; errors: ${errors.join(", ")}`);}
    await page.locator(".agents-observation").getByText("Review the supplier quote",{exact:true}).waitFor();
    expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    server.close();
  }
},30000);

it.each(["chromium","webkit"] as const)("lets the Owner confirm an orphaned no-charge reservation in %s",async engine=>{
  home=mkdtempSync(join(tmpdir(),"agents-orphan-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  await createConfiguredAgent({id:"alpha",name:"Alpha",instructions:"Review work.",openRouterKey:"fixture"});
  const source=new Database(":memory:");
  source.exec("CREATE TABLE provider_usage(attempt_id TEXT,provider TEXT,status TEXT,cost_nanos INTEGER,reserved_cost_nanos INTEGER)");
  try{
    enrollManagedBudget("manager","alpha",100,50,source);
    reserveManagedSpend("alpha","orphan-attempt",20);
  }finally{source.close();}
  const server=createDashboardServer();
  server.listen(0,"127.0.0.1");
  const browser=await ({chromium,webkit})[engine].launch();
  try{
    if(!server.listening)await new Promise<void>(resolve=>server.once("listening",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Expected local listener");
    const page=await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${address.port}/agents?agent=alpha&tab=jobs#reviews`,{waitUntil:"domcontentloaded"});
    const control=page.getByRole("button",{name:"Confirm no charge and release"});
    try{await control.waitFor();}catch(error){throw Error(`${String(error)}; ${(await page.locator("body").innerText()).slice(0,2500)}`);}
    page.once("dialog",dialog=>dialog.accept());
    await control.click();
    await page.getByText("Saved.",{exact:true}).waitFor();
    expect(operationStore(false,db=>db.prepare("SELECT 1 FROM managed_spend WHERE attempt='orphan-attempt'").get()))
      .toBeUndefined();
    expect(operationStore(false,db=>db.prepare("SELECT 1 FROM managed_no_charge_releases WHERE attempt='orphan-attempt'").get()))
      .toBeDefined();
  }finally{await browser.close();server.close();}
},30000);
