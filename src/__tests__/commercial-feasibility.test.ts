import {expect,it} from "vitest";
import {calculateCommercialFeasibility} from "../commerce/commercial-feasibility.js";

const now=1_700_000_000_000;
const evidence=<T>(value:T)=>({value,source:"isolated cohort",observedAt:now});
const base=()=>({now,deadline:now+86_400_000,targetCents:1_000_000,settledCents:0,
  priceUsdCents:evidence(250_000),reachableBuyers:evidence(20),
  conversion:evidence({exposed:10,paid:2}),deliverySlots:evidence(3),settlementDelayMs:evidence(3_600_000)});

it("shows required orders and a conditional ceiling limited by observed conversion and delivery",()=>{
  const result=calculateCommercialFeasibility(base());
  expect(result.requiredOrders).toBe(4);
  expect(result.ceilingCents).toBe(750_000);
  expect(result.limitingFactor).toBe("delivery");
  expect(result.shortfallCents).toBe(250_000);
  expect(result.sample).toEqual({exposed:10,paid:2});
  expect(result.nextTest).toContain("delivery");
});

it("keeps missing evidence unknown and zero observed conversion distinct from no sample",()=>{
  expect(calculateCommercialFeasibility({...base(),deliverySlots:null}).ceilingCents).toBeNull();
  expect(calculateCommercialFeasibility({...base(),conversion:evidence({exposed:0,paid:0})}).ceilingCents).toBeNull();
  expect(calculateCommercialFeasibility({...base(),conversion:evidence({exposed:10,paid:0})}).ceilingCents).toBe(0);
});

it("accounts for settlement after the deadline and permits settlement exactly at cutoff",()=>{
  const input=base();
  expect(calculateCommercialFeasibility({...input,settlementDelayMs:evidence(86_400_001)}).ceilingCents).toBe(0);
  expect(calculateCommercialFeasibility({...input,settlementDelayMs:evidence(86_400_000)}).ceilingCents).toBe(750_000);
});

it("rejects invalid or future evidence without inventing revenue",()=>{
  const input=base();
  expect(calculateCommercialFeasibility({...input,conversion:evidence({exposed:2,paid:3})}).ceilingCents).toBeNull();
  expect(calculateCommercialFeasibility({...input,priceUsdCents:{...input.priceUsdCents,observedAt:now+1}}).requiredOrders).toBeNull();
  expect(calculateCommercialFeasibility({...input,settledCents:null}).requiredOrders).toBeNull();
});

it("preserves historical conversion counts without projecting stale or undated observations",()=>{
  const input=base(),age=30*86400000;
  const conversion=input.conversion;
  expect(calculateCommercialFeasibility({...input,conversion:{...conversion,observedAt:now-age+1}}).ceilingCents).toBe(750000);
  for(const observedAt of [now-age,now-age-1,0,now+1]){
    const result=calculateCommercialFeasibility({...input,conversion:{...conversion,observedAt}});
    expect(result.ceilingCents).toBeNull();
    expect(result.missing).toContain("current observed conversion sample");
    if(observedAt===now-age)expect(result.sample).toEqual({exposed:10,paid:2});
  }
});

it("keeps an unrepresentable scenario readable when a later price changes",()=>{
  const result=calculateCommercialFeasibility({...base(),priceUsdCents:evidence(Number.MAX_SAFE_INTEGER)});
  expect(result.ceilingCents).toBeNull();
  expect(result.scenarioOrders).toBeNull();
  expect(result.missing).toContain("scenario amount within safe range");
});
