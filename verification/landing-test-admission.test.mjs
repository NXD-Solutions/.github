import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ghReaders, run, evaluate, CONDITIONS } from '../scripts/landing-admission.mjs';
import { affectedClusters, clusterGraph } from '../scripts/clusters.mjs';
import { describe, contextOf } from '../scripts/cluster-record.mjs';
import { graphAt, historyOf, COMMITS_CAP } from '../scripts/cluster-read.mjs';

// The promise (NXD-Solutions/.github#467 and NXD-Solutions/dna#2513), slice 2: what admission reads. A pull request into a landing branch needs a pass at its key for each cluster it affects, on
// the merge result, among its own commits; a candidate into the default branch for every cluster, among the commits it carries. Fixture reads only: a fake `gh` answers the API's shapes.

const BOT = 'github-actions[bot]';
const pkg = (name, extra = {}) => JSON.stringify({ name, scripts: { test: 'node --test' }, ...extra });
const TREES = {};
const blobId = (text) => `blob-${Buffer.from(String(text)).toString('hex')}`;
// A repository state: files by path.
const repoState = (ref, files) => { TREES[ref] = files; };
const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'root', private: true }),
  'apps/web/package.json': pkg('@x/web', { dependencies: { '@x/lib': '1' } }), 'apps/web/a.ts': 'a1',
  'packages/lib/package.json': pkg('@x/lib'), 'packages/lib/l.ts': 'l1',
  'services/tasks/package.json': pkg('@x/tasks'), 'services/tasks/t.ts': 't1',
};
const keyOf = (files, cluster) => clusterGraph({
  entries: Object.entries(files).map(([path, text]) => ({ path, blob: blobId(text) })),
  manifests: Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('package.json')).map(([p, t]) => [p === 'package.json' ? '.' : p.slice(0, -13), t])),
  runtime: 'node24',
})[cluster].key;

// A fake gh over those states. `history`: { 'base...head': [shas] }; `records`: { sha: [status] }.
const ghFor = ({ history = {}, records = {}, truncated = false }) => (args) => {
  const url = args.find((a) => a.startsWith('repos/')) ?? '';
  const tree = /git\/trees\/([^?]+)\?recursive=1/.exec(url);
  if (tree) {
    const files = TREES[decodeURIComponent(tree[1])];
    return JSON.stringify({ truncated, tree: Object.entries(files).map(([path, text]) => ({ path, type: 'blob', sha: blobId(text) })) });
  }
  const blob = /git\/blobs\/(.+)$/.exec(url);
  if (blob) { for (const files of Object.values(TREES)) for (const text of Object.values(files)) if (blobId(text) === blob[1]) return String(text); throw new Error(`no blob ${blob[1]}`); }
  const compare = /compare\/([^?]+)\?/.exec(url);
  if (compare) return (history[decodeURIComponent(compare[1])] ?? []).map((sha) => JSON.stringify({ sha })).join('\n');
  const statuses = /commits\/([0-9a-z]+)\/statuses/.exec(url);
  if (statuses) return (records[statuses[1]] ?? []).map((s) => JSON.stringify(s)).join('\n');
  throw new Error(`unexpected gh ${args.join(' ')}`);
};
const pass = (cluster, key, id, creator = BOT) => ({ id, context: contextOf(cluster), ...describe({ result: 'passed', key, seconds: 3 }), creator });

repoState('landed/x', BASE_FILES);
repoState('merge1', { ...BASE_FILES, 'packages/lib/l.ts': 'l2' });          // the pull request changed lib
repoState('merge-docs', { ...BASE_FILES, 'README.md': 'new' });              // only a root Markdown file
repoState('cand', { ...BASE_FILES, 'services/tasks/t.ts': 't2' });
const readers = (gh, extra = {}) => ghReaders({ repo: 'o/r', number: 1, gh, ...extra });
const failureOf = (gh, args) => readers(gh).testFailure({ baseRef: 'landed/x', headSha: 'head1', mergeSha: 'merge1', kind: 'landing', ...args });

test('Guarantee 3: a pull request into a landing branch affects the clusters whose key differs from the branch\'s, and each needs a pass at the key it has on the merge result', async () => {
  const web = keyOf(TREES.merge1, 'apps/web'); const lib = keyOf(TREES.merge1, 'packages/lib');
  const gh = (records) => ghFor({ history: { 'landed/x...head1': ['c1', 'head1'] }, records });
  assert.match(await failureOf(gh({}), {}), /no pass at its key for apps\/web, packages\/lib:/, 'lib changed, and web uses lib; tasks is the branch\'s own');
  assert.equal(await failureOf(gh({ c1: [pass('apps/web', web, 1), pass('packages/lib', lib, 2)] }), {}), null);
  assert.match(await failureOf(gh({ c1: [pass('apps/web', web, 1)] }), {}), /for packages\/lib:/, 'one cluster still missing');
  assert.match(await failureOf(gh({ c1: [pass('apps/web', 'a-key-the-merge-moved', 1), pass('packages/lib', lib, 2)] }), {}), /for apps\/web:/, 'a pass at another key is no pass: the merge changed an input');
});

test('Mutation of Guarantee 3: a pull request that changes no cluster is admitted with no test; one whose cluster passed is admitted on the pass and not on the branch\'s own', async () => {
  const gh = ghFor({ history: { 'landed/x...head1': ['head1'] } });
  assert.equal(await failureOf(gh, { mergeSha: 'merge-docs' }), null, 'a change to a root Markdown file affects no cluster');
  const same = clusterGraph({ entries: [{ path: 'a/package.json', blob: 'x' }], manifests: { 'a': pkg('a') }, runtime: 'n' });
  assert.deepEqual(affectedClusters({ graph: same, baseGraph: same, all: false }), [], 'the same keys: nothing affected');
  assert.deepEqual(affectedClusters({ graph: same, baseGraph: same, all: true }), ['a'], 'a move into the default branch lists every cluster');
});

test('Guarantee 4: a pass counts only when the workflow\'s own account recorded it', async () => {
  const web = keyOf(TREES.merge1, 'apps/web'); const lib = keyOf(TREES.merge1, 'packages/lib');
  const gh = ghFor({ history: { 'landed/x...head1': ['c1'] }, records: { c1: [pass('apps/web', web, 1, 'peter-sixhoj'), pass('packages/lib', lib, 2)] } });
  assert.match(await failureOf(gh, {}), /for apps\/web:/, 'a session\'s token writes as the person: its pass is ignored');
});

test('Guarantee 8: a candidate into the default branch needs a pass for every cluster at its key on its head, among the commits it carries, and only the ones without one are named', async () => {
  const keys = Object.fromEntries(['apps/web', 'packages/lib', 'services/tasks'].map((c) => [c, keyOf(TREES.cand, c)]));
  const history = { 'main...cand-head': ['p1', 'p2', 'cand-head'] };
  const ask = (records) => readers(ghFor({ history, records })).testFailure({ kind: 'candidate', baseRef: 'main', headSha: 'cand' });
  // `cand` is the tree name the fake knows; the history is by the head's sha, so the candidate's head is the tree's name.
  const gh = (records) => ghFor({ history: { 'main...cand': ['p1', 'p2', 'cand'] }, records });
  const askAll = (records) => readers(gh(records)).testFailure({ kind: 'candidate', baseRef: 'main', headSha: 'cand' });
  assert.match(await askAll({}), /for apps\/web, packages\/lib, services\/tasks:/, 'every cluster, not only the ones the candidate changed');
  assert.equal(await askAll({ p1: [pass('apps/web', keys['apps/web'], 1), pass('packages/lib', keys['packages/lib'], 2)], p2: [pass('services/tasks', keys['services/tasks'], 3)] }), null, 'passes found across the carried commits, one cut with no new run');
  assert.match(await askAll({ p1: [pass('apps/web', keys['apps/web'], 1), pass('packages/lib', keys['packages/lib'], 2)] }), /for services\/tasks:/, 'only the cluster without a pass is named');
  assert.match(await askAll({ p1: [pass('apps/web', keys['apps/web'], 1), pass('packages/lib', keys['packages/lib'], 2), pass('services/tasks', 'the-key-before-the-last-landed-change', 3)] }), /for services\/tasks:/, 'a pass at another key is no pass for the cluster');
  void ask; void history;
});

test('Mutation of Guarantee 8: a pass read from a commit outside the candidate\'s history, or a candidate admitted on a newer failed record at the same key, does not admit it', async () => {
  const keys = Object.fromEntries(['apps/web', 'packages/lib', 'services/tasks'].map((c) => [c, keyOf(TREES.cand, c)]));
  const all = (extra) => Object.entries(keys).map(([c, k], i) => pass(c, k, i + 1)).concat(extra ?? []);
  const gh = (records) => ghFor({ history: { 'main...cand': ['p1', 'cand'] }, records });
  assert.match(await readers(gh({ elsewhere: all() })).testFailure({ kind: 'candidate', baseRef: 'main', headSha: 'cand' }), /no pass at its key/, 'the passes sit on a commit the candidate does not carry');
  const failed = { id: 99, context: contextOf('services/tasks'), ...describe({ result: 'failed', key: keys['services/tasks'], seconds: 1 }), creator: BOT };
  assert.match(await readers(gh({ p1: all([failed]) })).testFailure({ kind: 'candidate', baseRef: 'main', headSha: 'cand' }), /services\/tasks/, 'the newest record at the key is a failure');
});

test('a pull request with no merge result, a tree GitHub cut short, or more commits than are read is returned, never admitted', async () => {
  assert.match(await failureOf(ghFor({}), { mergeSha: null }), /no merge result/);
  assert.throws(() => graphAt({ gh: ghFor({ truncated: true }), repo: 'o/r', ref: 'landed/x', runtime: 'node24' }), /too large/);
  const many = Array.from({ length: COMMITS_CAP + 1 }, (_, i) => `c${i}`);
  assert.throws(() => historyOf({ gh: ghFor({ history: { 'landed/x...head1': many } }), repo: 'o/r', base: 'landed/x', head: 'head1' }), /more than the 600/);
  // Through the run: a read that throws becomes a returned status naming it.
  const posted = [];
  const r = await run({
    gh: (a) => { posted.push(a.join(' ')); return ''; }, repo: 'o/r', number: 9, requiredChecks: [],
    readers: {
      pull: () => ({ headSha: 'h', baseRef: 'landed/x', headRef: 'f', draft: false, mergeState: 'clean', mergeable: true, body: '', mergeSha: 'm' }),
      notes: () => [], comments: () => [], checkRuns: () => [], statuses: () => [], linked: async () => [{ number: 1 }],
      adopted: async () => true, testFailure: async () => { throw new Error('HTTP 502'); },
    },
  });
  assert.equal(r.state, 'failure');
  assert.ok(r.failures.some((f) => f.condition === CONDITIONS.test && /could not be read \(HTTP 502\)/.test(f.detail)));
  assert.ok(posted.some((a) => a.includes('landing-admission')));
});

test('the condition is one of the pull request\'s failures, in its order after the approval and before clean', () => {
  const r = evaluate({ linkedIssues: [], requiredChecks: [], checkRuns: [], notes: [], prBody: '', headSha: 'h', draft: true, mergeState: 'clean', testFailure: 'no pass at its key for a' });
  assert.deepEqual(r.failures.map((f) => f.condition), [CONDITIONS.issue, CONDITIONS.checks, CONDITIONS.approval, CONDITIONS.test, CONDITIONS.clean]);
});

test('the refusal for a missing pass names the command that records it, with this pull request\'s repository and number (NXD-Solutions/.github#482)', async () => {
  const message = await failureOf(ghFor({}), {});
  assert.match(message, /node \.claude\/scripts\/landing-test\/landing-test-local\.mjs o\/r \d+/);
});
