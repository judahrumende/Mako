import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const build = workflow.jobs['build-and-test'];
const steps = build.steps;

test('browser checks use a supported sandbox host and bounded suite concurrency', () => {
  assert.equal(build['runs-on'], 'ubuntu-22.04');
  const suite = steps.find(step => typeof step.run === 'string' && step.run.startsWith('pnpm test'));
  assert.ok(suite?.run.includes('--maxWorkers=2'));
  assert.ok(suite?.run.includes('--minWorkers=2'));
});

test('CI runs once for a pull request and on pushes to main', () => {
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.ok(Object.hasOwn(workflow.on, 'pull_request'));
  assert.equal(workflow.concurrency.group, 'archipelago-ci-${{ github.event.pull_request.number || github.ref }}');
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
});

test('CI retains full checks and bounded time for the suite and rehearsals', () => {
  const suite = steps.find(step => typeof step.run === 'string' && step.run.startsWith('pnpm test '));
  assert.ok(suite);
  assert.ok(suite['timeout-minutes'] >= 60 && suite['timeout-minutes'] <= 75);
  assert.ok(build['timeout-minutes'] >= 90 && build['timeout-minutes'] <= 120);
  for (const command of [
    'pnpm run typecheck', 'pnpm build',
    'node scripts/verify-standalone.mjs --fleet --reports',
    'node scripts/verify-commercial-pilot.mjs',
    'node --import tsx scripts/verify-dashboard-audit.mjs',
    'PLAYWRIGHT_ENGINE=webkit pnpm exec vitest run src/__tests__/delegated-business-acceptance.test.ts --maxWorkers=1 --minWorkers=1',
  ]) assert.ok(steps.some(step => step.run === command), command);
  assert.ok(steps.some(step => step.name === 'Check built commands' && step.run.includes('packages/cli/dist/index.js --version')));
  assert.ok(workflow.jobs['security-audit']);
  for (const step of steps) {
    assert.ok(!step['continue-on-error']);
    assert.ok(!step.if, 'Required checks must not be conditional');
  }
  assert.ok(!build['continue-on-error']);
});
