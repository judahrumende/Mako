const WORK_STATES = Object.freeze({
  running: ['Working', 'spinner', 'In progress', 'Working for'],
  waiting: ['Waiting', 'clock', 'In progress', ''],
  attention: ['Needs you', 'dot', 'Needs you', ''],
  queued: ['Queued', 'ring', 'Planned', ''],
  planned: ['Planned', 'dashed-ring', 'Planned', ''],
  done: ['Completed', 'check', 'Closed', 'Worked for'],
  failed: ['Failed', 'cross', 'Closed', 'Failed after'],
  cancelled: ['Cancelled', 'minus', 'Closed', 'Cancelled after'],
  interrupted: ['Interrupted', 'minus', 'Closed', 'Interrupted after'],
  unavailable: ['Status unavailable', 'clock', '', '']
});

export function formatWorkDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return null;
  const total = Math.floor(milliseconds / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function presentWork({ state, freshness = 'current', elapsedMs, reason }) {
  const key = freshness === 'current' && Object.hasOwn(WORK_STATES, state) ? state : 'unavailable';
  const [label, mark, group, durationPrefix] = WORK_STATES[key];
  const duration = formatWorkDuration(elapsedMs);
  return {
    state: key,
    style: key === 'interrupted' ? 'cancelled' : key,
    label,
    mark,
    group: group || null,
    spinning: key === 'running',
    reason: reason || null,
    duration,
    durationLabel: duration && durationPrefix ? `${durationPrefix} ${duration}` : null
  };
}

export function describeSource({ access, verifiedRead, usedInRun, kind }) {
  if (access === 'blocked') return 'Access required';
  if (access === 'stale') return 'Last confirmed';
  if (access !== 'available') return 'Source unavailable';
  if (usedInRun) return 'Used in this run';
  if (verifiedRead) return 'Verified read';
  if (kind === 'search-result') return 'Read unverified';
  if (kind === 'artifact') return 'Generated output';
  return 'Attached';
}
