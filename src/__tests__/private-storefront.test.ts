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
      support: "help@example.com", enquiry: "/buyer/enquiry", checkout: "/buyer/checkout",
      revision: "rev1", channel: "direct", sellerAccepted: true };
    const html = renderPrivateStorefront(data);
    expect(html).toContain("A &lt; B");
    expect(html).toContain("Seller &amp; Co");
    expect(html).toContain("A$299.00");
    expect(html).toContain("/buyer/checkout");
    expect(() => renderPrivateStorefront({...data, sellerAccepted:false})).toThrow();
    expect(() => renderPrivateStorefront({...data, checkout:"https://evil.example"})).toThrow();
  });
});
