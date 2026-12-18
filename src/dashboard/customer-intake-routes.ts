import { createServer, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  IntakeError, inviteIntake, revokeIntake, openIntake, intakeView, uploadIntake,
  acceptIntakeReport, intakeAction, intakeValidation, intakeInvoice, intakeDownload, intakePort, saveIntakePort, reviewIntake, type IntakeDelivery,
} from "../customer-intake.js";
import { localHost, sameLocalOrigin, readJsonBody, send, sendJson, type RouteContext } from "./dashboard-http.js";

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new IntakeError(400, "Invalid request.");
  return value as Record<string, unknown>;
}
function cookie(request: IncomingMessage) {
  return request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith("intake_session="))?.slice(15);
}
const fail = (response: RouteContext["response"], error: unknown) => {
  if (error instanceof IntakeError) return sendJson(response, error.status, { error: error.message });
  return sendJson(response, 503, { error: "Intake is unavailable. Check the saved state before retrying." });
};

export function customerIntakePilot(delivery?: IntakeDelivery) {
  let listener: ReturnType<typeof createServer> | undefined;
  let address: Promise<string> | undefined;
  function start() {
    if (address) return address;
    const port = intakePort();
    listener = createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
      void handle({ request, response, pathname, searchParams });
    });
    address = new Promise((resolve, reject) => {
      listener!.once("error", reject);
      listener!.listen(port, "127.0.0.1", () => {
        const bound = listener!.address();
        if (!bound || typeof bound === "string") return reject(new Error("No local intake listener."));
        saveIntakePort(bound.port);
        resolve(`http://127.0.0.1:${bound.port}`);
      });
    });
    return address;
  }
  async function handle({ request, response, pathname, searchParams }: RouteContext) {
    if (!localHost(request)) return sendJson(response, 404, { error: "Record unavailable." });
    try {
      if (request.method === "GET" && pathname === "/customer-intake") {
        return send(response, 200, await readFile(resolve("src/dashboard/public/customer-intake.html")), "text/html; charset=utf-8");
      }
      if (request.method === "GET" && ["/customer-intake.js", "/customer-intake.css", "/workspace-theme.css", "/workspace-theme.js"].includes(pathname)) {
        const type = pathname.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
        return send(response, 200, await readFile(resolve("src/dashboard/public", pathname.slice(1))), type);
      }
      if (request.method === "GET" && pathname === "/api/customer-intake") return sendJson(response, 200, await intakeView(cookie(request)));
      if (request.method === "GET" && pathname === "/api/customer-intake/validation") return sendJson(response, 200, await intakeValidation(cookie(request)));
      if (request.method === "GET" && pathname === "/api/customer-intake/invoice") return sendJson(response, 200, await intakeInvoice(cookie(request)));
      if (request.method === "GET" && pathname === "/api/customer-intake/download") {
        const format = searchParams.get("format");
        const result = await intakeDownload(cookie(request), format, searchParams.get("revision"));
        response.setHeader("Content-Disposition", `attachment; filename="supplier-audit.${format === "printable" ? "txt" : format}"`);
        return send(response, 200, result, "text/plain; charset=utf-8");
      }
      if (request.method === "POST" && pathname.startsWith("/api/customer-intake/")) {
        if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Local origin required." });
        const input = fields(await readJsonBody(request, 360_000));
        if (pathname === "/api/customer-intake/session") {
          const session = await openIntake(input.token, input.code);
          response.setHeader("Set-Cookie", `intake_session=${session}; HttpOnly; SameSite=Strict; Path=/api/customer-intake; Max-Age=1800`);
          return sendJson(response, 200, { opened: true });
        }
        if (pathname === "/api/customer-intake/acceptance") return sendJson(response, 200, await acceptIntakeReport(cookie(request), input));
        if (pathname === "/api/customer-intake/upload") return sendJson(response, 200, await uploadIntake(cookie(request), input));
        if (pathname === "/api/customer-intake/request") return sendJson(response, 200, await intakeAction(cookie(request), input));
      }
      return sendJson(response, 404, { error: "Record unavailable." });
    } catch (error) { return fail(response, error); }
  }
  if (delivery && intakePort()) void start().catch(() => {});
  return {
    async owner({ request, response, pathname }: RouteContext): Promise<void | false> {
      if (pathname !== "/api/customer-intake/owner") return false;
      if (!delivery || request.method !== "POST" || !sameLocalOrigin(request)) {
        return sendJson(response, 404, { error: "Record unavailable." });
      }
      try {
        const input = fields(await readJsonBody(request));
        if (input.action === "ready") return sendJson(response, 200, { origin: await start() });
        if (input.action === "review" && typeof input.id === "string") return sendJson(response, 200, reviewIntake(input.id));
        if (input.action === "revoke" && typeof input.id === "string") return sendJson(response, 200, revokeIntake(input.id));
        if (input.action === "invite" && typeof input.leadId === "string" && typeof input.orderId === "string") {
          return sendJson(response, 200, await inviteIntake({ leadId: input.leadId, orderId: input.orderId }, await start(), delivery));
        }
        return sendJson(response, 400, { error: "Choose an intake action." });
      } catch (error) { return fail(response, error); }
    },
    close() { listener?.close(); listener?.closeAllConnections(); },
  };
}
