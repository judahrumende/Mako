import {readFinanceDatabase} from "../manual-finance.js";

// Finance acceptance is separate from transport completion and settlement.
export function serviceDeliveryAccepted(reference:string,now:number){
  return readFinanceDatabase(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='growth_acceptances'").get())return false;
    return !!db.prepare("SELECT 1 FROM growth_acceptances WHERE reference=? AND acceptedAt<=?").get(reference,now);
  })??false;
}
