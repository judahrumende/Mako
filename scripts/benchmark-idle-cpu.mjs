const unavailable = reason => ({ known: false, reason });

const counter = value => Number.isSafeInteger(value) && value >= 0;
const wellFormed = sample => counter(sample.userUs) && counter(sample.systemUs) && /^\d+$/.test(sample.atNs);

export function idleSupervisorCpu({ start, end, jobsDrained, activeWorkObserved, invalidProcessSnapshot }) {
  if (!jobsDrained) return unavailable("jobs_not_drained");
  if (invalidProcessSnapshot) return unavailable("invalid_process_snapshot");
  if (activeWorkObserved) return unavailable("active_work_observed");
  if (!start || !end) return unavailable("supervisor_sample_unavailable");
  if (!wellFormed(start) || !wellFormed(end)) return unavailable("malformed_supervisor_sample");
  if (end.userUs < start.userUs || end.systemUs < start.systemUs) return unavailable("negative_cpu_delta");
  const intervalMs = Number(BigInt(end.atNs) - BigInt(start.atNs)) / 1_000_000;
  if (!(intervalMs > 0)) return unavailable("invalid_idle_interval");
  const userMs = (end.userUs - start.userUs) / 1000;
  const systemMs = (end.systemUs - start.systemUs) / 1000;
  const totalMs = userMs + systemMs;
  return { known: true, userMs, systemMs, totalMs, intervalMs, percentOfOneCore: totalMs / intervalMs * 100 };
}

// Preloaded into the measured process. The channel is unreferenced so sampling never keeps it alive.
export const cpuSamplerSource = `
  import { isMainThread } from 'node:worker_threads';
  if (isMainThread && process.send) {
    process.on('message', message => {
      if (message?.type !== 'cpu-sample') return;
      const { user, system } = process.cpuUsage();
      process.send({ type: 'cpu-sample', id: message.id, userUs: user, systemUs: system, atNs: String(process.hrtime.bigint()) });
    });
    process.channel.unref();
  }
`;

let sampleId = 0;
export function requestCpuSample(child, timeoutMs = 2_000) {
  return new Promise(resolve => {
    if (!child.connected) return resolve(null);
    const id = ++sampleId;
    const finish = sample => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("disconnect", onGone);
      resolve(sample);
    };
    const onMessage = message => { if (message?.type === "cpu-sample" && message.id === id) finish(message); };
    const onGone = () => finish(null);
    const timer = setTimeout(onGone, timeoutMs);
    child.on("message", onMessage);
    child.once("disconnect", onGone);
    child.send({ type: "cpu-sample", id }, error => { if (error) finish(null); });
  });
}
