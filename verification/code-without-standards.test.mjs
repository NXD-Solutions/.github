import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCode, decide, plan, apply, run, readTree, listOpenReports, reportTitle, reportBody,
  EXEMPTION_KEY, STANDARDS_DOMAIN, REPORT_PARENT,
} from '../scripts/code-without-standards.mjs';
import { readPrincipalLogin } from '../scripts/org-config.mjs';

// The promise (NXD-Solutions/dna#1387), one test per guarantee. No real gh call anywhere in this suite.

test('code is a file a machine executes or builds, or builds into something it runs, or a CI workflow', () => {
  for (const p of [
    'src/index.ts', 'scripts/run.sh', 'a/b/tool.py', 'server.mjs', '.github/workflows/test.yml', '.github/workflows/x.yaml',
    // What provisions or builds something that runs.
    'infra/bicep/main.bicep', 'infra/main.tf', 'Makefile', 'services/x/Dockerfile', 'Dockerfile.prod',
  ]) {
    assert.equal(isCode(p), true, p);
  }
});

test('documents, reports, data, configuration, the distributed copy and build output are not code', () => {
  for (const p of [
    'README.md', 'reports/week-42.html', 'data/people.json', 'config/app.yml', 'package.json',
    'docker-compose.yml', 'infra/terraform.tfvars', 'Dockerfile.md',
    '.github/PULL_REQUEST_TEMPLATE.md', '.claude/scripts/sync/merge-and-advise.sh', '.claude/commands/dna/sync.md',
    'node_modules/x/index.js', 'dist/index.js', 'types/index.d.ts', 'vendor/lib.js', 'workflows/test.yml',
  ]) {
    assert.equal(isCode(p), false, p);
  }
});

test('a repo is named when it holds code and is not subscribed to the dev standards', () => {
  const d = decide({ repo: 'o/app', paths: ['README.md', 'src/main.ts'], override: undefined });
  assert.deepEqual(d, { repo: 'o/app', status: 'named', example: 'src/main.ts', truncated: false });
});

test('a repo that holds only infrastructure code is named too', () => {
  assert.equal(decide({ repo: 'o/infra', paths: ['README.md', 'infra/bicep/main.bicep'], override: undefined }).status, 'named');
});

test('a repo that holds no code is never named, subscribed or not', () => {
  // Manager-Assistant-Plan's shape: HTML reports, and scripts only in the DNA's distributed copy.
  const paths = ['index.html', 'reports/a.html', '.claude/scripts/sync/x.mjs', 'README.md'];
  assert.equal(decide({ repo: 'o/plan', paths, override: undefined }).status, 'no-code');
  assert.equal(decide({ repo: 'o/empty', paths: [], override: undefined }).status, 'no-code');
  assert.equal(decide({ repo: 'o/plan', paths, override: { domains: [STANDARDS_DOMAIN] } }).status, 'no-code');
});

test('a repo subscribed to the dev standards is not named', () => {
  const d = decide({ repo: 'o/app', paths: ['src/main.ts'], override: { domains: ['security', STANDARDS_DOMAIN] } });
  assert.equal(d.status, 'subscribed');
});

test('a repo receives the dev standards when it builds or consumes enterprise-architecture, by either key name', () => {
  for (const override of [
    { builds: [STANDARDS_DOMAIN] },
    { consumes: [STANDARDS_DOMAIN], builds: [] },
    { domains: [STANDARDS_DOMAIN] },
  ]) {
    assert.equal(decide({ repo: 'o/app', paths: ['src/main.ts'], override }).status, 'subscribed', JSON.stringify(override));
  }
});

test('a repo that only knows of enterprise-architecture, or declares nothing about it, is named', () => {
  for (const override of [{ builds: ['security'], consumes: ['compliance'] }, { builds: [], consumes: [] }, undefined]) {
    assert.equal(decide({ repo: 'o/app', paths: ['src/main.ts'], override }).status, 'named', JSON.stringify(override));
  }
});

test('an excluded repo receives nothing, whatever it declares', () => {
  const d = decide({ repo: 'o/x', paths: ['a.mjs'], override: { exclude: true, consumes: [STANDARDS_DOMAIN] } });
  assert.equal(d.status, 'named');
});

test('an exclusion from the distribution is not an exemption: an excluded repo that holds code is named', () => {
  const d = decide({ repo: 'o/.github', paths: ['scripts/a.mjs'], override: { exclude: true } });
  assert.equal(d.status, 'named');
});

test('an exemption clears the repo, and only with its reason', () => {
  const paths = ['src/main.ts'];
  assert.deepEqual(
    decide({ repo: 'o/app', paths, override: { [EXEMPTION_KEY]: 'a generated mirror; Peter, 2026-10-18' } }),
    { repo: 'o/app', status: 'exempt', reason: 'a generated mirror; Peter, 2026-10-18' },
  );
  for (const reason of ['', '   ', undefined, true, 42]) {
    assert.equal(decide({ repo: 'o/app', paths, override: { [EXEMPTION_KEY]: reason } }).status, 'named', String(reason));
  }
});

test('a file list GitHub cut short counts as holding code, since no-code cannot be shown', () => {
  const d = decide({ repo: 'o/big', paths: ['README.md'], truncated: true, override: undefined });
  assert.deepEqual(d, { repo: 'o/big', status: 'named', example: null, truncated: true });
  assert.equal(decide({ repo: 'o/big', paths: [], truncated: true, override: { domains: [STANDARDS_DOMAIN] } }).status, 'subscribed');
});

test('a repo stays named: an open report is kept, never duplicated and never closed while the repo is named', () => {
  const decisions = [decide({ repo: 'o/app', paths: ['src/main.ts'], override: undefined })];
  assert.deepEqual(plan({ decisions, openReports: { 'o/app': 12 } }), []);
  const first = plan({ decisions, openReports: {} });
  assert.equal(first.length, 1);
  assert.equal(first[0].type, 'open');
  assert.equal(first[0].title, reportTitle('o/app'));
});

test('a report is closed once the repo is subscribed, holds no code, or is exempt, and the comment names the exit', () => {
  const decisions = [
    decide({ repo: 'o/a', paths: ['x.ts'], override: { domains: [STANDARDS_DOMAIN] } }),
    decide({ repo: 'o/b', paths: ['x.html'], override: undefined }),
    decide({ repo: 'o/c', paths: ['x.ts'], override: { [EXEMPTION_KEY]: 'why' } }),
  ];
  const actions = plan({ decisions, openReports: { 'o/a': 1, 'o/b': 2, 'o/c': 3 } });
  assert.deepEqual(actions.map((a) => [a.type, a.number]), [['close', 1], ['close', 2], ['close', 3]]);
  assert.match(actions[0].comment, /receives/);
  assert.match(actions[1].comment, /no code/);
  assert.match(actions[2].comment, /Reason: why/);
});

test('a report follows the issue layout, and says it is a report, not work to build', () => {
  const body = reportBody({ repo: 'o/app', example: 'src/main.ts', truncated: false });
  const order = ['**From session:**', '**The need:**', '## Context', '## What must hold', '**No invariant yet:**', '## Metadata'];
  const at = order.map((h) => body.indexOf(h));
  assert.ok(at.every((i) => i >= 0), 'every part is present');
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in the layout order');
  assert.match(body, /src\/main\.ts/);
});

// A report as the hub finds it: a Task with no label, on no project, assigned to the principal whose decision it
// waits on, a sub-issue of the requirement it reports for (NXD-Solutions/.github#413).
function recordingGh({ failOn } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (failOn && failOn(args)) throw new Error(`gh ${args[0]} ${args[1]} failed: nope`);
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/o/.github/issues/7\n';
    if (args[0] === 'api' && args.includes('--jq')) return '4242\n';
    return '';
  };
  return { gh, calls };
}

const OPEN = [{ type: 'open', repo: 'o/app', title: reportTitle('o/app'), body: 'b' }];
const CLOSE = [{ type: 'close', repo: 'o/old', number: 3, comment: 'c' }];
const CONTEXT = { issuesRepo: 'o/.github', assignee: 'principal-login' };

test('a report is a Task with no label, assigned to the principal, a sub-issue of NXD-Solutions/dna#1387, and on no project', () => {
  const { gh, calls } = recordingGh();
  const done = apply(OPEN, { gh, ...CONTEXT });
  assert.deepEqual(
    calls.find((c) => c[0] === 'issue' && c[1] === 'create'),
    ['issue', 'create', '--repo', 'o/.github', '--title', reportTitle('o/app'), '--body', 'b', '--assignee', 'principal-login'],
  );
  assert.equal(calls.some((c) => c[0] === 'label'), false, 'no label is created');
  assert.deepEqual(calls.filter((c) => c[0] === 'api'), [
    ['api', 'repos/o/.github/issues/7', '-X', 'PATCH', '-f', 'type=Task'],
    ['api', 'repos/o/.github/issues/7', '--jq', '.id'],
    ['api', `repos/${REPORT_PARENT.repo}/issues/${REPORT_PARENT.number}/sub_issues`, '-X', 'POST', '-F', 'sub_issue_id=4242'],
  ]);
  assert.deepEqual(REPORT_PARENT, { repo: 'NXD-Solutions/dna', number: 1387 });
  assert.equal(calls.some((c) => c[0] === 'project'), false, 'on no project: the old work board is retired');
  assert.deepEqual(done, ['opened https://github.com/o/.github/issues/7']);
});

test('the report only informs: carrying out the actions touches only issues', () => {
  const { gh, calls } = recordingGh();
  apply([...OPEN, ...CLOSE], { gh, ...CONTEXT });
  const kinds = new Set(calls.map((c) => `${c[0]} ${c[1]}`));
  assert.deepEqual([...kinds].sort(), [
    `api repos/${REPORT_PARENT.repo}/issues/${REPORT_PARENT.number}/sub_issues`, 'api repos/o/.github/issues/7', 'issue close', 'issue create',
  ]);
});

test('a report that cannot be made a Task under its requirement is closed again, and the failure is loud', () => {
  for (const failing of ['PATCH', '--jq', 'sub_issue_id=4242']) {
    const { gh, calls } = recordingGh({ failOn: (a) => a[0] === 'api' && a.includes(failing) });
    assert.throws(() => apply(OPEN, { gh, ...CONTEXT }), /nope/, failing);
    const close = calls.find((c) => c[0] === 'issue' && c[1] === 'close');
    assert.equal(close?.[2], '7', `${failing}: the new issue is closed`);
  }
});

test('a failing gh call before anything exists is loud and nothing carries on', () => {
  const { gh, calls } = recordingGh({ failOn: (a) => a[0] === 'issue' && a[1] === 'create' });
  assert.throws(() => apply(OPEN, { gh, ...CONTEXT }), /nope/);
  assert.equal(calls.some((c) => c[0] === 'api'), false);
});

test('the principal assigned each report is read from the role configuration, by their own Hub line', () => {
  const config = '| Manifest Steward — the apex | Peter P |\n- **Hub:** Dana D (@dana) — x\n- **Hub:** Peter P (@Peter-P) — y\n';
  assert.equal(readPrincipalLogin(config), 'Peter-P');
  assert.equal(readPrincipalLogin('| Manifest Steward | Nobody |\n- **Hub:** Dana D (@dana) — x\n'), null);
});

test('a list of open issues cut at the limit is refused, since it could hide an open report', () => {
  const issues = Array.from({ length: 200 }, (_, i) => ({ number: i + 1, title: 'unrelated' }));
  assert.throws(() => listOpenReports(() => JSON.stringify(issues), 'o/.github'), /cannot all be read/);
  assert.deepEqual(listOpenReports(() => JSON.stringify([{ number: 4, title: reportTitle('o/app') }]), 'o/.github'), { 'o/app': 4 });
});

test('an empty repo has no files and no code', () => {
  const gh = () => { throw new Error('gh api repos/o/new/git/trees/HEAD failed: Git Repository is empty.'); };
  assert.deepEqual(readTree(gh, 'o/new'), { paths: [], truncated: false });
});

// One organisation, end to end, against a fake gh.
function fakeOrg() {
  const trees = {
    'o/app': ['src/main.ts', 'README.md'],
    'o/plan': ['index.html', '.claude/scripts/x.mjs'],
    'o/lib': ['index.ts'],
    'o/mirror': ['gen.py'],
    'o/.github': ['scripts/a.mjs', '.github/workflows/d.yml'],
    'o/infra': ['bicep/main.bicep'],
  };
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'api' && b === 'orgs/o/repos') return Object.keys(trees).join('\n');
    if (a === 'api' && b.startsWith('repos/') && b.includes('/git/trees/')) {
      const repo = b.replace('repos/', '').replace('/git/trees/HEAD?recursive=1', '');
      return JSON.stringify({ truncated: false, tree: trees[repo].map((path) => ({ type: 'blob', path })) });
    }
    if (a === 'issue' && b === 'list') return JSON.stringify([{ number: 5, title: reportTitle('o/lib') }, { number: 6, title: 'unrelated' }]);
    if (a === 'issue' && b === 'create') return 'https://github.com/o/.github/issues/9';
    if (a === 'api' && args.includes('--jq') && b.startsWith('repos/o/.github/issues/')) return '4242';
    return '';
  };
  return { gh, calls };
}

const registry = {
  overrides: {
    'o/lib': { domains: [STANDARDS_DOMAIN] },
    'o/mirror': { [EXEMPTION_KEY]: 'generated mirror' },
    'o/.github': { exclude: true },
  },
};

test('over a whole organisation: names the unsubscribed coders, clears the rest, closes a report no longer due', () => {
  const { gh, calls } = fakeOrg();
  const r = run({ gh, owner: 'o', issuesRepo: 'o/.github', assignee: 'principal-login', registry, dryRun: false });
  assert.deepEqual(
    Object.fromEntries(r.decisions.map((d) => [d.repo, d.status])),
    { 'o/app': 'named', 'o/plan': 'no-code', 'o/lib': 'subscribed', 'o/mirror': 'exempt', 'o/.github': 'named', 'o/infra': 'named' },
  );
  assert.deepEqual(r.actions.map((a) => `${a.type} ${a.repo}`), ['open o/app', 'close o/lib', 'open o/.github', 'open o/infra']);
  assert.equal(calls.filter((c) => c[0] === 'issue' && c[1] === 'create').length, 3);
});

test('a dry run reports what it would do and calls nothing that writes', () => {
  const { gh, calls } = fakeOrg();
  const r = run({ gh, owner: 'o', issuesRepo: 'o/.github', assignee: 'principal-login', registry, dryRun: true });
  assert.deepEqual(r.done, ['would open o/app', 'would close o/lib', 'would open o/.github', 'would open o/infra']);
  assert.equal(calls.some((c) => (c[0] === 'issue' && c[1] !== 'list') || c[0] === 'project' || c[0] === 'label'), false);
});

// ---- dna#2352: one repo that cannot be read never fails the report (one test per guarantee) ----------------------------------------

import { ghRunner } from '../scripts/code-without-standards.mjs';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A real `gh` on PATH: a script that answers from a table, so ghRunner's own spawn is what the tests exercise.
function fakeGhOnPath({ big = 'o/huge', failing = 'o/gone', cut = 'o/cut' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const script = `#!/usr/bin/env node
const a = process.argv.slice(2).join(' ');
if (a.startsWith('api orgs/o/repos')) { console.log(['o/app', '${big}', '${failing}', '${cut}', 'o/after'].join('\\n')); process.exit(0); }
if (a.includes('/git/trees/')) {
  if (a.includes('${failing}')) { process.exitCode = 1; }
  else if (a.includes('${big}')) {
    const tree = Array.from({ length: 20000 }, (_, i) => ({ type: 'blob', path: 'docs/page-' + i + '-' + 'x'.repeat(40) + '.md' }));
    tree.push({ type: 'blob', path: 'src/last.ts' });
    process.stdout.write(JSON.stringify({ truncated: false, tree }));
  } else if (a.includes('${cut}')) { process.stdout.write(JSON.stringify({ truncated: true, tree: [{ type: 'blob', path: 'README.md' }] })); }
  else { process.stdout.write(JSON.stringify({ truncated: false, tree: [{ type: 'blob', path: 'README.md' }] })); }
} else if (a.startsWith('issue list')) { console.log('[]'); }
`;
  writeFileSync(join(dir, 'gh'), script);
  chmodSync(join(dir, 'gh'), 0o755);
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } };
}

test('G1: a tree is read in full however large: a gh answer over 1 MiB yields the whole tree, and the repo is decided on it', () => {
  const { env } = fakeGhOnPath();
  const gh = ghRunner(env);
  const { paths, truncated } = readTree(gh, 'o/huge');
  assert.equal(truncated, false);
  assert.equal(paths.length, 20001);
  assert.equal(paths.at(-1), 'src/last.ts');
  assert.equal(decide({ repo: 'o/huge', paths, truncated, override: undefined }).status, 'named');
});

function readFakeOrg() {
  const { env } = fakeGhOnPath();
  const r = run({ gh: ghRunner(env), owner: 'o', issuesRepo: 'o/.github', assignee: 'p', registry: {}, dryRun: true });
  return Object.fromEntries(r.decisions.map((d) => [d.repo, d]));
}

test('G2 (b1): a repo whose tree cannot be read, and one whose tree GitHub cut, are each named with their reason', () => {
  const by = readFakeOrg();
  assert.equal(by['o/gone'].status, 'unreadable');
  assert.match(by['o/gone'].reason, /gh api repos\/o\/gone\/git\/trees/);
  assert.equal(by['o/cut'].status, 'named');
  assert.equal(by['o/cut'].truncated, true);
});

test('G2 (b2): every repo after one that could not be read is still decided, and an unreadable repo opens no report', () => {
  const by = readFakeOrg();
  assert.equal(by['o/after'].status, 'no-code');
  const { env } = fakeGhOnPath();
  const r = run({ gh: ghRunner(env), owner: 'o', issuesRepo: 'o/.github', assignee: 'p', registry: {}, dryRun: true });
  assert.equal(r.actions.some((a) => a.repo === 'o/gone'), false);
});

test('G3: the run finishes green whatever the report found, names the unreadable repo, and no job waits on the report', () => {
  const { env, dir } = fakeGhOnPath();
  writeFileSync(join(dir, 'registry.json'), '{}');
  writeFileSync(join(dir, 'config.md'), '- **Hub:** Peter P (@Peter-P) — y\n| Manifest Steward — the apex | Peter P |\n');
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'code-without-standards.mjs');
  const r = spawnSync('node', [script, '--registry', join(dir, 'registry.json'), '--owner', 'o', '--issues-repo', 'o/.github', '--config', join(dir, 'config.md'), '--dry-run'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /o\/gone: unreadable \(.*trees/);
  assert.match(r.stdout, /o\/cut: named \(file list cut by GitHub/);
  assert.match(r.stdout, /o\/after: no-code/);
  const workflow = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'distribute-claude-config.yml'), 'utf8');
  assert.equal(/needs:\s*\[?[^\n]*code-without-standards/.test(workflow), false, 'no job may wait on the report');
});

test('G2 (b1): an unreadable repo keeps its open report: nothing is closed or opened for it, since nothing about it is known', () => {
  const decisions = [{ repo: 'o/gone', status: 'unreadable', reason: 'gh api failed' }];
  assert.deepEqual(plan({ decisions, openReports: { 'o/gone': 7 } }), []);
  assert.deepEqual(plan({ decisions, openReports: {} }), []);
});
