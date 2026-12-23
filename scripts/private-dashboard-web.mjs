import { createDashboardGateway } from "../src/remote/dashboard-gateway.ts";
const origin = process.env.MAKO_DASHBOARD_WEB_ORIGIN;
if (!origin) throw Error("Set MAKO_DASHBOARD_WEB_ORIGIN to the private HTTPS origin.");
const port = Number(process.env.MAKO_DASHBOARD_WEB_PORT ?? 4181);
const dashboardPort = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === dashboardPort) throw Error("Invalid gateway port.");
const server = createDashboardGateway(origin, dashboardPort);
server.listen(port, "127.0.0.1", () => console.log("Private Mako dashboard gateway listening on 127.0.0.1:" + port));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
