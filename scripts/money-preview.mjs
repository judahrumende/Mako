import { createBrowserFixture } from "./verification-fixture.mjs";

export async function moneyPreview({ multiBusiness = false } = {}) {
  const fixture = await createBrowserFixture({ prefix: "money-graph-", allowPaid: "0" });
  process.env.ARCHIPELAGO_BUSINESS_NAME = "Demo studio";
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  for (const [id, name] of [["chief-of-staff", "Coral"], ["avery", "Avery"], ["sage", "Sage"]]) {
    await createConfiguredAgent({ id, name, instructions: "Review records.", openRouterKey: "fixture" });
  }
  const now = Date.now();
  withFinance(f => {
    f.saveBudget({ seedCents: 50000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
    [0, 29900, 10000, 31000, 28000, 59800, 46000].forEach((amountCents, i) => {
      if (!amountCents) return;
      f.confirm({ reference: "DEMO" + i, agent: i % 2 ? "avery" : "sage", statementId: "DEMO" + i,
        amountCents, receivedAt: now - (6 - i) * 86_400_000 });
    });
  });
  if (multiBusiness) {
    const { createHash } = await import("node:crypto");
    const { join } = await import("node:path");
    const { mkdir, writeFile } = await import("node:fs/promises");
    const name = "Demo north";
    const id = createHash("sha256").update(name.toLowerCase()).digest("hex");
    const directory = join(fixture.fleet, "businesses", id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "name"), name, { mode: 0o600 });
    process.env.ARCHIPELAGO_HOME = directory;
    try {
      await createConfiguredAgent({ id: "chief-of-staff", name: "Harbour", instructions: "Review records.", openRouterKey: "fixture" });
      withFinance(f => f.confirm({ reference: "NORTH01", agent: "chief-of-staff", amountCents: 29900, receivedAt: now, statementId: "demo" }));
    } finally {
      process.env.ARCHIPELAGO_HOME = fixture.fleet;
    }
  }
  const origin = await fixture.listen(createDashboardServer());
  return { fixture, origin };
}

if (process.argv.includes("--serve")) {
  const { fixture, origin } = await moneyPreview({ multiBusiness: process.argv.includes("--businesses") });
  console.log("Demo only", origin);
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, async () => {
    await fixture.dispose();
    process.exit(0);
  });
}
