const workerCommand = /dist\/index\.js work bench-profile-/;

// Parses `ps -axo pid=,ppid=,pcpu=,rss=,command=`. Returns null if any row of this run cannot be trusted.
export function parseProcessSnapshot(text, supervisorPid) {
  const snapshot = { supervisorRssBytes: null, workerCount: 0, workerCpuPercent: 0, workerRssBytes: 0 };
  for (const line of text.split("\n")) {
    const [pid, ppid, cpu, rss, ...command] = line.trim().split(/\s+/);
    const isSupervisor = Number(pid) === supervisorPid;
    if (!isSupervisor && Number(ppid) !== supervisorPid) continue;
    if (!/^\d+(\.\d+)?$/.test(cpu ?? "") || !/^\d+$/.test(rss ?? "") || !command.length) return null;
    if (isSupervisor) snapshot.supervisorRssBytes = Number(rss) * 1024;
    else if (workerCommand.test(command.join(" "))) {
      snapshot.workerCount++;
      snapshot.workerCpuPercent += Number(cpu);
      snapshot.workerRssBytes += Number(rss) * 1024;
    }
  }
  return snapshot.supervisorRssBytes > 0 ? snapshot : null;
}
