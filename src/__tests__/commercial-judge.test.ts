import {it,expect} from "vitest";
import {judgeTrials,judgePortfolio} from "../commerce/commercial-judge.js";

it("compares only like-for-like outcomes and abstains on weak or unresolved evidence",()=>{
  const now=48*3600_000;
  const trials=[1,2].map(id=>({id,startedAt:0,closedAt:null,offers:2,minutes:60,pending:0,
    market:"AU",channel:"buyer-requests" as const,offerVersion:"standard" as const,
    businessCeilingMills:1000,timeLimitMinutes:60,buyerIdentityComplete:true,uniquePermittedExposures:2}));
  const results={reconciled:true,unallocatedCash:0,unallocatedLabor:0,unallocatedPurchases:0,missingTax:[],
    experimentEconomics:[1,2].map(id=>({id,hypothesis:"trial",customers:1,acquisitionCents:0,
      ownerMinutes:60,acquisitionCostPerCustomerCents:0,contributionBeforeSharedCostsCents:id*100}))};
  expect(judgeTrials(results,trials,now)).toMatchObject({winner:2,analysis:{uncertainty:expect.any(String),
    sensitivity:expect.any(String),cheapestNextTest:expect.any(String)}});
  expect(judgeTrials(results,trials,now-1).winner).toBeNull();
  expect(judgeTrials({...results,reconciled:false},trials,now).winner).toBeNull();
  expect(judgeTrials({...results,unallocatedCash:1},trials,now).winner).toBeNull();
  for(const change of [{minutes:5},{pending:1},{offers:3}]){
    expect(judgeTrials(results,[trials[0],{...trials[1],...change}],now).winner).toBeNull();
  }
  const versioned=[
    {...trials[0],market:"AU",channel:"buyer-requests",offerVersion:"standard",businessCeilingMills:1000,timeLimitMinutes:60},
    {...trials[1],market:"AU",channel:"buyer-requests",offerVersion:"focused",businessCeilingMills:1000,timeLimitMinutes:60}
  ];
  expect(judgeTrials(results,versioned,now).winner).toBeNull();
  expect(judgeTrials(results,[versioned[0],{...versioned[1],offerVersion:"standard"}],now).winner).toBe(2);
  expect(judgeTrials(results,[versioned[0],{...versioned[1],offerVersion:"standard",businessCeilingMills:2000}],now).winner).toBeNull();
  expect(judgeTrials(results,[versioned[0],{...versioned[1],offerVersion:"standard",market:"NZ"}],now).winner).toBeNull();
  for(const field of ["market","channel","offerVersion","businessCeilingMills","timeLimitMinutes"] as const){
    expect(judgeTrials(results,[{...trials[0],[field]:undefined},{...trials[1],[field]:undefined}],now).winner).toBeNull();
  }
  expect(judgeTrials(results,[{...trials[0],buyerIdentityComplete:false},{...trials[1],buyerIdentityComplete:false}],now).winner).toBeNull();
  expect(judgeTrials(results,[{...trials[0],uniquePermittedExposures:undefined},{...trials[1],uniquePermittedExposures:undefined}],now).winner).toBeNull();
  results.experimentEconomics[1].contributionBeforeSharedCostsCents=100;
  expect(judgeTrials(results,trials,now).winner).toBeNull();
});

it("describes the selected largest comparable cohort rather than the first trial",()=>{
  const now=48*3600_000;
  const trials=[
    {id:1,startedAt:0,closedAt:null,offers:1,minutes:30,pending:0,market:"NZ",channel:"partners" as const,
      offerVersion:"focused" as const,businessCeilingMills:500,timeLimitMinutes:30,buyerIdentityComplete:true,uniquePermittedExposures:1},
    ...[2,3].map(id=>({id,startedAt:0,closedAt:null,offers:2,minutes:60,pending:0,market:"AU",channel:"buyer-requests" as const,
      offerVersion:"standard" as const,businessCeilingMills:1000,timeLimitMinutes:60,buyerIdentityComplete:true,uniquePermittedExposures:2}))
  ];
  const results={reconciled:true,unallocatedCash:0,unallocatedLabor:0,unallocatedPurchases:0,missingTax:[],
    experimentEconomics:[{id:1,customers:1,contributionBeforeSharedCostsCents:500},
      {id:2,customers:1,contributionBeforeSharedCostsCents:300},{id:3,customers:1,contributionBeforeSharedCostsCents:100}]};
  expect(judgeTrials(results,trials,now)).toMatchObject({winner:2,analysis:{compared:{market:"AU",channel:"buyer-requests",
    offerVersion:"standard",exposures:2,minutes:60}}});
});

it("keeps the production portfolio Judge on hold until explicit scoped buyer exposure facts arrive",()=>{
  const now=48*3600_000;
  const results={reconciled:true,unallocatedCash:0,unallocatedLabor:0,unallocatedPurchases:0,missingTax:[],
    experimentEconomics:[1,2].map(id=>({id,customers:1,contributionBeforeSharedCostsCents:id*100}))};
  const inputs=[1,2].map(id=>({key:"demand:"+id,name:"Trial "+id,brief:"Evidence",startedAt:0,endedAt:now,
    exposure:2,netCents:id*100,pending:false,completed:true,priority:0,evidence:"Fixture",orders:1,minutes:60,
    market:"AU",channel:"buyer-requests" as const,offerVersion:"standard" as const,costCapMills:1000,timeLimitMinutes:60}));
  expect(judgePortfolio(results,inputs,now).winner).toBeNull();
  const valid=inputs.map(input=>({...input,buyerIdentityComplete:true,uniquePermittedExposures:2}));
  expect(judgePortfolio(results,valid,now).winner).toBe(2);
});
