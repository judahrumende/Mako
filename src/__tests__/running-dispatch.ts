import { withExecutionSlot, withWorkerLock } from "../dispatch-lock.js";
import { fleetDirectory, initializeAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { dispatchQueue } from "../supervisor.js";

type Scan = (dispatch?: typeof dispatchQueue) => ReturnType<typeof dispatchQueue>;

export async function withRunningDispatch(ids: string[], check: (scan: Scan) => Promise<void>) {
  const id = "running";
  const directory = await initializeAgent(id, "Local fixture.");
  const occupied = await withWorkerLock(directory, () => withExecutionSlot(fleetDirectory(), async () => {
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const start = Date.now();
      jobs.enqueue("Local draft.", start);
      const job = jobs.claim(start, start + 600_000);
      if (!job) throw new Error("Fixture job was not claimed.");
      await check((dispatch = dispatchQueue) => {
        jobs.observe(job);
        return dispatch([id, ...ids], "supervisor");
      });
      jobs.complete(job, "Local draft.");
      return true;
    } finally { db.close(); }
  }));
  if (!occupied) throw new Error("Fixture worker failed to acquire an execution slot.");
}
