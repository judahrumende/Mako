const {chromium}=require('playwright')
const fs=require('node:fs')
process.chdir(__dirname)
const palette={c:'#54cbe1',b:'#6298ff',v:'#ac91fa',p:'#f1a3cd',y:'#f6cb73'}
let grid
function line(x,y,n,k){for(let i=0;i<n;i++)grid.set([x+i,y].join(','),k)}
function sprite(x,y,...rows){rows.forEach((s,j)=>[...s].forEach((k,i)=>{if(palette[k])line(x+i,y+j,1,k)}))}
function sparkle(x,y,k='b'){line(x,y-1,1,k);line(x-1,y,3,k);line(x,y+1,1,k)}
function sun(x,y){sprite(x-2,y,'.yyy.','yyyyy','yyyyy','ppppp','.ppp.')}
function moon(x,y){sprite(x,y,'..yyy.','.yy...','yy....','pp....','.pp..p','..ppp.')}
function peak(x,y,h){for(let i=0;i<h;i++)line(x-i,y-h+1+i,2*i+1,i<Math.ceil(h*.4)?'v':'b')}
function sea(y,...rows){rows.forEach((r,j)=>r.forEach(([x,n,k='c'])=>line(x,y+j,n,k)))}
function cloud(x,y){sprite(x,y,'...bbb...','..bbbbb..','.bbbbbvbb','vvvvvvvvvv')}
function bird(x,y){sprite(x,y,'bb.bb','..b..')}
function make(name,draw){
 grid=new Map();draw()
 let parts=''
 for(const [pos,k] of grid){const [x,y]=pos.split(',').map(Number)
 if(x<0||x>=39||y<0||y>=17)throw Error(name+pos)
 parts+='<rect x="'+(x*5+1)+'" y="'+(y*5+1)+'" width="4" height="4" rx=".65" fill="'+palette[k]+'"/>\n'}
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="196" height="86" viewBox="0 0 196 86" aria-hidden="true">\n'+parts+'</svg>'
 fs.writeFileSync(name+'.svg',svg)
 return svg
}
const works=[
make('01-twin-peaks',()=>{
 sun(19,1);sparkle(6,3);line(30,2,1,'b');peak(6,10,3);peak(12,10,6);peak(26,10,5);peak(33,10,3)
 sea(11,[[1,36]],[[5,6],[14,3],[17,5,'p'],[22,4],[30,4]],[[2,3,'b'],[10,4,'b'],[18,3,'y'],[25,4,'b']],[[7,4],[17,4,'p'],[29,2]],[[18,2]])})
,make('02-night-sail',()=>{
 moon(24,1);sparkle(10,4);line(31,7,1,'v');line(14,1,1,'c')
 sprite(11,2,'......p......','.....pp.v....','....ppp.vv...','...vvvv.vvv..','..vvvvv.vvvv.','.bbbbbb.bbbbb','bbbbbbb.bbbbbb','.......b......','bbbbbbbbbbbbbbb','.ccccccccccccc.')
 sea(12,[[3,6],[10,18],[30,5]],[[7,5,'b'],[15,9,'b'],[26,4,'p']],[[12,3],[22,3],[31,2]],[[17,3,'b']])})
,make('03-lighthouse',()=>{
 line(8,5,8,'y');line(11,4,5,'y');line(13,6,3,'p')
 sprite(16,1,'...v...','..vvv..','.bbbbb.','..yyy..','..ypy..','.bbbbb.','..ccc..','..vvv..','..vvv..','.ccccc.','.ccccc.')
 peak(14,12,2);peak(23,12,3);line(16,11,7,'b');line(12,12,16,'b')
 sparkle(29,3);line(6,8,1,'v')
 sea(13,[[3,10],[14,16],[31,4]],[[9,6,'b'],[20,5,'b'],[28,3]],[[15,4],[25,2]])})
,make('04-drifting-clouds',()=>{
 sun(22,2);cloud(11,4);cloud(23,7);line(8,7,3,'v');line(15,9,6,'b');line(20,10,3,'v');sparkle(6,10);sparkle(32,3,'v');line(14,12,1,'c');line(18,13,4,'c');line(24,13,2,'c');line(27,12,3,'b');line(9,4,1,'b')})
,make('05-palm-cay',()=>{
 sun(26,4);bird(20,2)
 sprite(7,1,'..ccc...ccc..','....cc.cc....','.cccccbcccc..','cc..cbbb..ccc','...cb...bc..c','..cb.....bc..','..c......bb..','.........bb..','..........bb.','..........bb.')
 line(14,11,8,'v');line(11,12,14,'b')
 sea(13,[[4,22],[26,3,'p'],[29,6]],[[8,5,'b'],[16,6,'b'],[25,4,'y']],[[13,3],[23,3],[31,2,'b']])})
,make('06-whale-tail',()=>{
 sparkle(8,4,'v');line(28,2,1,'b');line(32,6,1,'c')
 sprite(10,4,'bbbb...........bbbb','.bbbbbb.....bbbbbb.','.bbvvvvb...bvvvvbb.','..bbbbbbbbbbbbbbb..','....bbbbbbbbbbb....','.......bbbbb.......','........bbb........','........bbb........')
 sprite(8,8,'c...c','..c..','...c.');sprite(25,8,'..c..c','.c...','c....')
 sea(12,[[3,4],[8,8],[17,6],[24,7],[32,3]],[[6,5,'b'],[13,12,'b'],[28,5,'b']],[[11,4],[21,7]],[[16,3,'v']])})
,make('07-moonlit-pines',()=>{
 moon(19,1);sparkle(8,3);line(30,4,1,'v')
 function tree(x,y){sprite(x,y,'...c...','..ccc..','...b...','..bbb..','.bbbbb.','..bbb..','.bbbbb.','bbbbbbb','...v...')}
 tree(12,4);tree(27,5);peak(7,12,3);peak(31,12,3);line(6,12,10,'b')
 sea(13,[[3,14],[19,4,'p'],[24,12]],[[9,5,'b'],[20,3,'y'],[28,4,'b']],[[14,2],[19,2,'p'],[25,3]])})
,make('08-shooting-star',()=>{
 for(let i=0;i<5;i++){line(6+i*3,12-i*2,5,['b','b','v','v','p'][i]);line(10+i*3,13-i*2,3,['c','b','b','v','p'][i])}
 sprite(22,1,'...y...','...y...','..yyy..','yyyyyyy','..yyy..','...p...','...p...')
 sparkle(10,4);sparkle(28,11,'v');line(17,12,1,'b');line(33,5,1,'c');line(5,9,1,'v');line(20,15,1,'c')})
,make('09-rolling-swell',()=>{
 bird(8,3);line(18,2,1,'b');sun(28,4)
 sprite(6,4,'.........ccccc...','.......cccccccc..','......ccbbbb..cc.','.....ccbbb.....c.','....ccbbb........','...ccbbbb........','..ccbbbbbb....c..','.ccbbbbbbbb.cc.cc','ccbbbbbbbbbbbbbbb')
 sea(12,[[2,5],[22,3],[26,5,'p'],[32,4]],[[6,19,'b'],[27,3,'y']],[[10,7],[20,4],[26,2,'p'],[32,2]],[[15,4,'v']])})
,make('10-balloon',()=>{
 sprite(15,1,'...yyy...','.yyyyyyy.','.ppyyypp.','vpppppppv','vvpppppvv','bvvvvvvvb','.bbvvvbb.','..bbbbb..','...b.b...','...ccc...','...ccc...')
 cloud(4,8);cloud(25,6);line(6,13,5,'b');line(23,11,4,'b');line(28,13,3,'c');line(14,15,5,'c');sparkle(9,3,'v');line(29,2,1,'c')})]
;(async()=>{const browser=await chromium.launch()
const page=await browser.newPage({viewport:{width:980,height:850},deviceScaleFactor:2})
const names=fs.readdirSync('.').filter(n=>n.endsWith('.svg')).sort()
for(const [i,svg] of works.entries()){
 for(const prefix of ['', 'background/']){
 const asset=prefix?svg.replace('<svg ', '<svg opacity=".22" '):svg
 if(prefix)fs.writeFileSync(prefix+names[i],asset)
 await page.setContent('<style>body{margin:0}svg{display:block}</style>'+asset)
 await page.locator('svg').screenshot({omitBackground:true,path:prefix+names[i].replace('.svg','.png')})
 }
}
await page.setContent('<style>body{margin:0;background:#171a1f;display:grid;grid-template-columns:repeat(2,1fr)}section{height:170px;display:grid;place-items:center}section:nth-child(4n+2),section:nth-child(4n+3){background:#202327}svg{width:294px;height:auto;opacity:.72}</style>'+works.map(s=>'<section>'+s+'</section>').join(''))
await page.screenshot({path:'preview.png',scale:'css'})
await browser.close()})()
