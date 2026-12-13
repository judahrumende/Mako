import {chromium,webkit} from 'playwright'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
for(const engine of [chromium,webkit]){
 const browser=await engine.launch()
 try {
  for(const width of [390,1280]){
   const p=await browser.newPage({viewport:{width,height:820}})
   await p.route(/^https?:/,route=>route.abort())
   p.setDefaultTimeout(3000)
   const errors=[]
   p.on('pageerror',e=>errors.push(e.message))
   const button=name=>p.getByRole('button',{name,exact:true})
   async function click(name){
    await button(name).click()
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   }
   const see=text=>p.getByText(text,{exact:false}).first().waitFor()
   const standalone=new URL('index.html',import.meta.url)
   await p.goto((existsSync(standalone)?standalone:new URL('../artifacts/wayfinder/index.html',import.meta.url)).href)
   assert(await button('Next').isDisabled())
   await click('Expired');await see('Evidence expired')
   assert(await button('Next').isDisabled())
   await click('Simulate provider consent');await click('Next');await click('50')
   await see('AUD 40 maximum');await click('Next');await see('10,000 by month one')
   await click('Next');await see('AUD 40 spending ceiling')
   for(const state of ['Manual','Bank only']){
    await click(state)
    for(let i=0;i<3;i++)await click('Next')
    assert.equal(await button('Launch simulation').isDisabled(),state==='Manual')
   }
   await click('Launch simulation');await click('Open Home')
   await click('Pinned · Chief of Staff');await click('Return')
   await click('Large fleet');await click('Agents')
   await click('Pinned · Principal Chief of Staff');await see('Original conversation');await click('Return')
   await click('Team 50 · Chief 50 · 98 Workers');await click('Worker 4949');await see('Team 50 · Chief 50')
   await click('Return to team');await click('View decision in Live');await see('Order A66');await see('Full scans')
   await click('Age evidence');await see('Stale evidence');await click('Home');await see('Stale evidence')
   await click('Pause fleet');await click('Simulate reconnect');await click('Live');await click('Continue')
   await see('Fleet paused');assert.equal(await button('Continue').count(),0)
   await click('Clear fleet pause');await click('Simulate reconnect');await click('Home');await click('Continue');await see('Online')
   assert.deepEqual(errors,[])
   console.log(engine.name(),width,'passed')
   await p.close()
  }
 } finally {await browser.close()}
}
