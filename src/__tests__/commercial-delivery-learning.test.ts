import { expect, it } from "vitest";
import { deliveryRecipeEligible, testDeliveryRecipe } from "../commerce/commercial-delivery-learning.js";

it("requires separate current payment, verified output, transmission and acceptance",()=>{
  const evidence={paid:true,verified:true,transmitted:true,accepted:true,reversed:false};
  expect(deliveryRecipeEligible(evidence)).toBe(true);
  for(const key of ["paid","verified","transmitted","accepted"] as const)
    expect(deliveryRecipeEligible({...evidence,[key]:false})).toBe(false);
  expect(deliveryRecipeEligible({...evidence,reversed:true})).toBe(false);
  expect(testDeliveryRecipe()).toEqual({success:true,failure:true,replay:true});
});
