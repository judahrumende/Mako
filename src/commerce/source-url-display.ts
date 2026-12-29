/** Return a safe display form without changing the stored source or its identity. */
export function sourceUrlForDisplay(source:string):string{
  if(typeof source!=="string" || !source)return "[source unavailable]";
  try{
    const url=new URL(source);
    if(url.protocol==="http:" || url.protocol==="https:"){
      const hasQuery=!!url.search;
      const hasCredentials=!!url.username || !!url.password;
      if(!hasQuery && !hasCredentials && !url.hash &&
        / \[query redacted\](?: \[credentials redacted\])?$/.test(source))return source;
      url.username="";
      url.password="";
      url.search="";
      url.hash="";
      return url.origin+url.pathname+(hasQuery?" [query redacted]":"")+
        (hasCredentials?" [credentials redacted]":"");
    }
  }catch{
    // Fall through to the opaque-reference check; malformed URL-like input is withheld.
  }
  return /^[a-z0-9][a-z0-9._:-]{0,255}$/i.test(source)?source:"[source reference withheld]";
}
