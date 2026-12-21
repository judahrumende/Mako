import {day,feedJson,record,selectRows,text,validDate} from "./channel-http.js";

export async function fetchFreelance(signal:AbortSignal){
  const data=await feedJson("https://www.freelancer.com/api/projects/0.1/projects/active/?limit=50&compact=true",signal);
  const now=Date.now();
  return selectRows(record(data.result).projects,r=>{
    const title=text(r.title),slug=text(r.seo_url,320),published=Number(r.time_submitted)*1000;
    const expires=published+Math.min(30,Number(r.bidperiod))*day;
    const {minimum,maximum}=record(r.budget),currency=text(record(r.currency).code);
    if(!Number.isSafeInteger(r.id)||!title||!validDate(published,now)||!Number.isSafeInteger(expires)||expires<=now||
       !/^[a-z0-9-]+\/[a-z0-9_-]+$/i.test(slug)||r.status!=="active"||r.frontend_project_status!=="open"||
       r.nonpublic!==false||r.deleted!==false||!/^([A-Z]{3})$/.test(currency)||
       typeof minimum!=="number"||typeof maximum!=="number"||minimum<=0||maximum<minimum||!Number.isFinite(maximum))return;
    return {channel:"freelance",id:String(r.id),buyer:"",buyerId:"",country:"ZZ",locale:/^[a-z]{2,3}$/.test(text(r.language))?text(r.language):"und",
      title,url:"https://www.freelancer.com/projects/"+slug,published,expires,strength:"aggregate",
      evidence:"Posted budget "+minimum+" to "+maximum+" "+currency+(r.type==="hourly"?" per hour":"")+". Buyer identity unverified."};
  });
}
