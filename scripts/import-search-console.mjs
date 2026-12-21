import {readFileSync,statSync} from "node:fs";
import {createHash} from "node:crypto";
import {importChannelEvidence} from "../src/commerce/channel-evidence.js";

const [businessId,property,file,date,confirmation]=process.argv.slice(2);
if(!businessId || !property || !file || !/^\d{4}-\d\d-\d\d$/.test(date??"") || confirmation!=="--confirm-property")
  throw Error("Pass Business ID, HTTPS property URL, CSV path, UTC date and --confirm-property.");
if(statSync(file).size>5*1024*1024)throw Error("CSV exceeds 5 MiB.");
function csv(s){
  const rows=[];let row=[],field="",quoted=false;
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){
      if(c==='"' && s[i+1]==='"'){field+='"';i++;}
      else if(c==='"')quoted=false;
      else field+=c;
    }else if(c==='"' && !field)quoted=true;
    else if(c===','){row.push(field);field="";}
    else if(c==='\n'){row.push(field.replace(/\r$/,""));rows.push(row);row=[];field="";}
    else field+=c;
  }
  if(quoted)throw Error("Unclosed CSV field.");
  if(field || row.length){row.push(field);rows.push(row);}
  return rows;
}
const rows=csv(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
const header=rows.shift()??[],q=header.indexOf("Top queries"),clicks=header.indexOf("Clicks"),impressions=header.indexOf("Impressions");
if(q<0 || clicks<0 || impressions<0 || rows.length>500)throw Error("Use a Search Console Top queries export with at most 500 rows.");
const published=Date.parse(date+"T00:00:00Z");
if(!Number.isFinite(published) || new Date(published).toISOString().slice(0,10)!==date)throw Error("Invalid UTC date.");
const records=rows.flatMap(row=>{
  const title=row[q]?.trim(),c=Number(row[clicks]),n=Number(row[impressions]);
  if(!title || title.length>150 || /[@\x00-\x1f]/.test(title) || !Number.isSafeInteger(c) ||
    !Number.isSafeInteger(n) || c<0 || n<c || n===0)return [];
  const id=createHash("sha256").update(JSON.stringify([property,date,title])).digest("hex");
  return [{channel:"search",id,buyerId:"",buyer:"",country:"ZZ",locale:"und",title,url:property,
    published,expires:published+30*86400000,strength:"aggregate",
    evidence:"Search Console export for "+date+" shows "+n+" impressions and "+c+" clicks."}];
});
console.log(importChannelEvidence({businessId,channel:"search",confirmed:true,permission:"Owner confirmed Search Console property export",records}));
