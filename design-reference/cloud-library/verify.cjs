const {chromium,webkit}=require('playwright')
const assert=require('node:assert/strict')
;(async()=>{for(const engine of [chromium,webkit]){
const b=await engine.launch()
try{
 const p=await b.newPage({viewport:{width:1400,height:890}})
 p.setDefaultTimeout(3500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto(require('node:url').pathToFileURL(__dirname+'/index.html').href)
 await p.evaluate(()=>document.fonts.ready)
 const glass=await p.locator('.owner').evaluate(e=>getComputedStyle(e).backgroundColor)
 for(const target of ['.answer','.composer'])assert.equal(await p.locator(target).evaluate(e=>getComputedStyle(e).backgroundColor),glass)
 assert.notEqual(await p.locator('.plan').evaluate(e=>getComputedStyle(e).backgroundColor),glass)
 if(engine===chromium)await p.screenshot({path:'preview.png'})
 for(const w of [1400,768,390,320]){
 await p.setViewportSize({width:w,height:820})
 for(const toggle of [false,true]){
 if(toggle)await p.click('#library')
 const overflow=await p.evaluate(()=>[...document.querySelectorAll('body,.sky,.thread,.dock,#catalog,.sample,.composer,.result,.group')].filter(e=>e.scrollWidth-e.clientWidth>1).map(e=>e.className))
 assert.deepEqual(overflow,[])
 if(toggle){assert.equal(await p.locator('.sample').count(),18);await p.click('#library')}
 }
 }
 await p.click('#chat .pick');await p.fill('#chat [type=search]','gem')
 await p.keyboard.press('Enter')
 assert.match(await p.innerText('#chat .pick'),/Gemini/)
 await p.click('#chat .pick')
 await p.locator('#chat .menu button').first().click()
 assert.match(await p.innerText('#chat .pick'),/Luna/)
 await p.fill('textarea','Model costs');await p.keyboard.press('Enter');await p.waitForSelector('.thread .pricing')
 assert.equal(await p.locator('.thread .answer:has(.pricing)').evaluate(e=>getComputedStyle(e).backgroundColor),glass)
 await p.click('#mobile');await p.click('[title="Activity"]')
 assert.equal(await p.locator('.sample').count(),3)
 await p.click('#library')
 await p.setViewportSize({width:1400,height:890})
 await p.click('#compare')
 await p.frameLocator('iframe').first().locator('#grid article').first().waitFor()
 await p.frameLocator('iframe').last().locator('#grid article').first().waitFor()
 if(engine===chromium)await p.screenshot({path:'comparison.png'})
 await p.click('#close')
 console.log(engine.name(), 'passed')
 assert.deepEqual(errors,[])
}finally{await b.close()}
}})()
