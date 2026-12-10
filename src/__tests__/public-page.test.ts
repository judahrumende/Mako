import { createServer, request as localRequest } from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { expect, it, vi } from "vitest";
import { readPublicPage } from "../integrations/public-page.js";

it("bounds public page reads, rechecks redirects, and uses a pinned public address", async () => {
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url!);
    switch (request.url) {
      case "/redirect":
        response.writeHead(302, { Location: "/text" });
        response.end();
        break;
      case "/large":
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("x".repeat(151_000));
        break;
      case "/binary":
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        response.end("Not supported");
        break;
      case "/compressed":
        response.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip" });
        response.end("Not supported");
        break;
      default:
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("Public business catalogue ".repeat(300));
    }
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const local = server.address();
    if (!local || typeof local === "string") throw new Error("Missing fixture address.");
    const origin = `http://127.0.0.1:${local.port}`;
    const source = (pathname: string) => `https://catalogue.example.com/${pathname}`;
    const lookup = vi.spyOn(dns, "lookup").mockImplementation(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.spyOn(https, "request").mockImplementation((destination, options, callback) => {
      expect(options.rejectUnauthorized).toBe(true);
      expect(options.signal).toBeInstanceOf(AbortSignal);
      options.lookup("catalogue.example.com", {}, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toBe("93.184.216.34");
        expect(family).toBe(4);
      });
      return localRequest(origin + new URL(String(destination)).pathname, { signal: options.signal }, callback);
    });
    const check = () => {};
    const read = (pathname: string, permitted = [source(pathname)]) => readPublicPage(source(pathname), permitted, check);
    expect(await read("redirect", [source("redirect"), source("text")])).toMatchObject({ accessedUrl: source("text") });
    expect((await read("text")).excerpt).toHaveLength(6000);
    expect(requested).toEqual(["/redirect", "/text", "/text"]);
    await expect(read("redirect")).rejects.toMatchObject({ status: "blocked" });
    expect(requested).toEqual(["/redirect", "/text", "/text", "/redirect"]);
    await expect(read("large")).rejects.toMatchObject({ status: "failed" });
    await expect(read("binary")).rejects.toMatchObject({ status: "failed" });
    await expect(read("compressed")).rejects.toMatchObject({ status: "failed" });
    const count = requested.length;
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }, { address: "192.168.1.5", family: 4 }]);
    await expect(read("text")).rejects.toMatchObject({ status: "blocked" });
    await expect(read("text", [])).rejects.toMatchObject({ status: "blocked" });
    expect(requested).toHaveLength(count);
    for (const url of ["https://localhost/", "https://catalogue.example.com:8443/", "https://user:pass@catalogue.example.com/", "ftp://catalogue.example.com/"]) {
      await expect(readPublicPage(url, [url], check)).rejects.toMatchObject({ status: "blocked" });
    }
    expect(requested).toHaveLength(count);
  } finally {
    vi.restoreAllMocks();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});
