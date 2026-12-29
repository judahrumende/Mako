import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPublicCompetitorPage } from "../commerce/competitor-refresh.js";

const dnsLookup = vi.hoisted(() => vi.fn());
const httpsRequest = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup: dnsLookup }));
vi.mock("node:https", () => ({ request: httpsRequest }));

let home: string;
let previousHome: string | undefined;
let previousFixture: string | undefined;

beforeEach(() => {
  previousHome = process.env.ARCHIPELAGO_HOME;
  previousFixture = process.env.ARCHIPELAGO_FIXTURE_URL;
  delete process.env.ARCHIPELAGO_FIXTURE_URL;
  home = mkdtempSync(join(tmpdir(), "mako-business-asset-reader-"));
  process.env.ARCHIPELAGO_HOME = home;
  dnsLookup.mockReset();
  httpsRequest.mockReset();
  dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = previousHome;
  if (previousFixture === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL;
  else process.env.ARCHIPELAGO_FIXTURE_URL = previousFixture;
  rmSync(home, { recursive: true, force: true });
});

function respondWith(statusCode: number, contentType = "application/ld+json", location?: string) {
  httpsRequest.mockImplementation((_url: unknown, _options: unknown, onResponse: (response: unknown) => void) => {
    const handlers = new Map<string, (error: unknown) => void>();
    const request = {
      once(event: string, handler: (error: unknown) => void) { handlers.set(event, handler); return request; },
      setTimeout() { return request; },
      destroy(error: unknown) { handlers.get("error")?.(error); return request; },
      end() {
        onResponse({ statusCode, headers: { "content-type": contentType, ...(location ? { location } : {}) },
          async *[Symbol.asyncIterator]() {} });
        return request;
      },
    };
    return request;
  });
}

test.each([
  "http://assets.example/catalogue",
  "https://127.0.0.1/private",
  "https://assets.example/catalogue?next=https://other.example/",
  "https://assets.example/%252e%252e/private",
  "https://owner:secret@assets.example/catalogue",
])("the page reader rejects unsupported or unsafe URLs before DNS or HTTPS: %s", async url => {
  await expect(readPublicCompetitorPage(url, new AbortController().signal, () => true)).rejects.toMatchObject({ code: "blocked_url" });
  expect(dnsLookup).not.toHaveBeenCalled();
  expect(httpsRequest).not.toHaveBeenCalled();
});

test("the asset-specific read gate is checked before DNS", async () => {
  await expect(readPublicCompetitorPage("https://assets.example/catalogue", new AbortController().signal, () => false))
    .rejects.toMatchObject({ code: "aborted" });
  expect(dnsLookup).not.toHaveBeenCalled();
  expect(httpsRequest).not.toHaveBeenCalled();
});

test("the page reader rejects a redirect without following its destination", async () => {
  respondWith(302, "text/html", "https://other.example/private");
  await expect(readPublicCompetitorPage("https://assets.example/catalogue", new AbortController().signal, () => true))
    .rejects.toMatchObject({ code: "redirect_blocked" });
  expect(dnsLookup).toHaveBeenCalledTimes(1);
  expect(httpsRequest).toHaveBeenCalledTimes(1);
  expect((httpsRequest.mock.calls[0][0] as URL).href).toBe("https://assets.example/catalogue");
});

test("the page reader rejects unsupported content types", async () => {
  respondWith(200, "application/octet-stream");
  await expect(readPublicCompetitorPage("https://assets.example/catalogue", new AbortController().signal, () => true))
    .rejects.toMatchObject({ code: "unsupported_content" });
  expect(httpsRequest).toHaveBeenCalledTimes(1);
});

test("a changed asset read gate after DNS prevents HTTPS dispatch", async () => {
  let checks = 0;
  await expect(readPublicCompetitorPage("https://assets.example/catalogue", new AbortController().signal, () => ++checks < 2))
    .rejects.toMatchObject({ code: "aborted" });
  expect(dnsLookup).toHaveBeenCalledTimes(1);
  expect(httpsRequest).not.toHaveBeenCalled();
});
