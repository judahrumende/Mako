// Etsy Open API v3 https://www.etsy.com/openapi/generated/oas/3.0.0.json
// Caller owns approval, spending reservations and durable single-attempt dispatch.
// OAuth scopes: shops_r, listings_r, listings_w. No implicit token refresh.
import { hostEffectDigest, runRuntimeHostEffect } from "../continuity/host-coordinator.js";
export interface EtsyCredentials {
  keystring: string;
  sharedSecret: string;
  accessToken: string;
  shopId: number;
  userId: number;
}

export interface EtsyListing {
  title: string;
  description: string;
  priceCents: number;
  quantity?: number;
  taxonomyId: number;
}

type Row = Record<string, unknown>;

function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Unexpected Etsy response.");
  }
  return value as Row;
}

function id(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Invalid Etsy identifier.");
  }
  return value;
}

// Etsy restricts special characters and their multiplicity. Reject invalid
// titles before creating a durable outbound attempt.
export function validEtsyTitle(title: string) {
  return !!title.trim() && title.length <= 140 &&
    !/[^\p{L}\p{Nd}\p{P}\p{Sm}\p{Zs}™©®]/u.test(title) &&
    [..."%:&+"].every(character => title.indexOf(character) === title.lastIndexOf(character));
}

function draftFields(listing: EtsyListing) {
  const quantity = listing.quantity ?? 1;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10 ||
      !validEtsyTitle(listing.title) || !listing.description.trim() ||
      !Number.isSafeInteger(listing.priceCents) || listing.priceCents < 1) {
    throw new Error("Invalid Etsy listing details.");
  }
  return new URLSearchParams({
    title: listing.title,
    description: listing.description,
    price: (listing.priceCents / 100).toFixed(2),
    taxonomy_id: String(id(listing.taxonomyId)),
    quantity: String(quantity),
    type: "download",
    is_supply: "false",
    who_made: "i_did",
    when_made: "2020_2026",
    should_auto_renew: "false",
  });
}

export function etsyApi(credentials: EtsyCredentials, fetchImpl: typeof fetch = fetch, effectScope = `shop:${credentials.shopId}:${credentials.userId}`) {
  const { shopId, userId, accessToken, keystring, sharedSecret } = credentials;
  const shop = `/shops/${id(shopId)}`;
  const listings = shop + "/listings";
  id(userId);
  if (![keystring, sharedSecret, accessToken].every(v => typeof v === "string" && /^[!-~]+$/.test(v))) {
    throw new Error("Invalid Etsy connection.");
  }

  async function request(path: string, method = "GET", body?: URLSearchParams | FormData) {
    try {
      const perform = async () => {
        const response = await fetchImpl("https://api.etsy.com/v3/application" + path, {
          method, body, redirect: "error", signal: AbortSignal.timeout(30_000),
          headers: { "x-api-key": keystring + ":" + sharedSecret, Authorization: "Bearer " + accessToken },
        });
        if (!response.ok) throw new Error();
        return row(await response.json());
      };
      if (method === "GET") return await perform();
      const payload = body instanceof URLSearchParams ? body.toString() : body ? "multipart" : null;
      const digest = hostEffectDigest({ scope: effectScope, method, path, payload });
      return await runRuntimeHostEffect(`etsy:${digest}`, digest, perform);
    } catch {
      // Neither provider response bodies nor transport errors are safe to display.
      throw new Error(method === "GET" ? "Etsy verification unavailable." : "Etsy write unconfirmed. Check Etsy before proceeding.");
    }
  }

  async function verify() {
    const me = await request("/users/me");
    if (me.user_id !== userId || me.shop_id !== shopId) throw new Error("Etsy account mismatch.");
    const s = await request(shop);
    if (s.shop_id !== shopId || s.user_id !== userId || s.currency_code !== "AUD" ||
        s.shop_location_country_iso !== "AU" || s.is_vacation !== false ||
        s.is_etsy_payments_onboarded !== true || typeof s.shop_name !== "string" || !s.shop_name.trim()) {
      throw new Error("Expected an available Australian Etsy shop with AUD prices and Etsy Payments.");
    }
    return { shopName: s.shop_name };
  }

  function checkIdentity(item: Row, listingId: number) {
    if (item.listing_id !== id(listingId) || item.user_id !== userId || item.shop_id !== shopId ||
        item.listing_type !== "download") throw new Error("Unexpected Etsy listing.");
  }

  async function read(listingId: number) {
    const item = await request("/listings/" + id(listingId));
    checkIdentity(item, listingId);
    return item;
  }

  function checkListing(item: Row, expected?: EtsyListing, state = "draft") {
    if (item.state !== state || item.should_auto_renew !== false ||
        typeof item.quantity !== "number" || !Number.isInteger(item.quantity) ||
        item.quantity < 1 || item.quantity > 10 || (expected && item.quantity !== (expected.quantity ?? 1))) {
      throw new Error("Expected approved Etsy quantity with manual renewal.");
    }
    if (!expected) return;
    const price = row(item.price);
    if (item.title !== expected.title || item.description !== expected.description ||
        item.taxonomy_id !== expected.taxonomyId || item.who_made !== "i_did" ||
        item.when_made !== "2020_2026" || item.is_supply !== false ||
        price.currency_code !== "AUD" || price.divisor !== 100 || price.amount !== expected.priceCents) {
      throw new Error("Etsy listing differs from the approved listing.");
    }
  }

  async function createDraft(listing: EtsyListing) {
    const fields = draftFields(listing);
    await verify();
    const item = await request(listings, "POST", fields);
    const listingId = id(item.listing_id);
    checkIdentity(item, listingId);
    checkListing(item, listing);
    return listingId;
  }

  async function upload(listingId: number, bytes: Uint8Array, kind: "image" | "file") {
    const image = kind === "image";
    const magic = image ? [255, 216, 255] : [37, 80, 68, 70, 45];
    if (bytes.length > 20_000_000 || !magic.every((b, i) => bytes[i] === b)) {
      throw new Error("Invalid Etsy asset.");
    }
    const data = new FormData();
    const name = image ? "preview.jpg" : "download.pdf";
    data.set(kind, new Blob([new Uint8Array(bytes)], { type: image ? "image/jpeg" : "application/pdf" }), name);
    if (!image) data.set("name", name);
    await verify();
    checkListing(await read(listingId));
    const result = await request(`${listings}/${listingId}/${kind}s`, "POST", data);
    if (result.listing_id !== listingId) throw new Error("Unconfirmed Etsy upload.");
    return id(result[`listing_${kind}_id`]);
  }

  function summary(item: Row, listingId: number) {
    checkIdentity(item, listingId);
    const state = item.state;
    if (typeof state !== "string" || !["draft", "active", "inactive", "sold_out", "expired", "removed"].includes(state)) {
      throw new Error("Unconfirmed Etsy listing state.");
    }
    return { state, url: `https://www.etsy.com/listing/${listingId}` };
  }

  async function publish(listingId: number, listing: EtsyListing, imageId: number, fileId: number) {
    draftFields(listing);
    await verify();
    const path = listings + "/" + id(listingId);
    for (const [url, key, expected] of [
      [`/listings/${listingId}/images`, "listing_image_id", id(imageId)],
      [path + "/files", "listing_file_id", id(fileId)],
    ] as const) {
      const { count, results } = await request(url);
      if (count !== 1 || !Array.isArray(results) || results.length !== 1 ||
          row(results[0]).listing_id !== listingId || row(results[0])[key] !== expected) {
        throw new Error("Etsy assets differ from the approved uploads.");
      }
    }
    // Activating a sold-out listing can renew it and incur another fee.
    checkListing(await read(listingId), listing);
    const published = await request(path, "PATCH", new URLSearchParams({
      state: "active", should_auto_renew: "false",
    }));
    checkListing(published, listing, "active");
    return summary(published, listingId);
  }

  return {
    verify, createDraft, publish,
    uploadImage: (listingId: number, jpg: Uint8Array) => upload(listingId, jpg, "image"),
    uploadFile: (listingId: number, pdf: Uint8Array) => upload(listingId, pdf, "file"),
    status: async (listingId: number) => summary(await read(listingId), listingId),
  };
}
