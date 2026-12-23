import { createServer, request } from "node:http";
import { expect, it } from "vitest";
import { createDashboardGateway } from "../remote/dashboard-gateway.js";

it("forwards the dashboard only through the configured origin and an active owner gate", async () => {
  let linked = true;
  const backend = createServer((req, res) => {
    if (req.url === "/api/owner/devices") { res.writeHead(linked ? 401 : 200).end(); return; }
    res.writeHead(200, { "set-cookie": "session=test; HttpOnly" });
    res.end(req.headers.host + " " + (req.headers.origin ?? ""));
  });
  await new Promise<void>(resolve => backend.listen(0, "127.0.0.1", resolve));
  const port = (backend.address() as {port:number}).port;
  const gateway = createDashboardGateway("https://private.example", port);
  await new Promise<void>(resolve => gateway.listen(0, "127.0.0.1", resolve));
  const gatewayPort = (gateway.address() as {port:number}).port;
  const call = (method: string, origin?: string) => new Promise<{status:number; body:string; cookie?:string[]}>((resolve, reject) => {
    const req = request({hostname:"127.0.0.1",port:gatewayPort,path:"/workspace",method,
      headers:{host:"private.example", ...(origin ? {origin} : {})}}, res => {
      let body = ""; res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({status:res.statusCode!,body,cookie:res.headers["set-cookie"]}));
    }); req.on("error",reject); req.end();
  });
  try {
    expect((await call("POST", "https://evil.example")).status).toBe(403);
    expect((await call("POST")).status).toBe(403);
    const ok = await call("POST", "https://private.example");
    expect(ok.status).toBe(200);
    expect(ok.body).toContain("http://127.0.0.1:");
    expect(ok.cookie?.[0]).toContain("Secure");
    linked = false;
    expect((await call("GET")).status).toBe(503);
  } finally {
    gateway.close(); backend.close();
  }
});
