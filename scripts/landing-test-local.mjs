// The landing test, run on the machine of the session that made the change (NXD-Solutions/.github#467, NXD-Solutions/dna#2513; the principal's word, 2026-12-10): a fresh checkout of the
// pull request's own head, then the same run the workflow makes (`landing-test.mjs`): the clusters without a pass at their key are tested, each result is recorded as a `landing-test/<cluster>`
// commit status, and the one comment and the failure notes are rebuilt. It records as the login `gh` is signed in as; admission reads that login when the repository's variable
// `LANDING_TEST_ACCOUNT` names it beside the workflow's bot (`github-actions[bot],<login>`).
//
// Usage: node .claude/scripts/landing-test/landing-test-local.mjs <owner/repo> <pull request number> [--force <cluster>[,<cluster>]]
// From any subscriber: the distribution copies it, with what it imports, to that folder (NXD-Solutions/.github#478). The checkout it tests is the pull request's own, never the folder it runs from.
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from './landing-test.mjs';

const exec = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();

// localRun: the readers and writers are injected, so the suite makes no GitHub call and runs no test. Returns what it tested: { head, login, dir }.
export async function localRun({ repo, number, force = '', env = process.env, gh = (a) => exec('gh', a), git = (a) => exec('git', a), makeDir = () => mkdtempSync(path.join(os.tmpdir(), 'landing-test-')), removeDir = (d) => rmSync(d, { recursive: true, force: true }), chdir = (d) => process.chdir(d), runMain = main, makeNpmrc = (token) => { const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'landing-test-npm-')), '.npmrc'); writeFileSync(file, `//npm.pkg.github.com/:_authToken=${token}\n`, { mode: 0o600 }); return file; } }) {
  const pull = JSON.parse(gh(['api', `repos/${repo}/pulls/${number}`]));
  if (pull.state !== 'open') throw new Error(`the pull request is ${pull.state}: nothing tested`);
  // A fork's code is never run: the check is the API's, not the checkout's.
  if (pull.head.repo?.full_name !== pull.base.repo.full_name) throw new Error('the pull request is from a fork: its code is never run here');
  const head = pull.head.sha;
  const login = gh(['api', 'user', '--jq', '.login']);
  const dir = makeDir();
  const home = process.cwd();
  // The registry token reaches npm through a throwaway user config in its own folder, outside the checkout, removed with it: never a file in the repository, never printed.
  const npmrc = makeNpmrc(gh(['auth', 'token']));
  try {
    // A fresh checkout of the head, by its commit: never a branch name that may have moved, never a clone that holds other work.
    gh(['repo', 'clone', repo, dir, '--', '--no-checkout']);
    git(['-C', dir, 'fetch', '--quiet', 'origin', head]);
    git(['-C', dir, 'checkout', '--quiet', '--detach', head]);
    chdir(dir);
    // npm runs as a child of this process, so it inherits this process's environment, not the one handed to the run.
    process.env.NPM_CONFIG_USERCONFIG = npmrc;
    await runMain({
      ...env, REPO: repo, PR_NUMBER: String(number), HEAD_SHA: head, FORCE_CLUSTERS: force,
      LANDING_TEST_ACCOUNT: env.LANDING_TEST_ACCOUNT || `${login},github-actions[bot]`, LANDING_TEST_POSTER: login,
    });
  } finally {
    delete process.env.NPM_CONFIG_USERCONFIG;
    chdir(home);
    removeDir(dir);
    removeDir(path.dirname(npmrc));
  }
  return { head, login, dir };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [repo, number, flag, force] = process.argv.slice(2);
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo ?? '') || !/^\d+$/.test(number ?? '')) { console.error('usage: node .claude/scripts/landing-test/landing-test-local.mjs <owner/repo> <pull request number> [--force <cluster>[,<cluster>]]'); process.exit(2); }
  await localRun({ repo, number, force: flag === '--force' ? force : '' });
}
