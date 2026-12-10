import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowOf, commentBody, planComment, failureNote, report, MARKER } from '../scripts/landing-test-report.mjs';
import { describe, contextOf } from '../scripts/cluster-record.mjs';

// The promise (NXD-Solutions/.github#467), slice 3: what a pull request shows of its test. Fixture reads only.

const BOT = 'github-actions[bot]';
const rec = (cluster, key, result, id, seconds) => ({ id, context: contextOf(cluster), ...describe({ result, key, seconds }), creator: BOT });
const graph = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((c) => [c, { key: `k${c}` }]));
const posts = () => { const out = []; return { out, post: (action, body, id) => out.push({ action, body, id }) }; };

test('Guarantee 5: the comment is rebuilt from the records: a second run that tested one cluster still shows the four that passed earlier at the same key, with their times', () => {
  const statuses = [rec('a', 'ka', 'passed', 1, 11), rec('b', 'kb', 'passed', 2, 12), rec('c', 'kc', 'passed', 3, 13), rec('d', 'kd', 'passed', 4, 14), rec('e', 'ke', 'running', 5), rec('e', 'ke', 'passed', 6, 15)];
  const rows = ['a', 'b', 'c', 'd', 'e'].map((c) => rowOf({ cluster: c, key: graph[c].key, statuses, account: BOT }));
  const body = commentBody({ rows, headSha: 'abcdef0123456789' });
  for (const [c, s] of [['a', 11], ['b', 12], ['c', 13], ['d', 14], ['e', 15]]) assert.match(body, new RegExp(`\`${c}\` \\| passed \\| ${s}s`));
  assert.ok(body.startsWith(MARKER));
});

test('Mutation of Guarantee 5: a cluster the pull request no longer affects has no row, and a row is not kept from a record at another key or from another account', () => {
  const statuses = [rec('a', 'an-older-key', 'passed', 1, 5), { ...rec('b', 'kb', 'passed', 2, 5), creator: 'peter' }];
  const rows = ['a', 'b'].map((c) => rowOf({ cluster: c, key: graph[c].key, statuses, account: BOT }));
  assert.deepEqual(rows.map((r) => r.result), ['pending', 'pending']);
  const only = commentBody({ rows: [rows[0]], headSha: 'abcdef0' });
  assert.ok(!only.includes('`b`'), 'no row for a cluster that is not in the affected list');
  assert.match(commentBody({ rows: [], headSha: 'abcdef0' }), /nothing is tested/);
});

test('every state reads in words: pending, running, passed, failed, did not finish, no test, and not run with the cluster it waits on', () => {
  const rows = [
    rowOf({ cluster: 'a', key: 'ka', statuses: [], account: BOT }),
    rowOf({ cluster: 'b', key: 'kb', statuses: [rec('b', 'kb', 'running', 1)], account: BOT }),
    rowOf({ cluster: 'c', key: 'kc', statuses: [rec('c', 'kc', 'failed', 2, 9)], account: BOT }),
    rowOf({ cluster: 'd', key: 'kd', statuses: [rec('d', 'kd', 'unfinished', 3)], account: BOT }),
    rowOf({ cluster: 'e', key: 'ke', statuses: [{ id: 4, context: contextOf('e'), ...describe({ result: 'notrun', key: 'ke', waitsOn: 'c' }), creator: BOT }], account: BOT }),
    rowOf({ cluster: 'f', key: 'kf', statuses: [rec('f', 'kf', 'notest', 5)], account: BOT }),
  ];
  const body = commentBody({ rows, headSha: 'abcdef0' });
  for (const w of ['pending', 'running', 'failed | 9s', 'did not finish', 'not run (waits on `c`)', 'no test']) assert.ok(body.includes(w), w);
});

test('the one comment is replaced whole and found by its marker; a person\'s comment is never touched', () => {
  const body = commentBody({ rows: [], headSha: 'abcdef0' });
  assert.deepEqual(planComment([], body), { action: 'create' });
  assert.deepEqual(planComment([{ id: 7, body: 'a person wrote this' }], body), { action: 'create' });
  assert.deepEqual(planComment([{ id: 7, body: 'a person wrote this' }, { id: 8, body: `${MARKER}\nold` }], body), { action: 'update', id: 8 });
  assert.deepEqual(planComment([{ id: 8, body }], body), { action: 'none' });
});

test('Guarantee 6: each failed cluster leaves a `## Test failed: <cluster>` note from the landing gate, posted new and never edited, and a later pass leaves it standing', () => {
  const failing = [rec('c', 'kc', 'failed', 1, 9)];
  const first = posts();
  report({ affected: ['c'], graph, statuses: failing, account: BOT, results: { c: 'failed' }, headSha: 'h1', runUrl: 'https://x/run/1', comments: [], post: first.post });
  const notes = first.out.filter((p) => p.action === 'note');
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /^## Test failed: c\n\*\*From session:\*\* landing-gate\n/);
  assert.match(notes[0].body, /\*\*Head:\*\* h1/);
  // Fixed and passed: the comment is updated, the note is never an `update`, and none is posted for a pass.
  const second = posts();
  const passed = [...failing, rec('c', 'kc', 'passed', 2, 4)];
  report({ affected: ['c'], graph, statuses: passed, account: BOT, results: { c: 'passed' }, headSha: 'h2', comments: [{ id: 1, body: `${MARKER}\nold` }, { id: 2, body: notes[0].body }], post: second.post });
  assert.deepEqual(second.out.map((p) => p.action), ['update']);
  assert.equal(second.out[0].id, 1, 'only the job\'s own comment is replaced; the note (id 2) stands');
});

test('Mutation of Guarantee 6: a note that is overwritten or removed when the cluster passes, or no note for a failure, fails the tests above; the note text carries what one search needs', () => {
  const note = failureNote({ cluster: 'apps/web', key: 'kw', headSha: 'h', seconds: 12.4, runUrl: 'https://x/run/1' });
  assert.match(note, /^## Test failed: apps\/web/m);
  assert.match(note, /\*\*Wall time:\*\* 12s/);
  const r = posts();
  report({ affected: ['a'], graph, statuses: [rec('a', 'ka', 'passed', 1, 3)], account: BOT, results: { a: 'passed' }, headSha: 'h', comments: [], post: r.post });
  assert.deepEqual(r.out.map((p) => p.action), ['create'], 'a pass posts no failure note');
});
