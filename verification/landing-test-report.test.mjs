import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowOf, commentBody, planComment, failureNote, report, machineOf, durationOf, runLines, MARKER } from '../scripts/landing-test-report.mjs';
import { describe, contextOf } from '../scripts/cluster-record.mjs';

// The promise (NXD-Solutions/.github#467), slice 3: what a pull request shows of its test. Fixture reads only.

const BOT = 'github-actions[bot]';
const rec = (cluster, key, result, id, seconds) => ({ id, context: contextOf(cluster), ...describe({ result, key, seconds }), creator: BOT });
const graph = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((c) => [c, { key: `k${c}` }]));
const MACHINE = { cpu: 'Intel i7-1260P', cores: 12, memoryGb: 32, system: 'Windows 11 Pro', node: '22.11.0' };
// A run that measured every fixture cluster, so no row reads as an earlier run's.
const RUN = { machine: MACHINE, measured: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }, wallSeconds: 21 };
const posts = () => { const out = []; return { out, post: (action, body, id) => out.push({ action, body, id }) }; };

test('Guarantee 5: the comment is rebuilt from the records: a second run that tested one cluster still shows the four that passed earlier at the same key, with their times', () => {
  const statuses = [rec('a', 'ka', 'passed', 1, 11), rec('b', 'kb', 'passed', 2, 12), rec('c', 'kc', 'passed', 3, 13), rec('d', 'kd', 'passed', 4, 14), rec('e', 'ke', 'running', 5), rec('e', 'ke', 'passed', 6, 15)];
  const rows = ['a', 'b', 'c', 'd', 'e'].map((c) => rowOf({ cluster: c, key: graph[c].key, statuses }));
  const body = commentBody({ rows, headSha: 'abcdef0123456789', run: RUN });
  for (const [c, s] of [['a', 11], ['b', 12], ['c', 13], ['d', 14], ['e', 15]]) assert.match(body, new RegExp(`\`${c}\` \\| passed \\| ${s}s`));
  assert.ok(body.startsWith(MARKER));
});

test('Mutation of Guarantee 5: a cluster the pull request no longer affects has no row, and a row is not kept from a record at another key; a record from any account keeps its row (NXD-Solutions/.github#490)', () => {
  const statuses = [rec('a', 'an-older-key', 'passed', 1, 5), { ...rec('b', 'kb', 'passed', 2, 5), creator: 'a-team-member' }];
  const rows = ['a', 'b'].map((c) => rowOf({ cluster: c, key: graph[c].key, statuses }));
  assert.deepEqual(rows.map((r) => r.result), ['pending', 'passed']);
  const only = commentBody({ rows: [rows[0]], headSha: 'abcdef0', run: RUN });
  assert.ok(!only.includes('`b`'), 'no row for a cluster that is not in the affected list');
  assert.match(commentBody({ rows: [], headSha: 'abcdef0', run: RUN }), /nothing is tested/);
});

test('every state reads in words: pending, running, passed, failed, did not finish, no test, and not run with the cluster it waits on', () => {
  const rows = [
    rowOf({ cluster: 'a', key: 'ka', statuses: [] }),
    rowOf({ cluster: 'b', key: 'kb', statuses: [rec('b', 'kb', 'running', 1)] }),
    rowOf({ cluster: 'c', key: 'kc', statuses: [rec('c', 'kc', 'failed', 2, 9)] }),
    rowOf({ cluster: 'd', key: 'kd', statuses: [rec('d', 'kd', 'unfinished', 3)] }),
    rowOf({ cluster: 'e', key: 'ke', statuses: [{ id: 4, context: contextOf('e'), ...describe({ result: 'notrun', key: 'ke', waitsOn: 'c' }), creator: BOT }] }),
    rowOf({ cluster: 'f', key: 'kf', statuses: [rec('f', 'kf', 'notest', 5)] }),
  ];
  const body = commentBody({ rows, headSha: 'abcdef0', run: RUN });
  for (const w of ['pending', 'running', 'failed | 9s', 'did not finish', 'not run (waits on `c`)', 'no test']) assert.ok(body.includes(w), w);
});

test('the one comment is replaced whole and found by its marker; a person\'s comment is never touched', () => {
  const body = commentBody({ rows: [], headSha: 'abcdef0', run: RUN });
  assert.deepEqual(planComment([], body), { action: 'create' });
  assert.deepEqual(planComment([{ id: 7, body: 'a person wrote this' }], body), { action: 'create' });
  assert.deepEqual(planComment([{ id: 7, body: 'a person wrote this' }, { id: 8, body: `${MARKER}\nold` }], body), { action: 'update', id: 8 });
  assert.deepEqual(planComment([{ id: 8, body }], body), { action: 'none' });
});

test('Guarantee 6: each failed cluster leaves a `## Test failed: <cluster>` note from the landing gate, posted new and never edited, and a later pass leaves it standing', () => {
  const failing = [rec('c', 'kc', 'failed', 1, 9)];
  const first = posts();
  report({ affected: ['c'], graph, statuses: failing, results: { c: 'failed' }, headSha: 'h1', run: RUN, runUrl: 'https://x/run/1', comments: [], post: first.post });
  const notes = first.out.filter((p) => p.action === 'note');
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /^## Test failed: c\n\*\*From session:\*\* landing-gate\n/);
  assert.match(notes[0].body, /\*\*Head:\*\* h1/);
  // Fixed and passed: the comment is updated, the note is never an `update`, and none is posted for a pass.
  const second = posts();
  const passed = [...failing, rec('c', 'kc', 'passed', 2, 4)];
  report({ affected: ['c'], graph, statuses: passed, results: { c: 'passed' }, headSha: 'h2', run: RUN, comments: [{ id: 1, body: `${MARKER}\nold` }, { id: 2, body: notes[0].body }], post: second.post });
  assert.deepEqual(second.out.map((p) => p.action), ['update']);
  assert.equal(second.out[0].id, 1, 'only the job\'s own comment is replaced; the note (id 2) stands');
});

test('Mutation of Guarantee 6: a note that is overwritten or removed when the cluster passes, or no note for a failure, fails the tests above; the note text carries what one search needs', () => {
  const note = failureNote({ cluster: 'apps/web', key: 'kw', headSha: 'h', seconds: 12.4, runUrl: 'https://x/run/1' });
  assert.match(note, /^## Test failed: apps\/web/m);
  assert.match(note, /\*\*Wall time:\*\* 12s/);
  const r = posts();
  report({ affected: ['a'], graph, statuses: [rec('a', 'ka', 'passed', 1, 3)], results: { a: 'passed' }, headSha: 'h', run: RUN, comments: [], post: r.post });
  assert.deepEqual(r.out.map((p) => p.action), ['create'], 'a pass posts no failure note');
});

// ---- NXD-Solutions/.github#498: a test report states the machine and setup its times were measured on, and how long the whole test took -----------------------------------------------------

const body498 = (rows, run) => commentBody({ rows, headSha: 'abcdef0', run });

test('#498 guarantee 1, the case: the report names the CPU model and core count, the memory, the operating system and the Node version', () => {
  assert.ok(body498([], RUN).includes('Ran on Intel i7-1260P (12 cores), 32 GB, Windows 11 Pro, Node 22.11.0'));
});

test('#498 guarantee 1, mutation: dropping any of the four leaves the line without it, and the test fails', () => {
  for (const field of ['cpu', 'cores', 'memoryGb', 'system', 'node']) {
    const text = body498([], { ...RUN, machine: { ...MACHINE, [field]: 'GONE' } });
    assert.ok(text.includes('GONE'), `${field} is read into the line`);
    assert.ok(!text.includes(String(MACHINE[field]) + (field === 'cores' ? ' cores' : '')), `${field} is not kept from the default`);
  }
});

test('#498 guarantee 1, the mark: a row this run did not measure reads `earlier run`, a row it measured does not', () => {
  const rows = [rowOf({ cluster: 'a', key: 'ka', statuses: [rec('a', 'ka', 'passed', 1, 11)] }), rowOf({ cluster: 'b', key: 'kb', statuses: [rec('b', 'kb', 'passed', 2, 12)] })];
  const text = body498(rows, { ...RUN, measured: { b: 12 } });
  assert.match(text, /`a` \| passed \(earlier run\) \| 11s/);
  assert.match(text, /`b` \| passed \| 12s/);
  assert.ok(!body498(rows, { ...RUN, measured: { a: 11, b: 12 } }).includes('earlier run'), 'nothing is marked when this run measured every row');
});

test('#498 guarantee 2: the report states how many clusters ran at once', () => {
  assert.ok(body498([], RUN).includes('Clusters at once: one cluster at a time'));
});

test('#498 guarantee 3: the table header states what a time includes', () => {
  const text = body498([rowOf({ cluster: 'a', key: 'ka', statuses: [rec('a', 'ka', 'passed', 1, 11)] })], RUN);
  assert.ok(text.includes('| Time: install and test, in a fresh checkout |'));
});

test('#498 guarantee 4: the wall time of this run stands beside the sum of the clusters it measured, and durations read in minutes', () => {
  assert.ok(body498([], { ...RUN, measured: { a: 100, b: 345 }, wallSeconds: 580 }).includes('Wall time: 9m 40s (sum of clusters: 7m 25s)'));
  assert.equal(durationOf(40), '40s');
  assert.equal(runLines({ machine: MACHINE, measured: {}, wallSeconds: 0 })[2], 'Wall time: 0s (sum of clusters: 0s)');
});

test('#498 the machine is read from the os module: model with spaces collapsed, cores, memory in whole GB, system, Node', () => {
  const os = { cpus: () => [{ model: '12th Gen   Intel(R) Core(TM) i7-1260P ' }, {}, {}], totalmem: () => 32 * 1024 ** 3, version: () => 'Windows 11 Pro' };
  assert.deepEqual(machineOf(os, '22.11.0'), { cpu: '12th Gen Intel(R) Core(TM) i7-1260P', cores: 3, memoryGb: 32, system: 'Windows 11 Pro', node: '22.11.0' });
});
