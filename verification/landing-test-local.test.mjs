import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { localRun } from '../scripts/landing-test-local.mjs';
import { testNpm } from '../scripts/landing-test.mjs';
import { passAmong } from '../scripts/cluster-record.mjs';

// Verifies the landing test run on a session's own machine (NXD-Solutions/.github#467): a fresh checkout of the head, recorded as the person, and counted whoever that is.

const pull = (extra = {}) => JSON.stringify({ state: 'open', head: { sha: 'a'.repeat(40), repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } }, ...extra });
const rig = (extra = {}) => {
  const log = { gh: [], git: [], cwd: [], removed: [], env: null };
  const deps = {
    repo: 'o/r', number: 7, env: {},
    gh: (a) => { log.gh.push(a.join(' ')); return a[0] === 'auth' ? 'sekret' : a[1] === 'user' ? 'peter' : a[0] === 'api' ? pull(extra.pull) : ''; },
    git: (a) => { log.git.push(a.join(' ')); return ''; },
    makeNpmrc: (token) => { log.token = token; return '/npm/rc/.npmrc'; }, makeDir: () => '/work/fresh', removeDir: (d) => log.removed.push(d), chdir: (d) => log.cwd.push(d),
    runMain: async (env) => { log.env = env; log.npmrc = process.env.NPM_CONFIG_USERCONFIG; if (extra.fail) throw new Error('the run failed'); },
  };
  return { log, deps };
};

test('the Case: a session runs the test of its pull request in a fresh checkout of the head by its commit, recorded as the person, and the checkout is removed', async () => {
  const { log, deps } = rig();
  const r = await localRun(deps);
  assert.equal(r.head, 'a'.repeat(40));
  assert.ok(log.gh.some((c) => c.startsWith('repo clone o/r /work/fresh')));
  assert.deepEqual(log.git, ['-C /work/fresh fetch --quiet origin ' + 'a'.repeat(40), '-C /work/fresh checkout --quiet --detach ' + 'a'.repeat(40)]);
  assert.equal(log.cwd[0], '/work/fresh', 'the run happens in the fresh checkout');
  assert.deepEqual(log.removed, ['/work/fresh', '/npm/rc']);
  assert.equal(log.env.HEAD_SHA, 'a'.repeat(40));
  assert.equal(log.env.LANDING_TEST_POSTER, 'peter');
  assert.equal(log.env.LANDING_TEST_ACCOUNT, undefined, 'no list of accounts is passed on (NXD-Solutions/.github#490)');
  assert.equal(log.token, 'sekret', 'the signed-in login\'s token is what the registry gets');
  assert.equal(log.npmrc, '/npm/rc/.npmrc', 'npm, a child of this process, reads it from a config outside the checkout');
  assert.equal(process.env.NPM_CONFIG_USERCONFIG, undefined, 'and the setting ends with the run');
  assert.ok(!JSON.stringify(log.env).includes('sekret'), 'the token itself is in no environment variable');
});

test('Mutation: a fork\'s pull request, or one that is not open, is never checked out, and a failed run still removes the checkout', async () => {
  const fork = rig({ pull: { head: { sha: 'b'.repeat(40), repo: { full_name: 'someone/r' } } } });
  await assert.rejects(localRun(fork.deps), /fork/);
  assert.deepEqual(fork.log.git, [], 'nothing was fetched');
  await assert.rejects(localRun(rig({ pull: { state: 'closed' } }).deps), /closed/);
  const failing = rig({ fail: true });
  await assert.rejects(localRun(failing.deps), /the run failed/);
  assert.deepEqual(failing.log.removed, ['/work/fresh', '/npm/rc'], 'the token config is removed too');
});

test('NXD-Solutions/.github#490 Guarantee 1: a pass counts whoever recorded it: the person, the workflow or another member', () => {
  const rec = (creator, id = 1) => ({ context: 'landing-test/a', state: 'success', description: 'passed key=k1 1s', creator, id });
  assert.equal(passAmong([rec('peter')], { cluster: 'a', key: 'k1' }), true, 'a pass the person recorded');
  assert.equal(passAmong([rec('github-actions[bot]')], { cluster: 'a', key: 'k1' }), true, 'a pass the workflow recorded');
  assert.equal(passAmong([rec('a-team-member')], { cluster: 'a', key: 'k1' }), true, 'a pass another member recorded');
});

test('NXD-Solutions/.github#500 Guarantee 1: a cluster\'s test run by the landing test sees the REPO, PR_NUMBER and HEAD_SHA the run received', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cluster-env-'));
  try {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'c', version: '1.0.0', scripts: { test: 'node -e "require(\'fs\').writeFileSync(\'seen.json\', JSON.stringify([process.env.REPO, process.env.PR_NUMBER, process.env.HEAD_SHA]))"' } }));
    const env = { ...process.env, REPO: 'o/r', PR_NUMBER: '7', HEAD_SHA: 'a'.repeat(40) };
    const r = await testNpm(dir, '.', { install: null, minutes: 1, env });
    assert.equal(r.ok, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'seen.json'), 'utf8')), ['o/r', '7', 'a'.repeat(40)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
