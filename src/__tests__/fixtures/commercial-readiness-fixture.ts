import { commercialReadiness, confirmCommercialReadiness } from "../../commerce/commercial-readiness.js";

export function confirmFixtureReadiness(now=Date.now()) {
  for(const item of commercialReadiness(now).items)
    if(item.status!=="verified")confirmCommercialReadiness(item.id,"Isolated fixture review of "+item.id,true,now);
}
