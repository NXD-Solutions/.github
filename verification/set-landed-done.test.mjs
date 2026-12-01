import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualifies, land, run } from '../scripts/set-landed.mjs';

// The promise (NXD-Solutions/dna#2260), guarantees 1 to 3, one named test each, written before the script. Guarantees 4 to 6 are the move script's, in NXD-Solutions/dna.
// The tests run against a fake of the board that keeps each issue's state, kind and parent, and each card's Status, so a read sees what an earlier write left.
// That the workflow does the same is the run of the workflow on the scratch repository, owed and recorded on the issue.

import { REPO, OTHER, fakeBoard, quiet, go, REQUIREMENT, FEATURE, TASK, board } from './fake-board.mjs';


test('Guarantee 1: a pull request merged into a feature branch or a landing branch closes the Task it names and sets its card Done, and its top-level Feature reads Landed once its last sub-issue is closed', () => {
  for (const base of ['feature/flow', 'feature/flow-KAN-1', 'bug/nav', 'landed/mvp']) assert.equal(qualifies({ merged: 'true', base }), true, base);
  const f = fakeBoard(board());
  const { failed } = go(f, [TASK]);
  assert.equal(failed, 0);
  assert.equal(f.state[TASK].state, 'CLOSED');
  assert.equal(f.state[TASK].status, 'Done');
  assert.equal(f.state[FEATURE].status, 'Landed');
  assert.equal(f.state[FEATURE].state, 'OPEN', 'the top-level Feature is never closed here');
  assert.deepEqual(f.closed, [TASK]);
});

test('Guarantee 1, Mutation: the card does not stay Landed with the issue open: a Task and a Bug are both closed and Done, and a Feature with a sibling still open is not rolled up', () => {
  const f = fakeBoard(board({ [`${REPO}#102`]: { type: 'Bug', state: 'OPEN', parent: FEATURE, status: 'Landed' }, [`${REPO}#103`]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In progress' } }));
  go(f, [TASK, `${REPO}#102`]);
  assert.deepEqual([f.state[TASK].state, f.state[TASK].status], ['CLOSED', 'Done']);
  assert.deepEqual([f.state[`${REPO}#102`].state, f.state[`${REPO}#102`].status], ['CLOSED', 'Done']);
  assert.equal(f.state[FEATURE].status, 'In progress', 'a sibling is still open');
});

test('Guarantee 1: a top-level Feature a pull request names is set Landed and left open, never Done', () => {
  const f = fakeBoard(board());
  go(f, [FEATURE]);
  assert.equal(f.state[FEATURE].status, 'Landed');
  assert.equal(f.state[FEATURE].state, 'OPEN');
  assert.deepEqual(f.closed, []);
});

test('Guarantee 1: a base that is not a feature, bug or landing branch, and a merge that did not happen, move and close nothing', () => {
  for (const [merged, base] of [['false', 'feature/flow'], ['true', 'main'], ['true', 'feature/'], ['true', 'task/x'], ['true', 'release/p-1.0.0'], ['true', 'candidate/mvp-1'], ['true', 'Feature/x']]) {
    const f = fakeBoard(board());
    assert.equal(run({ env: { PR_MERGED: merged, PR_BASE: base, PR_BODY: `Closes #101`, PR_REPO: REPO, GH_TOKEN: 't' }, gql: f.gql, close: f.close, log() {}, err() {} }), 0);
    assert.deepEqual(f.closed, [], `${merged} ${base}`);
    assert.equal(f.state[TASK].status, 'In review');
  }
});

test('Guarantee 2: a sub-Feature closes at its merge only when no sub-issue beneath it is open', () => {
  const SUB = `${REPO}#110`;
  const f = fakeBoard(board({ [SUB]: { type: 'Feature', state: 'OPEN', parent: FEATURE, status: 'In review' }, [`${REPO}#111`]: { type: 'Task', state: 'OPEN', parent: SUB, status: 'In progress' } }));
  const { o } = go(f, [SUB]);
  assert.equal(f.state[SUB].state, 'OPEN');
  assert.notEqual(f.state[SUB].status, 'Done');
  assert.match(o.lines.join('\n'), /sub-issue.*open/);
  f.state[`${REPO}#111`].state = 'CLOSED';
  go(f, [SUB]);
  assert.deepEqual([f.state[SUB].state, f.state[SUB].status], ['CLOSED', 'Done']);
});

test('Guarantee 2, Mutation: a sub-Feature with a Task beneath it open is never closed and never Done; a Task is closed whatever else is open', () => {
  const SUB = `${REPO}#110`;
  const f = fakeBoard(board({ [SUB]: { type: 'Feature', state: 'OPEN', parent: FEATURE, status: 'In review' }, [`${REPO}#111`]: { type: 'Task', state: 'OPEN', parent: SUB, status: 'In progress' } }));
  go(f, [SUB, TASK]);
  assert.deepEqual(f.closed, [TASK]);
  assert.equal(f.state[SUB].status, 'In review');
});

test('Guarantee 3: the automation closes only issues of the repository the merged pull request is in', () => {
  const f = fakeBoard(board({ [`${OTHER}#7`]: { type: 'Task', state: 'OPEN', status: 'In review' } }));
  const env = { PR_MERGED: 'true', PR_BASE: 'feature/flow', PR_BODY: `Closes ${OTHER}#7\nCloses #101`, PR_REPO: REPO, GH_TOKEN: 't' };
  assert.equal(run({ env, gql: f.gql, close: f.close, log() {}, err() {} }), 0);
  assert.equal(f.state[`${OTHER}#7`].state, 'OPEN');
  assert.equal(f.state[`${OTHER}#7`].status, 'In review');
  assert.deepEqual(f.closed, [TASK]);
});

test('Guarantee 3, Mutation: a body naming only an issue of another repository makes no call at all', () => {
  const f = fakeBoard(board({ [`${OTHER}#7`]: { type: 'Task', state: 'OPEN', status: 'In review' } }));
  const env = { PR_MERGED: 'true', PR_BASE: 'landed/mvp', PR_BODY: `Closes ${OTHER}#7`, PR_REPO: REPO, GH_TOKEN: 't' };
  assert.equal(run({ env, gql: f.gql, close: f.close, log() {}, err() {} }), 0);
  assert.deepEqual(f.closed, []);
  assert.deepEqual(f.writes, []);
});

test('a task already closed and Done at an earlier merge is left as it is and is not closed twice; a failed close fails the run and writes no card', () => {
  const f = fakeBoard(board());
  go(f, [TASK]);
  const again = go(f, [TASK]);
  assert.equal(again.failed, 0);
  assert.deepEqual(f.closed, [TASK]);
  const g = fakeBoard(board());
  const o = quiet();
  const failed = land([TASK], g.gql, (l) => o.log(l), (l) => o.err(l), () => { throw new Error('issues: write was refused'); });
  assert.equal(failed, 1);
  assert.equal(g.state[TASK].status, 'In review');
  assert.match(o.errs.join('\n'), /#101.*issues: write was refused/);
});

test('an issue whose kind the board does not return is set Landed and never closed, as before', () => {
  const f = fakeBoard({ [`${REPO}#5`]: { type: 'Decision Request', state: 'OPEN', status: 'In review' } });
  go(f, [`${REPO}#5`]);
  assert.equal(f.state[`${REPO}#5`].status, 'Landed');
  assert.deepEqual(f.closed, []);
});

test('Guarantee 2 (stricter than its wording, the rule is general): a Bug or a Task with any sub-issue open, a Decision Request or a Spike included, is left open and as it is', () => {
  const f = fakeBoard(board({
    [`${REPO}#120`]: { type: 'Bug', state: 'OPEN', parent: FEATURE, status: 'In review' },
    [`${REPO}#121`]: { type: 'Task', state: 'OPEN', parent: `${REPO}#120`, status: 'In progress' },
    [`${REPO}#122`]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review' },
    [`${REPO}#123`]: { type: 'Decision Request', state: 'OPEN', parent: `${REPO}#122`, status: 'Backlog' },
  }));
  go(f, [`${REPO}#120`, `${REPO}#122`]);
  assert.deepEqual(f.closed, []);
  assert.deepEqual([f.state[`${REPO}#120`].status, f.state[`${REPO}#122`].status], ['In review', 'In review']);
});

test('the roll-up reads a top-level Feature as one whose parent is its Requirement: it fires there, and never for a Feature beneath a Feature', () => {
  const f = fakeBoard(board());
  go(f, [TASK]);
  assert.equal(f.state[FEATURE].status, 'Landed');
  const SUB = `${REPO}#130`;
  const g = fakeBoard(board({ [SUB]: { type: 'Feature', state: 'OPEN', parent: FEATURE, status: 'In progress' }, [`${REPO}#131`]: { type: 'Task', state: 'OPEN', parent: SUB, status: 'In review' } }));
  go(g, [`${REPO}#131`]);
  assert.equal(g.state[SUB].status, 'In progress', 'a sub-Feature is closed at its own merge, never rolled up');
});
