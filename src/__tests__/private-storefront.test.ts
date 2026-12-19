import { describe, expect, it } from "vitest";
import { renderPrivateStorefront, cataloguePreview } from "../commerce/private-storefront.js";

describe("private storefront", () => {
  it("renders each supplied design in catalogue order without activating public actions", () => {
    const names = ["Afterchair","Good Muzzle","Stillroom","Splashlist","Slice Club","Cellfile","Patchbay","Club Calendar","First Circuit","Plotline"];
    names.forEach((name, slot) => {
      const html = cataloguePreview(slot);
      expect(html).toContain(name);
      expect(html).toContain("Private design preview");
      expect(html).toContain("No payment or message will be sent");
    });
    expect(() => cataloguePreview(10)).toThrow();
  });
  it("escapes commercial data and requires a complete direct seller binding", () => {
    const data = { slot: 0, brand: "A < B", seller: "Seller & Co", priceCents: 29900,
      offer: "Review", sample: "Sample", faq: "Question and answer", terms: "48 hours",
      support: "help@example.com", enquiry: "/buyer/business-1/enquiry", checkout: "/buyer/business-1/checkout",
      revision: "rev1", channel: "direct", sellerAccepted: true };
    const html = renderPrivateStorefront(data);
    expect(html).toContain("A &lt; B");
    expect(html).toContain("Seller &amp; Co");
    expect(html).toContain("A$299.00");
    expect(html).toContain("/buyer/business-1/checkout");
    expect(() => renderPrivateStorefront({...data, sellerAccepted:false})).toThrow();
    expect(() => renderPrivateStorefront({...data, checkout:"https://evil.example"})).toThrow();
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DoopAllocator, canvasFingerprint, type DoopAdapter, type DoopConfig } from "../commerce/doop-allocation.js";

it("prepares distinct brands through a disposable allocator without duplicate handlers or overwrites", async () => {
  const home=mkdtempSync(join(tmpdir(),"storefront-test-"));
  const canvases=new Map(["a","b"].map(id=>[id,{frames:[] as Array<{id:string;name:string;html:string}>}]));
  const adapter:DoopAdapter={
    profile:async()=>({id:"owner"}),
    list:async()=>[...canvases.keys()].map(id=>({id,name:id,ownerId:"owner"})),
    read:async id=>structuredClone(canvases.get(id)!),
    create:async()=>{throw Error("No creation");},
    createFrame:async(id,frame)=>{canvases.get(id)!.frames.push({id:"frame-"+id,...frame});}
  };
  const config:DoopConfig={accountId:"owner",implementationAccepted:true,
    slots:[...canvases].map(([canvasId,c])=>({canvasId,fingerprint:canvasFingerprint(c)})),
    creation:{allowed:false,maxAdditional:0,costCents:0,frameCostCents:0}};
  const allocator=new DoopAllocator(home,adapter,()=>config,()=>({revision:"r1"}));
  try {
    for (const [slot,brand] of ["North Studio","South Studio"].entries()) {
      const id=slot===0?"north":"south";
      await allocator.reserve(id);
      const html=renderPrivateStorefront({slot,brand,seller:brand+" Pty Ltd",priceCents:29900,
        offer:"Review <file>",sample:"Example",faq:"Inputs",terms:"Accepted quote",support:"help@example.com",
        enquiry:"/buyer/"+id+"/enquiry",checkout:"/buyer/"+id+"/checkout",revision:"r1",channel:"direct",sellerAccepted:true});
      expect(html).toContain("Review &lt;file&gt;");
      expect(html.match(/id="bound-order"/g)).toHaveLength(1);
      expect(html).not.toContain("order.showModal()");
      await allocator.addFrame(id,"r1",{name:"Desktop",html,width:1440});
      await allocator.addFrame(id,"r1",{name:"Desktop",html,width:1440});
    }
    expect(canvases.get("a")!.frames).toHaveLength(1);
    expect(canvases.get("b")!.frames).toHaveLength(1);
  } finally { rmSync(home,{recursive:true,force:true}); }
});

it("keeps injected brand content out of scripts and rejects mismatched buyer routes", () => {
  const b={slot:0,brand:"$& </script><script>alert(1)</script>",seller:"Seller",priceCents:100,
    offer:"Offer",sample:"Example",faq:"FAQ",terms:"Terms",support:"help@example.com",
    enquiry:"/buyer/a/enquiry",checkout:"/buyer/a/checkout",revision:"r1",channel:"direct" as const,sellerAccepted:true as const};
  const html=renderPrivateStorefront(b);
  expect(html).not.toContain("<script>alert(1)</script>");
  expect(html).toContain("&lt;/script&gt;");
  expect(()=>renderPrivateStorefront({...b,checkout:"/buyer/b/checkout"})).toThrow();
  expect(()=>renderPrivateStorefront({...b,enquiry:"/buyer/a/unknown"})).toThrow();
});
