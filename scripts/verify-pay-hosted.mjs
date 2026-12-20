import assert from "node:assert/strict";
import { moneyPreview } from "./money-preview.mjs";
const {fixture,origin}=await moneyPreview();
const {checkout,hostedStatus}=await import("../src/dashboard/pay-hosted.ts");
const {walletOverview,updateWallet}=await import("../src/dashboard/pay-wallet.ts");
try {
  const request=(kind,fields={})=>checkout({kind,confirmed:true,...fields},origin);
  process.env.ARCHIPELAGO_PAY_STRIPE_SECRET="sk_live_fixture";
  delete process.env.ARCHIPELAGO_PAY_APPROVED_LIVE;
  assert.equal(hostedStatus(),null);
  updateWallet({kind:"issue",holder:"Wallet owner"});
  for(const live of [false,true]){
    process.env.ARCHIPELAGO_PAY_STRIPE_SECRET=live?"sk_live_fixture":"sk_test_fixture";
    process.env.ARCHIPELAGO_PAY_APPROVED_LIVE="1";
    let session,incorrect=true;
    globalThis.fetch=async(url,options)=>{
      assert.equal(new URL(url).origin,"https://api.stripe.com");
      if(url.endsWith("/customers"))return Response.json({id:"cus_example"});
      if(options.method==="POST"){
        const form=Object.fromEntries(options.body);
        assert.equal(form.customer,"cus_example");
        assert.equal(form.success_url,origin+"/pay");
        assert.ok(options.headers["Idempotency-Key"]);
        session={id:"cs_session",url:"https://checkout.stripe.com/example",mode:form.mode,customer:form.customer,
          livemode:live,client_reference_id:form.client_reference_id,status:"open"};
        return Response.json(session);
      }
      return Response.json({...session,status:"complete",setup_intent:{status:"succeeded",payment_method:{
        customer:"cus_example",type:"card",card:{last4:"4242",brand:"visa"}}},amount_total:2000,currency:"aud",payment_status:"paid",
        payment_intent:{amount_received:incorrect?100:2000,currency:"aud",status:"succeeded",customer:"cus_example"}});
    };
    await request("setup-card");
    await request("check-card",{id:hostedStatus().pending.id});
    assert.equal(hostedStatus().saved.last4,"4242");
    await request("fund-card",{amount:"20.00"});
    await assert.rejects(request("fund-card",{amount:"20.00"}));
    const id=hostedStatus().pending.id;
    await assert.rejects(request("check-card",{id}));
    incorrect=false;
    const result=await request("check-card",{id});
    assert.equal(result.status,live?"captured":"tested");
    assert.equal(walletOverview().balance,0);
    if(live) {
      const body={kind:"deposit",id:crypto.randomUUID(),checkoutId:id,confirmed:true,settled:true,amount:"19.50",detail:"Bank ABC",seed:walletOverview().seedCents,version:null};
      updateWallet(body);
      assert.equal(walletOverview().balance,1950);
      assert.equal(hostedStatus().pending,undefined);
      assert.throws(()=>updateWallet({...body,id:crypto.randomUUID(),detail:"Other",version:body.id}));
    }
  }
  console.log("Mocked checkout setup, capture, settlement and replay passed");
}finally{await fixture.dispose();}
