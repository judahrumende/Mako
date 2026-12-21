// Run with Node 22: node --import tsx .audit/wayfinder-capacity.mjs
// Question: at what stage does a full profile read delay queued local work by 100 ms?
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {setImmediate as turn} from "node:timers/promises";
import {agentIds,agentDirectory} from "../src/fleet-paths.ts";
import {loadAgent} from "../src/local-config.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(),"fleet-probe-"));
process.env.ARCHIPELAGO_HOME = root;
const id = i => `agent-${String(i).padStart(5,"0")}`;
const read = key => {
  const record = loadAgent(agentDirectory(key));
  assert.equal(record.name,key);
  return record;
};
function stats(a) {
  a.sort((a,b)=>a-b);
  return [a[3],a[0],a.at(-1)].map(n=>n.toFixed(2)).join("/");
}
try {
  let count=0, bytes=0;
  console.log("profiles | first full read ms | full queue delay ms | bounded queue delay ms | idle queue delay ms | single inspection ms | RSS MiB | profile MiB");
  for (const n of [1,25,100,250,500,1000,2000,3000,4000,5000]) {
    while (count<n) {
      const name=id(++count), dir=agentDirectory(name);
      assert.equal(path.dirname(dir),path.join(root,"agents"));
      fs.mkdirSync(dir,{recursive:true});
      const json=JSON.stringify({name,instructions:"Local test. ".repeat(80),keyEnv:"ARCHIPELAGO_KEY_FIXTURE",
        lifetimeLimitNanos:10000000,dailyLimitNanos:10000000,maxTurns:1,unattended:false});
      fs.writeFileSync(path.join(dir,"agent.json"),json,{flag:"wx"});
      bytes+=Buffer.byteLength(json);
    }
    const full=()=> {
      const names=agentIds();
      assert.equal(names.length,n);
      names.forEach(read);
    };
    const start=performance.now();
    full();
    const first=performance.now()-start;
    const a=[],b=[],c=[],d=[];
    for(let r=0;r<7;r++) {
      const tasks=[[a,full],[b,()=>{for(let i=0;i<Math.min(4,n);i++)read(id(n-i));}],[c,()=>{}]];
      for(const [times,work] of r%2 ? tasks.reverse() : tasks) {
        await turn();
        const t=performance.now(), queued=turn().then(()=>performance.now()-t);
        work();
        times.push(await queued);
      }
      const t=performance.now();
      read(id(n));
      d.push(performance.now()-t);
    }
    console.log([n,first.toFixed(2),stats(a),stats(b),stats(c),stats(d),(process.memoryUsage().rss/2**20).toFixed(1),(bytes/2**20).toFixed(2)].join(" | "));
  }
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
