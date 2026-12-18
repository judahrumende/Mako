import {createHash, randomBytes} from "node:crypto";
import {privateRead, privateWrite} from "../inference/chatgpt-session.js";
import {etsyApi, type EtsyCredentials} from "./etsy-api.js";

type Client=Omit<EtsyCredentials,"accessToken"> & {redirectUri:string};
type Session=Client & {accessToken:string; refreshToken:string; expiresAt:number};
const name="etsy-session.json";
const scopes=["shops_r","listings_r","listings_w","transactions_r"];
const random=()=>randomBytes(32).toString("base64url");

export function beginEtsy(client:Client){
  const url=new URL(client.redirectUri);
  if(url.protocol!=="https:" || url.username || url.password || url.search || url.hash ||
     ![client.userId,client.shopId].every(n=>Number.isSafeInteger(n)&&n>0) ||
     ![client.keystring,client.sharedSecret].every(s=>typeof s==="string" && /^[!-~]+$/.test(s)))
    throw Error("Invalid client, account or callback.");
  const state=random(),verifier=random();
  const params=new URLSearchParams({client_id:client.keystring,redirect_uri:client.redirectUri,state,
    code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",
    response_type:"code",scope:scopes.join(" ")});
  let consumed=false;
  return {url:"https://www.etsy.com/oauth/connect?"+params,
    async finish(callback:string,transport=fetch){
      const returned=new URL(callback);
      const code=returned.searchParams.get("code");
      if(consumed || !code || returned.searchParams.get("state")!==state || returned.origin!==url.origin ||
        returned.pathname!==url.pathname || returned.hash || returned.username || returned.password ||
        returned.searchParams.has("error") || returned.searchParams.getAll("code").length!==1 ||
        returned.searchParams.getAll("state").length!==1)throw Error("Invalid Etsy callback.");
      consumed=true;
      const session=await exchange(client,{grant_type:"authorization_code",code,code_verifier:verifier,
        redirect_uri:client.redirectUri},transport);
      const result=await etsyApi(session,transport).verify();
      privateWrite(name,JSON.stringify(session));
      return result;
    }};
}
async function exchange(client:Client,params:Record<string,string>,transport:typeof fetch):Promise<Session>{
  try{
    const r=await transport("https://api.etsy.com/v3/public/oauth/token",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{"x-api-key":client.keystring+":"+client.sharedSecret},
      body:new URLSearchParams({...params,client_id:client.keystring})});
    if(!r.ok)throw Error();
    const t=await r.json() as Record<string,unknown>;
    const valid=(s:unknown):s is string=>typeof s==="string"&&s.startsWith(client.userId+".")&&/^[!-~]+$/.test(s);
    if(!valid(t.access_token)||!valid(t.refresh_token)||typeof t.expires_in!=="number"||
       !Number.isSafeInteger(t.expires_in)||t.expires_in<120||t.expires_in>86400||
       String(t.token_type).toLowerCase()!=="bearer"||
       (t.scope!==undefined&&!scopes.every(s=>String(t.scope).split(" ").includes(s))))throw Error();
    return {...client,accessToken:t.access_token,refreshToken:t.refresh_token,expiresAt:Date.now()+t.expires_in*1000};
  }catch{throw Error("Etsy sign-in unavailable. Reconnect the seller account.");}
}
export function etsySession():Session|undefined{
  const data=privateRead(name);
  return data?JSON.parse(data):undefined;
}
// Called under the publisher's exclusive lease. Do not repeat a refresh
// with an old token if the response or local commit was lost.
export async function currentEtsy(transport=fetch):Promise<EtsyCredentials>{
  const s=etsySession();
  if(!s || !s.refreshToken)throw Error("Reconnect Etsy.");
  if(s.expiresAt>Date.now()+120000)return s;
  privateWrite(name,JSON.stringify({...s,refreshToken:""}));
  const next=await exchange(s,{grant_type:"refresh_token",refresh_token:s.refreshToken},transport);
  privateWrite(name,JSON.stringify(next));
  return next;
}
