import {day,feedJson,selectRows,text,validDate} from "./channel-http.js";

export async function fetchCommunity(signal:AbortSignal){
  const data=await feedJson("https://hn.algolia.com/api/v1/search_by_date?tags=ask_hn&hitsPerPage=100",signal);
  const now=Date.now();
  return selectRows(data.hits,r=>{
    const id=text(r.objectID,16),title=text(r.title),published=Number(r.created_at_i)*1000;
    if(!/^\d+$/.test(id)||!validDate(published,now)||!/^ask hn:/i.test(title)||
       !/\b(recommend(?:ations?|ed)?|looking for|alternatives? to|what (?:tool|software|do you use)|is there (?:a|an|any)|how (?:do|can) (?:i|we))\b/i.test(title))return;
    return {channel:"community",buyer:"",buyerId:"",country:"ZZ",locale:"en",strength:"aggregate",
      id,title,published,expires:published+30*day,url:"https://news.ycombinator.com/item?id="+id,evidence:"Public request for advice on Ask HN"};
  });
}
