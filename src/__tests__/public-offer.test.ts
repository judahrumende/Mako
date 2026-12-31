import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publicOffer } from "../commerce/public-offer.js";
import { restartSalesDemandTest } from "../sales.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"public-offer-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
});
afterEach(()=>{
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(home,{recursive:true,force:true});
});

it.each(["bad","a@example.com?bcc=other","a%0d@example.com","a@b.com\r\nBcc:c@d.com","a@b.com,c@d.com",'"<img>@b.com'])("rejects unsafe public address %s",address=>{
  expect(()=>publicOffer(address)).toThrow();
});

it.each([["small","99.00","100"],["focused","149.00","300"],["standard","299.00","1,000"]])("exports only published %s scope", (offerVersion,amount,rows)=>{
  restartSalesDemandTest({approved:true,hypothesis:"Private buyer assumption",offerVersion,freeOnly:true});
  const html=publicOffer("info+audit@example.com");
  expect(html).toContain("AUD "+amount);
  expect(html).toContain(rows+" rows each");
  expect(html).toContain("AUD currency");
  expect(html).toContain("mailto:info+audit@example.com?subject=");
  expect(html).toContain("reply about this enquiry only");
  expect(html).not.toMatch(/<form|href=["'][^"']*checkout|buy now/i);
  expect(html).toContain("No order or payment is made.");
  expect(html).not.toMatch(/Private buyer|<script|<form|http:|https:|127\.0\.0\.1|\/api\/|bank|accountNumber/i);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now()+15*86400000);
  expect(()=>publicOffer("info@example.com")).toThrow(/demand test/);
});
