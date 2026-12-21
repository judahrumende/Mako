import {createHash} from "node:crypto";
import {createReadStream,existsSync,lstatSync,readFileSync,renameSync,statSync,writeFileSync,linkSync,unlinkSync} from "node:fs";
import {resolve} from "node:path";
import {finderAssignment} from "./customer-finder.js";
import {commercialEnabled} from "./commercial-mandate.js";
import {publicResearchActive} from "./global-refresh.js";
import {organisationCsvRows,organisationFromCsv,validateOrganisationMapping,companiesHousePublicFeed} from "./organisation-csv.js";
import {upsertOrganisations,type OrganisationRow} from "./organisation-index.js";

// Byte offsets always point immediately after a complete CSV record. Quotes
// toggle framing even across chunks, including the paired quotes in an escape.
async function* frames(path:string,start:number){
  let position=start,quoted=false,parts:Buffer[]=[],size=0;
  for await(const chunk of createReadStream(path,{start,highWaterMark:65536})){
    const buf=chunk as Buffer;
    let begin=0;
    for(let i=0;i<buf.length;i++){
      const b=buf[i];
      if(b===34)quoted=!quoted;
      if(b===10&&!quoted){
        const part=buf.subarray(begin,i+1);size+=part.length;
        if(size>65536)throw Error("CSV record exceeds 64 KiB.");
        parts.push(part);position+=size;
        yield {raw:Buffer.concat(parts,size).toString("utf8").replace(/\r?\n$/,""),end:position};
        parts=[];size=0;begin=i+1;
      }
    }
    if(begin<buf.length){const part=buf.subarray(begin);parts.push(part);size+=part.length;}
    if(size>65536)throw Error("CSV record exceeds 64 KiB.");
  }
  if(quoted)throw Error("Unterminated CSV quote.");
  if(size){position+=size;yield {raw:Buffer.concat(parts,size).toString("utf8"),end:position};}
}
async function fields(raw:string){
  if(!raw.includes('"')&&!/[\r\n]/.test(raw))return raw.replace(/^\uFEFF/,"").split(",");
  async function* input(){yield raw+"\n";}
  let result:string[]|undefined;
  for await(const row of organisationCsvRows(input())){
    if(result)throw Error("Use LF or CRLF CSV record separators.");
    result=row;
  }
  return result??[""];
}

export async function importOrganisationCheckpoint(path:string,raw:unknown,checkpoint:string,maxRows=10000000){
  const m=validateOrganisationMapping(raw);
  if(!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000000)throw Error("Invalid import bounds.");
  if(resolve(path)===resolve(checkpoint))throw Error("Checkpoint must differ from the source.");
  const check=()=>{
    if(!commercialEnabled() || finderAssignment(m.businessId)?.status!=="active")throw Error("An active funded Finder is required.");
    if(m.sharedPublic&&!publicResearchActive())throw Error("Shared public research is not active.");
  };
  check();
  const st=statSync(path);
  if(!st.isFile())throw Error("A regular CSV file is required.");
  const identity=createHash("sha256").update(JSON.stringify([resolve(path),st.dev,st.ino,st.size,st.mtimeMs,m])).digest("hex");
  let offset=0,seen=0,owned=false;
  const readCheckpoint=()=>{
    const cp=lstatSync(checkpoint);
    if(!cp.isFile()||cp.size>4096||(cp.mode&0o077)!==0)throw Error("Invalid private checkpoint.");
    const saved=JSON.parse(readFileSync(checkpoint,"utf8"));
    if(saved.format!=="mako-organisation-import-v1"||saved.identity!==identity||
      !Number.isSafeInteger(saved.offset)||saved.offset<0||saved.offset>st.size||
      !Number.isSafeInteger(saved.seen)||saved.seen<0)throw Error("Checkpoint does not match the unchanged source and mapping.");
    return saved;
  };
  // lstat also detects broken symlinks, which existsSync alone misses.
  try{lstatSync(checkpoint);owned=true;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  if(owned){const saved=readCheckpoint();offset=saved.offset;seen=saved.seen;}
  const save=()=>{
    if(owned)readCheckpoint();
    const tmp=checkpoint+".tmp-"+process.pid;
    writeFileSync(tmp,JSON.stringify({format:"mako-organisation-import-v1",identity,offset,seen}),{mode:0o600,flag:"wx"});
    try{
      if(owned)renameSync(tmp,checkpoint);
      else{linkSync(tmp,checkpoint);owned=true;}
    }finally{if(existsSync(tmp))unlinkSync(tmp);}
  };
  let header:string[]|undefined,headerEnd=0;
  for await(const frame of frames(path,0)){
    header=(await fields(frame.raw)).map(s=>s.trim().replace(/^\uFEFF/,""));headerEnd=frame.end;break;
  }
  if(!header || new Set(header).size!==header.length)throw Error("Missing or duplicate CSV headers.");
  const required=m.kind==="companies-house"?["CompanyNumber","CompanyName","CompanyStatus"]:
    [m.columns!.key,m.columns!.name,m.columns!.url,...(!m.country?[m.columns!.country!]:[]),
      ...[m.columns!.domain,m.columns!.sector,m.columns!.detail,m.columns!.status,m.columns!.published].filter((x):x is string=>!!x)];
  if(required.some(k=>!header!.includes(k)))throw Error("CSV is missing required columns.");
  if(offset===0)offset=headerEnd;
  if(offset<headerEnd)throw Error("Invalid checkpoint offset.");
  let batch:OrganisationRow[]=[],pending=0,accepted=0,changed=0,skipped=0,read=0;
  const flush=()=>{
    check();
    const current=statSync(path);
    if(current.dev!==st.dev||current.ino!==st.ino||current.size!==st.size||current.mtimeMs!==st.mtimeMs)
      throw Error("CSV changed during import.");
    if(batch.length){
      const result=upsertOrganisations(m.sharedPublic?companiesHousePublicFeed:m.feed??m.kind,batch,m.sharedPublic?"":m.businessId,m.permission);
      accepted+=result.accepted;changed+=result.changed;batch=[];
    }
    save();pending=0;
  };
  for await(const frame of frames(path,offset)){
    const values=await fields(frame.raw);
    const row=organisationFromCsv(header,values,m);
    if(row)batch.push(row);else skipped++;
    offset=frame.end;seen++;read++;pending++;
    if(pending>=500)flush();
    if(read>=maxRows)break;
  }
  if(pending)flush();
  return {read,accepted,changed,skipped,nextOffset:offset,rowsProcessed:seen,complete:offset===st.size};
}
