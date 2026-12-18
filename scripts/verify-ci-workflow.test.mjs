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
    'PLAYWRIGHT_ENGINE=webkit pnpm exec vitest run src/__tests__/delegated-business-acceptance.test.ts --maxWorkers=1',
  ]) assert.ok(steps.some(step => step.run === command), command);
  assert.ok(steps.some(step => step.name === 'Check built commands' && step.run.includes('packages/cli/dist/index.js --version')));
  assert.ok(workflow.jobs['security-audit']);
  for (const step of steps) {
    assert.ok(!step['continue-on-error']);
  }
  assert.ok(!build['continue-on-error']);
});

test('rehearsals run independently after a completed suite only when prerequisites passed', () => {
  const suite = steps.find(step => step.name === 'Run tests');
  const prerequisites = steps.find(step => step.name === 'Verify CI workflow contract');
  assert.equal(suite.id, 'suite');
  assert.equal(prerequisites.id, 'prerequisites');
  assert.ok(steps.indexOf(prerequisites) < steps.indexOf(suite));
  const rehearsals = [
    'Verify standalone jobs, fleet dispatch, and fleet restore',
    'Rehearse the commercial pilot',
    'Verify dashboard in Chromium',
    'Verify delegated business in WebKit',
  ];
  const condition = "${{ !cancelled() && steps.prerequisites.outcome == 'success' && (steps.suite.outcome == 'success' || steps.suite.outcome == 'failure') }}";
  for (const name of rehearsals) {
    const step = steps.find(step => step.name === name);
    assert.ok(step, name);
    assert.ok(steps.indexOf(step) > steps.indexOf(suite));
    assert.equal(step.if, condition, name);
    assert.ok(!step['continue-on-error'], name);
  }
  for (const step of steps.filter(step => !rehearsals.includes(step.name))) {
    assert.ok(!step.if, 'Prerequisites and suite must use default success gating');
  }
});

test('dependency audits fail CI for high findings in every installed lockfile', () => {
  const audit = workflow.jobs['security-audit'];
  assert.ok(!audit['continue-on-error']);
  const runs = audit.steps.map(step => step.run).filter(Boolean);
  assert.ok(runs.includes('pnpm audit --audit-level=high'));
  assert.ok(runs.includes('npm audit --audit-level=high --prefix design-reference/library/react/checkout'));
  assert.ok(runs.includes('npm audit --audit-level=high --prefix infrastructure/agent-mail'));
  for (const step of audit.steps) assert.ok(!step['continue-on-error']);
});

test('Vitest commands use supported worker options', () => {
  for (const step of steps) {
    if (typeof step.run === 'string' && /(?:pnpm test|vitest run)/.test(step.run)) {
      assert.ok(!step.run.includes('--minWorkers'), step.run);
    }
  }
});
