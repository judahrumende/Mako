import { describe, expect, it, vi } from "vitest";
import { etsyApi } from "../commerce/etsy-api.js";

const credentials = { userId: 1, shopId: 2, accessToken: "token", sharedSecret: "secret", keystring: "key" };
const listing = { title: "Weekly Planner", description: "One printable PDF", taxonomyId: 91, priceCents: 1234 };
const account = { user_id: 1, shop_id: 2 };
const shop = { ...account, shop_name: "Example", currency_code: "AUD", is_vacation: false,
  shop_location_country_iso: "AU", is_etsy_payments_onboarded: true };
const draft = {
  ...account, listing_id: 4, state: "draft", quantity: 1, should_auto_renew: false,
  listing_type: "download", title: listing.title, description: listing.description,
  taxonomy_id: 91, who_made: "i_did", when_made: "2020_2026", is_supply: false,
  price: { amount: 1234, divisor: 100, currency_code: "AUD" },
};
const active = { ...draft, state: "active" };
const image = { listing_id: 4, listing_image_id: 5 };
const file = { listing_id: 4, listing_file_id: 6 };
const images = { count: 1, results: [image] };
const files = { count: 1, results: [file] };

function fixture(...responses: unknown[]) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  });
  const api = etsyApi(credentials, fetchImpl as typeof fetch);
  const writes = () => fetchImpl.mock.calls.filter(([, init]) => init.method !== "GET");
  return { api, writes, fetchImpl };
}

describe("Etsy digital listing adapter", () => {
  it("creates a single manual-renewal download, attaches the two assets and activates the exact draft", async () => {
    const { api, writes, fetchImpl } = fixture(
      account, shop, draft, account, shop, draft, image, account, shop, draft, file,
      account, shop, images, files, draft, active, active,
    );
    const listingId = await api.createDraft(listing);
    const imageId = await api.uploadImage(listingId, Uint8Array.of(255, 216, 255, 217));
    const fileId = await api.uploadFile(listingId, Buffer.from("%PDF-test"));
    const published = await api.publish(listingId, listing, imageId, fileId);
    expect(published).toEqual({ state: "active", url: "https://www.etsy.com/listing/4" });
    expect(await api.status(listingId)).toEqual(published);
    const base = "https://api.etsy.com/v3/application/shops/2/listings";
    expect(writes().map(([url, init]) => [url, init.method])).toEqual([
      [base, "POST"], [base + "/4/images", "POST"], [base + "/4/files", "POST"], [base + "/4", "PATCH"],
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ "x-api-key": "key:secret", Authorization: "Bearer token" });
    }
    const [create, preview, product, publish] = writes().map(([, init]) => init.body);
    expect(Object.fromEntries(create as URLSearchParams)).toMatchObject({
      title: listing.title, price: "12.34", quantity: "1", type: "download", should_auto_renew: "false",
    });
    expect((preview as FormData).get("image")).toMatchObject({ type: "image/jpeg" });
    expect((product as FormData).get("file")).toMatchObject({ type: "application/pdf" });
    expect((product as FormData).get("name")).toBe("download.pdf");
    expect(String(publish)).toBe("state=active&should_auto_renew=false");
  });

  it.each([{ user_id: 9 }, { shop_id: 10 }, { is_vacation: true }, { is_etsy_payments_onboarded: false },
    { currency_code: "USD" }, { shop_location_country_iso: "NZ" }])("blocks an ineligible shop %o", async change => {
    const { api, writes } = fixture(account, { ...shop, ...change });
    await expect(api.createDraft(listing)).rejects.toThrow();
    expect(writes()).toHaveLength(0);
  });

  it("rejects another authenticated account before reading the shop", async () => {
    const { api, fetchImpl } = fixture({ ...account, user_id: 3 });
    await expect(api.verify()).rejects.toThrow(/account mismatch/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([{ title: "Changed" }, { state: "sold_out" }, { quantity: 2 }, { should_auto_renew: true },
    { price: { ...draft.price, amount: 1200 } }, { listing_id: 11 }])("refuses altered drafts %o", async change => {
    const { api, writes } = fixture(account, shop, images, files, { ...draft, ...change });
    await expect(api.publish(4, listing, 5, 6)).rejects.toThrow();
    expect(writes()).toHaveLength(0);
  });

  it.each(["Books & Birds & Plants", "Book 📕", "Book\nTitle"])("rejects unsupported titles before dispatch %s", async title => {
    const { api, fetchImpl } = fixture();
    await expect(api.createDraft({ ...listing, title })).rejects.toThrow(/Invalid Etsy listing/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("flags a published item if the provider unexpectedly enabled renewal", async () => {
    const { api, writes } = fixture(account, shop, images, files, draft, { ...active, should_auto_renew: true });
    await expect(api.publish(4, listing, 5, 6)).rejects.toThrow(/manual renewal/);
    expect(writes()).toHaveLength(1);
  });

  it.each([0, -1, 11, 1.5])("rejects invalid stock %s", async quantity => {
    const { api, fetchImpl } = fixture();
    await expect(api.createDraft({ ...listing, quantity })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("supports a fixed seller-approved batch with manual renewal", async () => {
    const batch = { ...draft, quantity: 10 };
    const offer = { ...listing, quantity: 10 };
    const { api, writes } = fixture(account, shop, batch, account, shop, batch, file,
      account, shop, images, files, batch, { ...batch, state: "active" });
    expect(await api.createDraft(offer)).toBe(4);
    expect((writes()[0][1].body as URLSearchParams).get("quantity")).toBe("10");
    expect(await api.uploadFile(4, Buffer.from("%PDF-test"))).toBe(6);
    expect(await api.publish(4, offer, 5, 6)).toMatchObject({ state: "active" });
  });

  it("blocks unexpected attachments", async () => {
    const { api, writes } = fixture(account, shop, images, { count: 2, results: [file, file] }, draft);
    await expect(api.publish(4, listing, 5, 6)).rejects.toThrow(/assets/);
    expect(writes()).toHaveLength(0);
  });

  it.each([new Error("secret"), new Response("secret", { status: 429 }), new Response("secret")])(
    "does not repeat or expose an ambiguous activation", async response => {
      const { api, writes } = fixture(account, shop, images, files, draft, response, active);
      await expect(api.publish(4, listing, 5, 6)).rejects.toThrow("Etsy write unconfirmed. Check Etsy before proceeding.");
      expect(writes()).toHaveLength(1);
      expect((await api.status(4)).state).toBe("active");
    });
});
