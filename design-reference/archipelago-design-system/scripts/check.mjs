import assert from 'node:assert/strict';
import { formatWorkDuration, presentWork, describeSource } from '../behavior/presentation.mjs';

assert.equal(formatWorkDuration(-1), null);
assert.equal(formatWorkDuration(0), '0s');
assert.equal(formatWorkDuration(161000), '2m 41s');
assert.equal(formatWorkDuration(372000), '6m 12s');
assert.equal(formatWorkDuration(3660000), '1h 1m');
assert.equal(presentWork({ state: 'running', elapsedMs: 161000 }).durationLabel, 'Working for 2m 41s');
assert.equal(presentWork({ state: 'done', elapsedMs: 372000 }).durationLabel, 'Worked for 6m 12s');
for (const state of ['planned', 'queued', 'waiting', 'attention', 'done', 'failed', 'cancelled', 'interrupted']) {
  assert.equal(presentWork({ state }).spinning, false, state);
}
assert.equal(presentWork({ state: 'running', freshness: 'stale' }).label, 'Status unavailable');
assert.equal(presentWork({ state: 'running', freshness: 'stale' }).spinning, false);
assert.equal(presentWork({ state: 'queued', elapsedMs: null }).durationLabel, null);
assert.equal(presentWork({ state: 'toString' }).state, 'unavailable');
assert.equal(describeSource({ access: 'available', kind: 'search-result' }), 'Read unverified');
assert.equal(describeSource({ access: 'available', kind: 'search-result', verifiedRead: true }), 'Verified read');
assert.equal(describeSource({ access: 'available', usedInRun: true }), 'Used in this run');
assert.equal(describeSource({ access: 'blocked', usedInRun: true }), 'Access required');
console.log('Work state, elapsed time, and source provenance checks passed.');
