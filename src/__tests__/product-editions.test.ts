import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { products } from "../commerce/products/index.js";
import { editionsFor } from "../commerce/product-editions.js";
import { fulfilService, verifyService } from "../commerce/service-catalog.js";

describe("fixed product editions",()=>{
  it("builds independent, verified artifacts for all 50 products",()=>{
    expect(products.size).toBe(50);
    const hashes=new Set<string>(), titles=new Set<string>();
    for(const [id,product] of products){
      const editions=editionsFor(id);
      expect(editions.length,id).toBeGreaterThanOrEqual(3);
      for(const {title,summary,input} of editions){
        expect(input,id).not.toBe(product.example);
        expect(summary.length,title).toBeGreaterThan(20);
        expect(titles.has(title),title).toBe(false);
        titles.add(title);
        const file=fulfilService(id,input);
        expect(verifyService(id,input,file),title).toBe(true);
        expect(verifyService(id,input,{...file,content:file.content+"!"}),title).toBe(false);
        const hash=createHash("sha256").update(file.content).digest("hex");
        expect(hashes.has(hash),title).toBe(false);
        hashes.add(hash);
      }
    }
  });
  it("does not expose mutable catalogue data or accept arbitrary media options",()=>{
    expect(editionsFor("__proto__")).toEqual([]);
    editionsFor("bedtime")[0].input="Modified";
    expect(editionsFor("bedtime")[0].input).toBe("Kip");
    expect(()=>fulfilService("bedtime","edition2/Modified")).toThrow();
    expect(fulfilService("bedtime","Remy").content).toContain("heard a tap");
    expect(fulfilService("bedtime","edition1/Remy").content).toContain("heard the rain");
    expect(fulfilService("colouring","edition2/Sky").content).toContain("tiny dots");
    expect(fulfilService("solo-rpg","edition1/Storm").content).toContain("Cross out one oil");
  });
});
