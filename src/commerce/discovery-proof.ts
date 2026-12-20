import {ventureCapacity} from "./venture-capacity.js";
import type Database from "better-sqlite3";

const day=86400000;
const target=100000;
export function discoveryProof(db:Database.Database,active:readonly string[],days=7,now=Date.now(),detailed=false){
  if(!Number.isInteger(days)||days<1||days>31)throw Error("Use 1 to 31 completed UTC days.");
  const required=Math.max(3000,ventureCapacity());
  const ids=[...new Set(active)];
  const midnight=Math.floor(now/day)*day;
  const windowStart=midnight-days*day;
  const rows=db.prepare<[number,number,string],{date:number;business:string;n:number}>(`
    SELECT (f.at/86400000)*86400000 date,f.business,count(*) n
    FROM acquisition_first f JOIN portfolio_buyers b ON b.id=f.buyer
    WHERE f.at>=? AND f.at<? AND b.review=0 AND f.business IN (SELECT value FROM json_each(?))
    GROUP BY date,f.business`).all(windowStart,now+1,JSON.stringify(ids));
  const individual=detailed?ids.map(businessId=>({businessId,firstRelevant:[] as number[]})):undefined;
  const daily=Array.from({length:days+1},(_,i)=>{
    const start=windowStart+i*day;
    const counts=new Map(rows.filter(r=>r.date===start).map(r=>[r.business,r.n]));
    const values=ids.map(id=>counts.get(id)??0);
    individual?.forEach((entry,index)=>entry.firstRelevant.push(values[index]));
    const reached=values.filter(n=>n>=target).length;
    return {utc:new Date(start).toISOString().slice(0,10),complete:start<midnight,
      reached,belowTarget:ids.length-reached,minimum:values.length?values.reduce((a,b)=>Math.min(a,b)):null,
      firstRelevantPairs:values.reduce((a,b)=>a+b,0),
      missingPairs:values.reduce((a,n)=>a+Math.max(0,target-n),0)};
  });
  return {...(individual?{individual}:{}),activeBusinesses:ids.length,requiredBusinesses:required,targetPerBusiness:target,
    completedDays:days,met:ids.length>=required && daily.every(d=>!d.complete||d.belowTarget===0),daily};
}
