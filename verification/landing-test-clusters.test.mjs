import { test } from 'node:test';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { graphAt } from '../scripts/cluster-read.mjs';
import assert from 'node:assert/strict';
import { EVERY_SUBSCRIBER } from '../scripts/caller-workflows.mjs';
import { isDistributed, findClusters, clusterGraph, usesOf, runOrder, isRootMarkdown, ROOT } from '../scripts/clusters.mjs';
import { describe, parse, passAmong, contextOf, DESCRIPTION_MAX } from '../scripts/cluster-record.mjs';
import { planOf, runClusters, trackedFiles } from '../scripts/landing-test.mjs';

// The promise (NXD-Solutions/.github#467 and NXD-Solutions/dna#2513), one test per guarantee of this slice, its Case and its Mutation: the cluster key and the per-cluster record. Fixture
// reads only: no GitHub call, no test started. That the workflow does what these say is the run of the workflow on a scratch repository, recorded on the issue.

const ACCOUNT = 'github-actions[bot]';
const pkg = (extra = {}) => JSON.stringify({ name: 'x', scripts: { test: 'node --test' }, ...extra });
// A repository: files by path, each with its blob id taken from its content so a change moves it.
const repoOf = (files) => {
  const entries = Object.entries(files).map(([path, text]) => ({ path, blob: `blob:${Buffer.from(String(text)).toString('hex')}` }));
  const manifests = Object.fromEntries(Object.entries(files).filter(([p]) => p === 'package.json' || p.endsWith('/package.json')).map(([p, t]) => [p === 'package.json' ? ROOT : p.slice(0, -'/package.json'.length), t]));
  return { entries, manifests };
};
const graphOf = (files, runtime = 'node24') => clusterGraph({ ...repoOf(files), runtime });
const BASE = {
  'package.json': JSON.stringify({ name: 'root', private: true }),
  'package-lock.json': 'lock one',
  'README.md': 'readme',
  'apps/web/package.json': pkg({ name: '@x/web', dependencies: { '@x/lib': '1.0.0' } }),
  'apps/web/src/a.ts': 'a one',
  'packages/lib/package.json': pkg({ name: '@x/lib' }),
  'packages/lib/src/l.ts': 'l one',
  'services/tasks/package.json': pkg({ name: '@x/tasks' }),
  'services/tasks/src/t.ts': 't one',
  'tools/script.sh': 'echo one',
};
const keys = (files, runtime) => Object.fromEntries(Object.entries(graphOf(files, runtime)).map(([c, g]) => [c, g.key]));
const changed = (before, after) => Object.keys(before).filter((c) => before[c] !== after[c]).sort();

test('a cluster is each folder with its own build manifest, found by one search and never declared; the root is none, and a repository with no manifest below its root is one cluster', () => {
  assert.deepEqual(findClusters(repoOf(BASE).entries), ['apps/web', 'packages/lib', 'services/tasks']);
  assert.deepEqual(findClusters(repoOf({ 'package.json': pkg(), 'src/a.ts': 'a' }).entries), [ROOT]);
  assert.deepEqual(findClusters(repoOf({ 'src/a.ts': 'a' }).entries), [ROOT]);
});

test('Guarantee 2 (selection): a change to a cluster\'s own file moves its key and no other; a change to a cluster it uses moves its key too', () => {
  const before = keys(BASE);
  assert.deepEqual(changed(before, keys({ ...BASE, 'services/tasks/src/t.ts': 't two' })), ['services/tasks']);
  // apps/web depends on @x/lib: a change to lib reruns both, never tasks.
  assert.deepEqual(changed(before, keys({ ...BASE, 'packages/lib/src/l.ts': 'l two' })), ['apps/web', 'packages/lib']);
  assert.deepEqual(changed(before, keys({ ...BASE, 'apps/web/src/a.ts': 'a two' })), ['apps/web'], 'a cluster does not move the one it uses');
});

test('Mutation of Guarantee 2: a key that ignored a used cluster, the test command or the runtime would leave a changed cluster with a stale pass', () => {
  const before = keys(BASE);
  assert.ok(changed(before, keys({ ...BASE, 'packages/lib/src/l.ts': 'l two' })).includes('apps/web'), 'the used cluster is in the key');
  assert.deepEqual(changed(before, keys({ ...BASE, 'services/tasks/package.json': pkg({ name: '@x/tasks', scripts: { test: 'node --test --other' } }) })), ['services/tasks'], 'the test command');
  assert.deepEqual(changed(before, keys(BASE, 'node22')), ['apps/web', 'packages/lib', 'services/tasks'], 'the runtime version moves every key');
  assert.deepEqual(changed(before, keys({ ...BASE, 'package-lock.json': 'lock two' })), ['apps/web', 'packages/lib', 'services/tasks'], 'the lockfile is an input to every cluster');
});

test('Guarantee 2 (files in no cluster): a changed file in no cluster runs every cluster, except a Markdown file at the repository root, which runs none', () => {
  const before = keys(BASE);
  assert.deepEqual(changed(before, keys({ ...BASE, 'tools/script.sh': 'echo two' })), ['apps/web', 'packages/lib', 'services/tasks']);
  assert.deepEqual(changed(before, keys({ ...BASE, 'README.md': 'a new readme' })), []);
  assert.deepEqual(changed(before, keys({ ...BASE, 'NEW.MD': 'added' })), [], 'a Markdown file at the root, any case');
  assert.equal(isRootMarkdown('docs/guide.md'), false, 'a Markdown file in a folder is a file in no cluster, and an input');
  assert.deepEqual(changed(before, keys({ ...BASE, 'docs/guide.md': 'new' })), ['apps/web', 'packages/lib', 'services/tasks']);
  // Inside a cluster's folder every file counts, Markdown included: tests there read promise files.
  assert.deepEqual(changed(before, keys({ ...BASE, 'services/tasks/PROMISE.md': 'p' })), ['services/tasks']);
});

test('a dependency the key cannot read makes the cluster rerun on every change: an unparseable manifest, or a file: path that leaves the repository', () => {
  const broken = { ...BASE, 'services/tasks/package.json': '{ not json' };
  const before = keys(broken);
  assert.deepEqual(changed(before, keys({ ...broken, 'apps/web/src/a.ts': 'a two' })), ['apps/web', 'services/tasks'], 'the unreadable cluster holds every file');
  const outside = { ...BASE, 'services/tasks/package.json': pkg({ name: '@x/tasks', dependencies: { y: 'file:../../../elsewhere' } }) };
  assert.equal(graphOf(outside)['services/tasks'].unreadable, true);
  assert.deepEqual(usesOf('apps/web', findClusters(repoOf(BASE).entries), repoOf(BASE).manifests), { uses: ['packages/lib'], unreadable: false });
  const viaFile = { ...BASE, 'apps/web/package.json': pkg({ name: '@x/web', dependencies: { lib: 'file:../../packages/lib' } }) };
  assert.deepEqual(graphOf(viaFile)['apps/web'].uses, ['packages/lib'], 'a file: path into another cluster is a use');
});

test('Guarantee 9: a repository with no manifest below its root is one cluster tested by its root manifest\'s test script, with no repository setting, and the key holds that script', () => {
  const files = { 'package.json': pkg(), 'src/a.ts': 'a', 'README.md': 'r' };
  const g = graphOf(files);
  assert.deepEqual(Object.keys(g), [ROOT]);
  assert.equal(g[ROOT].test, 'node --test');
  assert.notEqual(g[ROOT].key, graphOf({ ...files, 'package.json': pkg({ scripts: { test: 'node --test --other' } }) })[ROOT].key, 'the script is in the key');
  assert.notEqual(g[ROOT].key, graphOf({ ...files, 'src/a.ts': 'b' })[ROOT].key);
  assert.equal(g[ROOT].key, graphOf({ ...files, 'README.md': 'changed' })[ROOT].key, 'root Markdown is no input here either');
  assert.equal(graphOf({ 'src/a.ts': 'a' })[ROOT].test, null, 'no manifest at all: no test, shown as such');
});

test('Guarantee 1: a status per cluster holds its key, state and wall time in its description, within 140 characters, and reads back as the same record', () => {
  for (const result of ['pending', 'running', 'passed', 'failed', 'unfinished', 'notrun', 'notest']) {
    const s = describe({ result, key: 'ab12cd34ef56ab12cd34', seconds: 83.4, waitsOn: result === 'notrun' ? 'packages/lib' : undefined });
    assert.ok(s.description.length <= DESCRIPTION_MAX, result);
    const back = parse({ context: contextOf('apps/web'), ...s, creator: ACCOUNT, id: 1 });
    assert.equal(back.result, result);
    assert.equal(back.cluster, 'apps/web');
    assert.equal(back.key, 'ab12cd34ef56ab12cd34');
  }
  assert.equal(contextOf('packages/platform'), 'landing-test/packages/platform');
  assert.equal(parse({ context: 'landing-gate', state: 'success', description: 'passed key=ab' }), null, 'another context is no record');
  assert.equal(parse({ context: contextOf('a'), state: 'success', description: 'failed key=ab 3s' }), null, 'a state that disagrees with its words is no record');
});

// The five-cluster repository of the Case: a, b, c, d, e, each its own folder, none using another.
const FIVE = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].flatMap((c) => [[`pkgs/${c}/package.json`, pkg({ name: c })], [`pkgs/${c}/src.ts`, `code ${c}`]]));
const recorder = (existing = []) => {
  const posted = []; const log = []; let id = 100;
  return { posted, log, io: { log: (l) => log.push(l), post: (s) => posted.push({ ...s, creator: ACCOUNT, id: id += 1 }), test: async (c) => ({ ok: !(recorder.fail ?? []).includes(c), seconds: 5 }) }, existing };
};

test('Guarantee 1 (Case): a run stops after three of five clusters; restarted on the same head, it runs only the last two', async () => {
  const graph = graphOf(FIVE);
  const first = recorder();
  let count = 0;
  first.io.test = async () => { count += 1; if (count === 4) throw new Error('the machine was switched off'); return { ok: true, seconds: 1 }; };
  await assert.rejects(runClusters({ graph, statuses: [], io: first.io }), /switched off/);
  const stored = first.posted; // the statuses the first run left on the head
  const second = recorder();
  const tested = [];
  second.io.test = async (c) => { tested.push(c); return { ok: true, seconds: 1 }; };
  await runClusters({ graph, statuses: stored, io: second.io });
  assert.deepEqual(tested, ['pkgs/d', 'pkgs/e'], 'the three that passed are skipped; the one that was running reruns, and the last');
  assert.match(second.log.join('\n'), /skipping pkgs\/a: a pass stands at key/);
});

test('Mutation of Guarantee 1: a restarted run that reruns a cluster whose key already passed, or that skips one whose key has no pass', async () => {
  const graph = graphOf(FIVE);
  const passed = (cluster, key, creator = ACCOUNT) => ({ id: 5, ...describe({ result: 'passed', key, seconds: 1 }), context: contextOf(cluster), creator });
  const plan = (statuses) => planOf({ graph, statuses }).map((p) => `${p.cluster}:${p.action}`);
  assert.deepEqual(plan([passed('pkgs/a', graph['pkgs/a'].key)]).slice(0, 2), ['pkgs/a:skip', 'pkgs/b:run']);
  assert.deepEqual(plan([passed('pkgs/a', 'a-key-that-moved')]).slice(0, 1), ['pkgs/a:run'], 'a pass at another key is no pass');
  assert.deepEqual(planOf({ graph, statuses: [passed('pkgs/a', graph['pkgs/a'].key)], forced: ['pkgs/a'] })[0].action, 'run', 'a cluster set back to pending runs');
});

test('NXD-Solutions/.github#490 Guarantee 1: a pass counts whoever recorded it, and the newest record at the key decides, so a rerun that is asked for really runs', () => {
  const graph = graphOf(FIVE);
  const key = graph['pkgs/a'].key;
  const rec = (result, id, creator = ACCOUNT) => ({ id, ...describe({ result, key, seconds: 1 }), context: contextOf('pkgs/a'), creator });
  assert.equal(passAmong([rec('passed', 1)], { cluster: 'pkgs/a', key }), true);
  assert.equal(passAmong([rec('passed', 1, 'a-team-member')], { cluster: 'pkgs/a', key }), true, 'a session\'s token writes as the person: its pass counts');
  assert.equal(passAmong([rec('passed', 1, 'a-team-member'), rec('failed', 2)], { cluster: 'pkgs/a', key }), false, 'the newest record decides, whoever wrote each');
  assert.equal(passAmong([rec('passed', 1), rec('running', 2)], { cluster: 'pkgs/a', key }), false, 'a later run in progress at the same key: no pass stands');
  assert.equal(passAmong([rec('passed', 1), rec('failed', 2)], { cluster: 'pkgs/a', key }), false);
  assert.equal(passAmong([rec('failed', 1), rec('passed', 2)], { cluster: 'pkgs/a', key }), true, 'a flaky failure then a pass at the same key');
  assert.equal(passAmong([rec('notest', 1)], { cluster: 'pkgs/a', key }), true, 'no test is satisfied');
});

test('Guarantee 7: a cluster that uses a failed one reads `not run` and is never run on code known to be broken, while the independent clusters keep running', async () => {
  const files = { ...BASE };
  const graph = graphOf(files);
  const r = recorder();
  const tested = [];
  r.io.test = async (c) => { tested.push(c); return { ok: c !== 'packages/lib', seconds: 2 }; };
  const { results } = await runClusters({ graph, statuses: [], io: r.io });
  assert.deepEqual([...tested].sort(), ['packages/lib', 'services/tasks'], 'lib fails, tasks (independent) still runs, web does not');
  assert.ok(!tested.includes('apps/web'));
  assert.equal(results['apps/web'], 'notrun');
  assert.equal(results['services/tasks'], 'passed');
  const web = r.posted.filter((s) => s.context === contextOf('apps/web')).pop();
  assert.match(web.description, /^not run key=[0-9a-f]+ waits on packages\/lib$/);
  assert.equal(web.state, 'failure');
  assert.deepEqual(runOrder(graph).indexOf('packages/lib') < runOrder(graph).indexOf('apps/web'), true, 'a cluster comes after the ones it uses');
});

test('Mutation of Guarantee 7: a dependent cluster run after its dependency failed, or a failure that stops the independent ones', async () => {
  const graph = graphOf(BASE);
  const r = recorder(); const tested = [];
  r.io.test = async (c) => { tested.push(c); return { ok: c !== 'packages/lib', seconds: 1 }; };
  await runClusters({ graph, statuses: [], io: r.io });
  assert.ok(tested.includes('services/tasks'), 'the independent cluster ran');
  assert.ok(!tested.includes('apps/web'), 'the dependent one did not');
});

test('Guarantee 10: the run prints which cluster it is testing as it starts each one, before its tests', async () => {
  const graph = graphOf(FIVE);
  const r = recorder(); const order = [];
  r.io.log = (l) => order.push(`log:${l}`);
  r.io.test = async (c) => { order.push(`test:${c}`); return { ok: true, seconds: 1 }; };
  await runClusters({ graph, statuses: [], io: r.io });
  for (const c of ['a', 'b', 'c', 'd', 'e']) assert.ok(order.indexOf(`log:testing pkgs/${c}`) >= 0 && order.indexOf(`log:testing pkgs/${c}`) < order.indexOf(`test:pkgs/${c}`), c);
});

test('the plan shows every cluster to run as pending before the first starts, a cluster with no test as `no test` without running it, and each result with its wall time', async () => {
  const files = { ...BASE, 'tools/notest/package.json': JSON.stringify({ name: 'nt' }) };
  const graph = graphOf(files);
  const r = recorder(); const tested = [];
  r.io.test = async (c) => { tested.push(c); return { ok: true, seconds: 7.4 }; };
  await runClusters({ graph, statuses: [], io: r.io });
  assert.ok(!tested.includes('tools/notest'));
  const words = (c) => r.posted.filter((s) => s.context === contextOf(c)).map((s) => s.description.split(' ')[0] + (s.description.includes(' 7s') ? '@7s' : ''));
  assert.deepEqual(words('tools/notest'), ['no']);
  assert.deepEqual(words('services/tasks'), ['pending', 'running', 'passed@7s']);
  const firstRunning = r.posted.findIndex((s) => s.description.startsWith('running'));
  assert.ok(r.posted.slice(0, firstRunning).filter((s) => s.description.startsWith('pending')).length === 3, 'all three clusters to run read pending first');
});

test('a cluster the pull request does not affect is neither run nor recorded, and one named for a rerun runs whatever it affects', () => {
  const graph = graphOf(BASE);
  const plan = (extra) => planOf({ graph, statuses: [], ...extra }).map((p) => `${p.cluster}:${p.action}`);
  assert.deepEqual(plan({ affected: ['packages/lib'] }), ['packages/lib:run', 'apps/web:unaffected', 'services/tasks:unaffected'].sort((a, b) => a.localeCompare(b)).sort((a) => (a.startsWith('packages/lib') ? -1 : 0)));
  assert.ok(plan({ affected: [], forced: ['services/tasks'] }).includes('services/tasks:run'));
});

test('every script the two workflows run is in their sparse-checkout lists, so no run fails on an import that was never fetched', () => {
  for (const [workflow, entry] of [['landing-test-check.yml', 'landing-test.mjs'], ['landing-admission-check.yml', 'landing-admission.mjs']]) {
    const yml = readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), 'utf8');
    const seen = new Set([entry]); const queue = [entry];
    while (queue.length > 0) {
      const file = queue.shift();
      for (const m of readFileSync(new URL(`../scripts/${file}`, import.meta.url), 'utf8').matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) if (!seen.has(m[1])) { seen.add(m[1]); queue.push(m[1]); }
    }
    for (const file of seen) assert.ok(yml.includes(`scripts/${file}`), `${workflow} lacks scripts/${file}`);
  }
});

test('distributed DNA content is no input to any cluster, unless the repository lists the file as one its tests read (dna#2541)', () => {
  const before = keys(BASE);
  for (const path of ['.claude/rules/dna/x.md', '.claude/commands/dna/c.md', '.claude/scripts/s.mjs', '.claude/dna/appendix/a.md', '.claude/settings.json', '.github/PULL_REQUEST_TEMPLATE.md', '.github/workflows/set-landed.yml']) {
    assert.deepEqual(changed(before, keys({ ...BASE, [path]: 'a sync changed it' })), [], path);
  }
  assert.deepEqual(changed(before, keys({ ...BASE, '.github/workflows/landing-test.yml': 'changed' })), ['apps/web', 'packages/lib', 'services/tasks'], 'a caller that runs a test is an input');
  const tested = (files) => Object.fromEntries(Object.entries(clusterGraph({ ...repoOf(files), runtime: 'node24', distributedTested: ['.claude/scripts/s.mjs'] })).map(([c, g]) => [c, g.key]));
  assert.deepEqual(changed(tested({ ...BASE, '.claude/scripts/s.mjs': 'one' }), tested({ ...BASE, '.claude/scripts/s.mjs': 'two' })), ['apps/web', 'packages/lib', 'services/tasks'], 'a listed file is an input to every cluster');
});

// One truth for the copy list (dna#2541): its home is the distribution workflow and the caller list, so this fails when the key's list and theirs differ.
test('the key\'s list of distributed content is the distribution\'s own: every .claude root the workflow copies into, and every caller it ships, is on it, and nothing else is', () => {
  const yml = readFileSync(new URL('../.github/workflows/distribute-claude-config.yml', import.meta.url), 'utf8');
  const roots = new Set([...yml.matchAll(/rsync -a[^\n]*? subscriber\/\.claude\/([a-z-]+)\//g)].map((m) => m[1]));
  assert.deepEqual([...roots].sort(), ['commands', 'dna', 'nxd-practices', 'rules', 'scripts'], 'the workflow copies into other .claude roots than the key ignores');
  for (const root of roots) assert.equal(isDistributed(`.claude/${root}/x/y.md`), true, root);
  assert.equal(isDistributed('.claude/other/y.md'), false, 'a .claude root the distribution does not copy into stays an input');
  for (const file of EVERY_SUBSCRIBER) assert.equal(isDistributed(`.github/workflows/${file}`), true, file);
  for (const file of ['.claude/settings.json', '.github/PULL_REQUEST_TEMPLATE.md']) { assert.ok(yml.includes(file), `the workflow no longer ships ${file}`); assert.equal(isDistributed(file), true, file); }
  assert.equal(isDistributed('.github/workflows/landing-gate.yml'), false);
  assert.equal(isDistributed('.github/workflows/ci.yml'), false);
});

test('the caller tests a pull request into any branch from this repository, never a fork\'s: the plan is the base\'s, every cluster into the default branch and the affected ones elsewhere', () => {
  const caller = readFileSync(new URL('../distributed/landing-test.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(caller, /branches-ignore/);
  assert.doesNotMatch(caller, /candidate\//, 'a feature\'s pull request into main is tested like a candidate\'s');
  assert.match(caller, /head\.repo\.full_name == github\.repository/);
  assert.match(readFileSync(new URL('../scripts/landing-test.mjs', import.meta.url), 'utf8'), /const all = pull\.base\.ref === defaultBranch/);
});

test('the distribution copies the landing test\'s local entry point and exactly what it imports, after the DNA scripts, into a folder the key ignores (NXD-Solutions/.github#478)', () => {
  const yml = readFileSync(new URL('../.github/workflows/distribute-claude-config.yml', import.meta.url), 'utf8');
  const listed = /for f in ([^;]+); do\n\s+cp "\$GITHUB_WORKSPACE\/scripts\/\$f\.mjs" "subscriber\/\.claude\/scripts\/landing-test\/\$f\.mjs"/.exec(yml)?.[1].trim().split(/\s+/).sort();
  assert.ok(listed, 'the workflow no longer copies the landing test\'s scripts into .claude/scripts/landing-test/');
  const closure = new Set();
  const walk = (name) => { if (closure.has(name)) return; closure.add(name); for (const m of readFileSync(new URL(`../scripts/${name}.mjs`, import.meta.url), 'utf8').matchAll(/from '\.\/([a-z-]+)\.mjs'/g)) walk(m[1]); };
  walk('landing-test-local');
  assert.deepEqual(listed, [...closure].sort(), 'the copy list is not the entry point\'s import closure');
  assert.ok(yml.indexOf('Copy the landing test') > yml.indexOf('Copy DNA scripts to subscriber'), 'copied before the DNA scripts, whose --delete removes it');
  assert.equal(isDistributed('.claude/scripts/landing-test/landing-test-local.mjs'), true, 'the key must ignore the copy');
});

test('NXD-Solutions/.github#496 Guarantee 1: a change to the mode of a file a cluster\'s key reads changes that cluster\'s key, in admission and in the local run alike', () => {
  const at = (mode) => clusterGraph({ entries: [{ path: 'apps/web/package.json', blob: 'p', mode: '100644' }, { path: 'apps/web/run.sh', blob: 'r', mode }], manifests: { 'apps/web': JSON.stringify({ name: 'web', scripts: { test: 'node --test' } }) }, runtime: 'node24' })['apps/web'].key;
  assert.notEqual(at('100755'), at('100644'), 'the Case: run.sh made executable changes the key');
  assert.equal(at('100644'), clusterGraph({ entries: [{ path: 'apps/web/package.json', blob: 'p' }, { path: 'apps/web/run.sh', blob: 'r' }], manifests: { 'apps/web': JSON.stringify({ name: 'web', scripts: { test: 'node --test' } }) }, runtime: 'node24' })['apps/web'].key, 'an ordinary file\'s key is as it was before modes were read');
  // Both readers agree: the local run's `git ls-files -s` and admission's tree read give the same key, executable bit included.
  const dir = mkdtempSync(path.join(tmpdir(), 'mode-key-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
  mkdirSync(path.join(dir, 'apps/web'), { recursive: true });
  writeFileSync(path.join(dir, 'apps/web/package.json'), JSON.stringify({ name: 'web', scripts: { test: 'node --test' } }));
  writeFileSync(path.join(dir, 'apps/web/run.sh'), 'echo hi\n');
  git('add', '.'); git('update-index', '--chmod=+x', 'apps/web/run.sh'); git('commit', '-qm', 'x');
  const local = trackedFiles(dir);
  assert.equal(local.find((e) => e.path === 'apps/web/run.sh').mode, '100755', 'the local run reads the mode');
  const tree = git('ls-tree', '-r', 'HEAD').split('\n').map((l) => { const [meta, p] = l.split('\t'); const [mode, type, sha] = meta.split(' '); return { path: p, type, sha, mode }; });
  const gh = (args) => { const u = args.find((a) => a.startsWith('repos/')); if (/git\/trees\//.test(u)) return JSON.stringify({ truncated: false, tree }); return git('cat-file', '-p', /git\/blobs\/(.+)$/.exec(u)[1]); };
  const manifests = { 'apps/web': readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8') };
  assert.equal(graphAt({ gh, repo: 'o/r', ref: 'HEAD', runtime: 'node24' })['apps/web'].key, clusterGraph({ entries: local, manifests, runtime: 'node24' })['apps/web'].key, 'admission and the local run compute the same key');
  rmSync(dir, { recursive: true, force: true });
});

test('#498: a run reports the clusters it measured with their seconds and its wall time from its first start to its last finish; a cluster it skipped is not measured', async () => {
  const graph = graphOf(FIVE);
  const first = recorder();
  const done = await runClusters({ graph, statuses: [], io: first.io });
  assert.deepEqual(Object.keys(done.measured).sort(), ['pkgs/a', 'pkgs/b', 'pkgs/c', 'pkgs/d', 'pkgs/e']);
  const clock = [1000, 4000]; // the forced cluster's start, then its finish
  const second = recorder();
  second.io.now = () => clock.shift();
  second.io.test = async () => ({ ok: true, seconds: 1 });
  const partial = await runClusters({ graph, statuses: first.posted, forced: ['pkgs/a'], io: second.io });
  assert.deepEqual(Object.keys(partial.measured), ['pkgs/a'], 'the four that passed at their keys are skipped, so not measured by this run');
  assert.equal(partial.wallSeconds, 3, 'first start 1000, last finish 4000');
  const none = await runClusters({ graph, statuses: first.posted, io: recorder().io });
  assert.deepEqual(none.measured, {});
  assert.equal(none.wallSeconds, 0, 'a run that tested nothing has no wall time');
});
