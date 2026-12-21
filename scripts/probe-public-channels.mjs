import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {channelFetchers} from "../src/commerce/channel-refresh.ts";
import {publishChannelFeed} from "../src/commerce/channel-evidence.ts";
import {allServices} from "../src/commerce/service-catalog.ts";
import {catalogueRevision,selectServices} from "../src/commerce/service-mandate.ts";
import {operationStore} from "../src/commerce/commercial-mandate.ts";

const home=mkdtempSync(join(tmpdir(),"mako-source-check-"));
process.env.ARCHIPELAGO_HOME=home;
try{
  selectServices(allServices.map(s=>s.id),0,catalogueRevision,true);
  for(const [channel,read] of Object.entries(channelFetchers)){
    try{
      const rows=await read(AbortSignal.timeout(30000));
      const sample=publishChannelFeed(channel,rows);
      assert.equal(publishChannelFeed(channel,rows).changed,0);
      const facts=operationStore(false,db=>db.prepare(`
        SELECT count(*) records,count(distinct nullif(buyerId,'')) buyerKeys,
        count(CASE WHEN offer!='' AND strength!='aggregate' THEN 1 END) candidates,
        count(CASE WHEN strength='aggregate' THEN 1 END) anonymous
        FROM channel_evidence WHERE channel=? AND scope=''`).get(channel));
      assert.equal(facts.records,sample.accepted);
      console.log(channel,JSON.stringify(facts));
    }catch(e){console.error(channel,e.message);process.exitCode=1;}
  }
}finally{rmSync(home,{recursive:true,force:true});}
