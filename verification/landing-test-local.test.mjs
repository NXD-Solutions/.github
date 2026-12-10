import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localRun } from '../scripts/landing-test-local.mjs';
import { passAmong, accountsOf } from '../scripts/cluster-record.mjs';

// Verifies the landing test run on a session's own machine (NXD-Solutions/.github#467): a fresh checkout of the head, recorded as the person, read as a trusted account.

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
  assert.equal(log.env.LANDING_TEST_ACCOUNT, 'peter,github-actions[bot]');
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

test('the repository variable names the accounts whose records admission reads: the bot and the person, and no other login', () => {
  const rec = (creator, id = 1) => ({ context: 'landing-test/a', state: 'success', description: 'passed key=k1 1s', creator, id });
  const account = 'github-actions[bot],peter';
  assert.deepEqual(accountsOf(account), ['github-actions[bot]', 'peter']);
  assert.equal(passAmong([rec('peter')], { cluster: 'a', key: 'k1', account }), true, 'a pass the person recorded');
  assert.equal(passAmong([rec('github-actions[bot]')], { cluster: 'a', key: 'k1', account }), true, 'a pass the workflow recorded');
  assert.equal(passAmong([rec('mallory')], { cluster: 'a', key: 'k1', account }), false, 'another login is not read');
  assert.equal(passAmong([rec('peter')], { cluster: 'a', key: 'k1', account: 'github-actions[bot]' }), false, 'with no variable, only the bot is read, as before');
});
