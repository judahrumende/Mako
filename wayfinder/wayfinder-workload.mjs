// Disposable capacity prototype. Stop at the first sustained 100 ms read or 500 databases.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
const home=fs.mkdtempSync(path.join(os.tmpdir(),'capacity-'));
process.env.ARCHIPELAGO_HOME=home;
try {
  const {workspaceActivity,workspaceJobPreviews}=await import('../src/jobs/workspace-reads.ts');
  const {createDatabase}=await import('../src/state/database.ts');
  const {JobStore}=await import('../src/state/jobs.ts');
  const {agentDirectory}=await import('../src/fleet-paths.ts');
  const stats=a=>a.sort((x,y)=>x-y).map(n=>+n.toFixed(2));
  for(const mode of ['idle','jobs']){
    let n=0,ref;
    const template=path.join(home,mode+'.db');
    const db=createDatabase(template);
    if(mode==='jobs'){
      const store=new JobStore(db.raw);
      const now=Date.now();
      const id=store.enqueue('Fixture',now);
      assert(store.claim(now,now+600000));
      store.enqueue('Pending',now);
      ref={agentId:'lab-1',id};
    }
    db.close();
    for(const size of [1,25,100,250,500]){
      while(n<size){
        const name=`lab-${++n}`,dir=agentDirectory(name);
        assert.equal(path.dirname(dir),path.join(home,'agents'));
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(path.join(dir,'agent.json'),JSON.stringify({name,instructions:'Offline',keyEnv:'ARCHIPELAGO_KEY_FIXTURE',lifetimeLimitNanos:1000000,dailyLimitNanos:1000000,maxTurns:1}));
        fs.copyFileSync(template,path.join(dir,'state.db'));
      }
      const times=[],inspect=[];
      for(let i=0;i<6;i++){
        await turn();
        const t=performance.now(),pending=turn().then(()=>performance.now()-t);
        const a=workspaceActivity();
        const delay=await pending;
        assert.equal(a.partial.length,0);assert.equal(a.dispatcher.agents.length,n);
        assert.equal(a.summary.running,ref?n:0);assert.equal(a.summary.queued,ref?n:0);
        if(i)times.push(delay);else console.log(mode,n,'first ms',delay.toFixed(1));
        if(ref){
          const start=performance.now();
          const job=workspaceJobPreviews([ref]).jobs[0];
          if(i)inspect.push(performance.now()-start);
          assert.equal(job.id,ref.id);
        }
      }
      console.log({mode,n,delayMs:stats(times),inspectMs:stats(inspect),rssMiB:Math.round(process.memoryUsage().rss/2**20),dbMiB:n*fs.statSync(template).size/2**20});
      if(times[2]>=100)break;
    }
    fs.rmSync(path.join(home,'agents'),{recursive:true});
  }
} finally {fs.rmSync(home,{recursive:true,force:true});}
