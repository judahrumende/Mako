import {day,feedJson,selectRows,text,validDate} from "./channel-http.js";

export async function fetchJobs(signal:AbortSignal){
  const data=await feedJson("https://jobicy.com/api/v2/remote-jobs?count=50",signal);
  const now=Date.now();
  return selectRows(data.jobs,r=>{
    const id=String(r.id),url=text(r.url),title=text(r.jobTitle),buyer=text(r.companyName,200),slug=text(r.companySlug,140);
    const published=Date.parse(text(r.pubDate));
    if(!/^\d+$/.test(id)||!/^https:\/\/jobicy\.com\/jobs\/\d+-[a-z0-9-]+\/?$/i.test(url)||
       !url.startsWith("https://jobicy.com/jobs/"+id+"-")||!buyer||!title||!validDate(published,now)||!/^[-a-z0-9]+$/i.test(slug))return;
    return {channel:"jobs",id,title,url,buyer,buyerId:"jobicy:"+slug,country:"ZZ",locale:"und",strength:"signal",
      published,expires:published+30*day,evidence:"Jobicy hiring notice. Verify the employer and current opening."};
  });
}
