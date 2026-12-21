import {day,feedJson,selectRows,text,validDate} from "./channel-http.js";

export async function fetchGithubIssues(signal:AbortSignal){
  const since=new Date(Date.now()-29*day).toISOString().slice(0,10);
  const q='is:issue is:open label:enhancement created:>='+since+' "sitemap" OR "WebVTT" OR "csv export" OR "iCalendar" in:title';
  const data=await feedJson("https://api.github.com/search/issues?q="+encodeURIComponent(q)+"&per_page=100",signal);
  if(data.incomplete_results===true)throw Error("Incomplete GitHub issue search.");
  const now=Date.now();
  const rows=selectRows(data.items,r=>{
    const title=text(r.title),url=text(r.html_url),published=Date.parse(text(r.created_at));
    const owner=/^https:\/\/github\.com\/([a-zA-Z0-9-]{1,39})\/[a-zA-Z0-9._-]+\/issues\/\d+$/.exec(url)?.[1];
    if(!owner||!title||r.state!=="open"||r.pull_request||r.author_association!=="MEMBER"||
      !Number.isSafeInteger(r.id)||!validDate(published,now))return;
    return {channel:"github",id:String(r.id),buyer:owner,buyerId:"github:"+owner.toLowerCase(),country:"ZZ",locale:"und",
      title,url,published,expires:published+30*day,strength:"signal",evidence:"Open enhancement filed by an organisation member. Purchasing intent unverified."};
  });
  const verified=new Map<string,number>();
  for(const owner of [...new Set(rows.map(r=>r.buyer))].slice(0,10)){
    const org=await feedJson("https://api.github.com/users/"+owner,signal);
    if(org.type==="Organization" && text(org.login).toLowerCase()===owner.toLowerCase() &&
      typeof org.id==="number" && Number.isSafeInteger(org.id))verified.set(owner,org.id);
  }
  return rows.filter(r=>verified.has(r.buyer)).map(r=>({...r,buyerId:"github:"+verified.get(r.buyer)}));
}
