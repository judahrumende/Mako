import type {DiscoverySource,SourceScope} from "./discovery-scheduler.js";

const text=(s:unknown,max:number):s is string=>typeof s==="string" && s.length>0 && s.length<=max && !/[\x00-\x1f]/.test(s);
const integer=(n:unknown,min:number,max:number):n is number=>Number.isSafeInteger(n) && Number(n)>=min && Number(n)<=max;
const dayMs=86400000;
function validScope(scope:SourceScope|undefined):scope is SourceScope {
  return !!scope && text(scope.key,500) && text(scope.permission,1000) &&
    integer(scope.dailyPages,1,1000000) && integer(scope.dailyCostCents,0,100000000) &&
    integer(scope.pageCostCents,0,scope.dailyCostCents) && integer(scope.intervalMs,1000,dayMs) &&
    (scope.fleetDailyPages===undefined || integer(scope.fleetDailyPages,1,10000000)) &&
    (scope.fleetDailyCostCents===undefined || integer(scope.fleetDailyCostCents,0,100000000));
}
export function sourceInventory(source:DiscoverySource,businessId:string,now:number){
  try{const scope=source.inventory(businessId,now);return validScope(scope)?scope:undefined;}catch{return undefined;}
}

// Batch-capable adapters must satisfy the same permission contract as the
// single-Business path. An adapter failure cannot grant access.
export function sourceInventoryBatch(source:DiscoverySource,businessIds:readonly string[],now:number){
  const result=new Map<string,SourceScope>();
  if(source.inventoryBatch){
    try{
      const scopes=source.inventoryBatch(businessIds,now);
      for(const id of businessIds){
        const scope=scopes.get(id);
        if(validScope(scope))result.set(id,scope);
      }
    }catch{}
  }else{
    for(const id of businessIds){
      const scope=sourceInventory(source,id,now);
      if(scope)result.set(id,scope);
    }
  }
  return result;
}

// Resolve each source once for the requested Businesses. The resulting scopes
// are observations for read models only; dispatch still rechecks authority.
export type DiscoveryPermissions=Map<string,Map<string,SourceScope>>;
export function resolveDiscoveryPermissions(sources:readonly DiscoverySource[],
  businesses:ReadonlyMap<string,ReadonlySet<string>>,now:number):DiscoveryPermissions{
  const permissions:DiscoveryPermissions=new Map();
  for(const source of sources){
    const ids=businesses.get(source.id);
    if(ids?.size)permissions.set(source.id,sourceInventoryBatch(source,[...ids],now));
  }
  return permissions;
}
