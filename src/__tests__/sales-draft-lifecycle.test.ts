import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { withSales } from "../sales-store.js";
import { recordBusinessInbound } from "../sales.js";
import {
  addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail,
  qualifySalesLead, recordSalesReply, salesLead,
} from "../sales.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sales-lifecycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});

it("persists exact reply lineage idempotently and leaves legacy replies unbound",()=>{
  const {lead}=addSalesLead({organization:"Buyer",sourceUrl:"https://buyer.example/lineage",evidence:"Requested quote"});
  qualifySalesLead(lead.id,"buyer@buyer.example","Requested a comparison");
  const sent=defaultSalesDraft(lead.id);
  claimSalesMail(sent.id,"sales@example.org",true);
  finishSalesMail(sent.id,{id:"sent-lineage",threadId:"proposal-thread"});
  const reply={id:"bound-reply",from:"buyer@buyer.example",text:"Please proceed",receivedAt:Date.now()};
  expect(recordSalesReply(lead.id,reply,{account:"sales@example.org",threadId:"proposal-thread"})).toBe(true);
  expect(recordSalesReply(lead.id,reply,{account:"sales@example.org",threadId:"proposal-thread"})).toBe(false);
  expect(withSales(db=>db.prepare("SELECT count(*) count FROM sales_replies WHERE id=?").get(reply.id)))
    .toEqual({count:1});
  expect(withSales(db=>db.prepare("SELECT account,threadId FROM sales_reply_lineage WHERE replyId=?").get(reply.id)))
    .toEqual({account:"sales@example.org",threadId:"proposal-thread"});
  const old={id:"unbound-reply",from:"buyer@buyer.example",text:"Old caller",receivedAt:Date.now()};
  expect(recordSalesReply(lead.id,old)).toBe(true);
  expect(withSales(db=>db.prepare("SELECT 1 FROM sales_reply_lineage WHERE replyId=?").get(old.id))).toBeUndefined();
  expect(recordSalesReply(lead.id,{...old,text:"Conflicting replay",receivedAt:old.receivedAt+1},
    {account:"sales@example.org",threadId:"other-thread"})).toBe(false);
  expect(withSales(db=>db.prepare("SELECT 1 FROM sales_reply_lineage WHERE replyId=?").get(old.id))).toBeUndefined();
  expect(salesLead(lead.id).replies).not.toContainEqual(expect.objectContaining({threadId:"proposal-thread"}));
  withSales(db=>{
    db.prepare("INSERT INTO sales_replies VALUES(?,?,?,?,?)").run("legacy-reply",lead.id,"buyer@buyer.example","Legacy",Date.now());
    db.prepare("INSERT INTO sales_inbound VALUES(?,?,?,?,?,?,?,?)").run("legacy-reply",lead.id,"sales@example.org",
      "legacy-thread","buyer@buyer.example","Re: quote","Legacy",Date.now());
  });
  expect(withSales(db=>db.prepare("SELECT account,threadId FROM sales_reply_lineage WHERE replyId='legacy-reply'").get()))
    .toEqual({account:"sales@example.org",threadId:"legacy-thread"});
});

it("records the exact account and thread for Business inbox replies",()=>{
  const {lead}=addSalesLead({organization:"Business buyer",sourceUrl:"https://buyer.example/business-lineage",evidence:"Requested quote"});
  qualifySalesLead(lead.id,"buyer@buyer.example","Requested a comparison");
  const sent=defaultSalesDraft(lead.id);
  claimSalesMail(sent.id,"sales@example.org",true);
  finishSalesMail(sent.id,{id:"sent-business",threadId:"business-proposal-thread"});
  recordBusinessInbound("sales@example.org",{id:"business-reply",threadId:"business-proposal-thread",
    from:"buyer@buyer.example",subject:"Re: Quote",text:"Please proceed",receivedAt:Date.now()});
  expect(withSales(db=>db.prepare("SELECT account,threadId FROM sales_reply_lineage WHERE replyId='business-reply'").get()))
    .toEqual({account:"sales@example.org",threadId:"business-proposal-thread"});
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("accepts only one replacement of the same draft across concurrent workspace requests", async () => {
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  qualifySalesLead(lead.id, "buyer@buyer.example", "Requested a comparison");
  const first = defaultSalesDraft(lead.id);
  claimSalesMail(first.id, "sales@example.org", true);
  finishSalesMail(first.id, { id: "sent", threadId: "thread" });
  recordSalesReply(lead.id, { id: "one", from: "buyer@buyer.example", text: "Please quote", receivedAt: Date.now() });
  const draft = defaultSalesDraft(lead.id);
  recordSalesReply(lead.id, { id: "two", from: "buyer@buyer.example", text: "Please update", receivedAt: Date.now() });

  const requests = await Promise.allSettled([
    salesService({ action: "replace-draft", id: lead.id, draftId: draft.id }),
    salesService({ action: "replace-draft", id: lead.id, draftId: draft.id }),
  ]);
  expect(requests.filter(result => result.status === "fulfilled")).toHaveLength(1);
  const current = salesLead(lead.id).messages.at(-1)!;
  expect(current).toMatchObject({ state: "draft", replyId: "two" });
  expect(current.id).not.toBe(draft.id);
  expect(() => claimSalesMail(draft.id, "sales@example.org", true)).toThrow();
});

it("cannot replace a draft once sending has been claimed", async () => {
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example", evidence: "Requested quote" });
  qualifySalesLead(lead.id, "buyer@buyer.example", "Requested a comparison");
  const draft = defaultSalesDraft(lead.id);
  claimSalesMail(draft.id, "sales@example.org", true);
  recordSalesReply(lead.id, { id: "new", from: "buyer@buyer.example", text: "Please update", receivedAt: Date.now() });
  await expect(salesService({ action: "replace-draft", id: lead.id, draftId: draft.id })).rejects.toThrow();
  expect(salesLead(lead.id).messages.at(-1)).toMatchObject({ id: draft.id, state: "sending" });
});
