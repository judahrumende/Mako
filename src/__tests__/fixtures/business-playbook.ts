import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll,afterEach,beforeEach,vi } from "vitest";
import { createDashboardServer } from "../../dashboard/server.js";
import { agentDirectory } from "../../fleet-paths.js";
import { stateFile } from "../../local-config.js";
import { JobStore } from "../../state/jobs.js";

export function useBusinessPlaybookFixture() {
  let home: string;
  const servers: ReturnType<typeof createDashboardServer>[] = [];
  const oldHome = process.env.ARCHIPELAGO_HOME;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-playbook-"));
    process.env.ARCHIPELAGO_HOME = home;
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    })));
    fs.rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    if (oldHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = oldHome;
  });

  async function start() {
    const server = createDashboardServer();
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port.");
    return `http://127.0.0.1:${address.port}`;
  }

  function insertSucceededJob(id: string, output: string) {
    const db = new Database(stateFile(agentDirectory(id)));
    try {
      new JobStore(db);
      const job = new JobStore(db).enqueue("Prepare a business plan.");
      db.prepare("UPDATE agent_jobs SET state = 'succeeded', output = ? WHERE id = ?").run(output, job);
      return job;
    } finally {
      db.close();
    }
  }

  return { start, insertSucceededJob, get home() { return home; }, servers };
}
