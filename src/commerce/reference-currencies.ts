export const referenceRateUrl="https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const displayCurrencies=["USD","EUR","GBP","BRL","JPY","INR","CAD","NZD","SGD","ZAR"] as const;
export type ReferenceRates={date:string;perEuro:Record<string,number>};
const day=86400000;

export function parseReferenceRates(xml:string,now=Date.now()):ReferenceRates|undefined{
  if(xml.length>100000 || !xml.includes("http://www.ecb.int/vocabulary/2002-08-01/eurofxref"))return;
  const dates=[...xml.matchAll(/<Cube time=['"]([0-9]{4}-[0-9]{2}-[0-9]{2})['"]>/g)];
  if(dates.length!==1)return;
  const date=dates[0][1],stamp=Date.parse(date);
  if(!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==date ||
    stamp>now+day || now-stamp>7*day)return;
  const perEuro:Record<string,number>={EUR:1};
  for(const m of xml.matchAll(/<Cube currency=['"]([A-Z]{3})['"] rate=['"]([0-9]+(?:\.[0-9]+)?)['"]\s*\/>/g)){
    const rate=Number(m[2]);
    if(m[1] in perEuro || !Number.isFinite(rate) || rate<=0 || rate>1e8)return;
    perEuro[m[1]]=rate;
  }
  if(!perEuro.AUD || Object.keys(perEuro).length<5)return;
  return {date,perEuro};
}

export function estimatedPrice(cents:number,currency:string,rates:ReferenceRates|undefined,locale:string){
  if(!rates || !displayCurrencies.some(c=>c===currency) || !rates.perEuro[currency] || !rates.perEuro.AUD)return;
  const amount=cents/100/rates.perEuro.AUD*rates.perEuro[currency];
  if(!Number.isFinite(amount) || amount<0)return;
  return new Intl.NumberFormat(locale,{style:"currency",currency,currencyDisplay:"code"}).format(amount);
}

let snapshot:ReferenceRates|undefined;
let nextAttempt=0;
let pending:Promise<void>|undefined;
export function currentReferenceRates(now=Date.now()){
  if(!snapshot)return;
  return now-Date.parse(snapshot.date)<=7*day?snapshot:undefined;
}

export function refreshReferenceRates(fetcher:typeof fetch=fetch,now=Date.now()){
  if(pending)return pending;
  if(now<nextAttempt)return Promise.resolve();
  nextAttempt=now+3600000;
  pending=(async()=>{
    try{
      const response=await fetcher(referenceRateUrl,{signal:AbortSignal.timeout(3000),redirect:"error"});
      if(!response.ok || Number(response.headers.get("content-length")??0)>100000)return;
      const reader=response.body?.getReader();
      if(!reader)return;
      const decoder=new TextDecoder();
      let xml="",bytes=0;
      for(;;){
        const part=await reader.read();
        if(part.done)break;
        bytes+=part.value.byteLength;
        if(bytes>100000){await reader.cancel();return;}
        xml+=decoder.decode(part.value,{stream:true});
      }
      xml+=decoder.decode();
      const rates=parseReferenceRates(xml,now);
      if(rates){snapshot=rates;nextAttempt=now+6*3600000;}
    }catch{}finally{pending=undefined;}
  })();
  return pending;
}
