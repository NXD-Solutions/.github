import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindOf } from '../scripts/set-landed.mjs';
import { REPO, fakeBoard, go, REQUIREMENT, FEATURE, TASK, board } from './fake-board.mjs';

// The promise (NXD-Solutions/dna#2281, the workflow's half): a Task, Bug or Sub-Feature merged into a feature or landing branch is closed and Done; only a Feature reads Landed and stays open.
// A Sub-Feature is decided by its type; a Feature under a Feature that was never retyped is read as one by its parent edge (an older nested Feature changes type when it is next touched, NXD-Solutions/dna#2263).
const SUB = `${REPO}#110`;
const sub = (extra = {}) => ({ [SUB]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE, status: 'In review', ...extra } });

test('kindOf reads a Sub-Feature by its type, an untouched nested Feature by its parent, and a Feature under a Requirement as a Feature', () => {
  assert.equal(kindOf({ issueType: { name: 'Sub-Feature' }, parent: { issueType: { name: 'Feature' } } }), 'sub-feature');
  assert.equal(kindOf({ issueType: { name: 'Sub-Feature' }, parent: null }), 'sub-feature', 'by type alone, whatever its parent reads');
  assert.equal(kindOf({ issueType: { name: 'Feature' }, parent: { issueType: { name: 'Feature' } } }), 'sub-feature');
  assert.equal(kindOf({ issueType: { name: 'Feature' }, parent: { issueType: { name: 'Sub-Feature' } } }), 'sub-feature');
  assert.equal(kindOf({ issueType: { name: 'Feature' }, parent: { issueType: { name: 'Requirement' } } }), 'other');
  assert.equal(kindOf({ issueType: { name: 'Task' } }), 'leaf');
  assert.equal(kindOf({ issueType: { name: 'Bug' } }), 'leaf');
});

test('Guarantee: a Sub-Feature named by a pull request into its Feature\'s branch is closed and set Done, never Landed', () => {
  const f = fakeBoard(board(sub()));
  const { failed } = go(f, [SUB]);
  assert.equal(failed, 0);
  assert.deepEqual([f.state[SUB].state, f.state[SUB].status], ['CLOSED', 'Done']);
  assert.deepEqual(f.closed, [SUB]);
});

test('Mutation: a Sub-Feature reads Landed, or stays open: neither, and the Feature above it reads Landed once its last sub-issue is closed', () => {
  const f = fakeBoard(board({ ...sub(), [TASK]: { type: 'Task', state: 'CLOSED', parent: FEATURE, status: 'Done' } }));
  go(f, [SUB]);
  assert.notEqual(f.state[SUB].status, 'Landed');
  assert.equal(f.state[FEATURE].status, 'Landed', 'the last open sub-issue of the Feature closed');
  assert.equal(f.state[FEATURE].state, 'OPEN', 'a Feature is never closed here');
});

test('Guarantee: a Sub-Feature with a sub-issue still open is left open and as it is, and a Task under a Sub-Feature closes without rolling the Feature up', () => {
  const T2 = `${REPO}#111`;
  const f = fakeBoard(board({ ...sub(), [T2]: { type: 'Task', state: 'OPEN', parent: SUB, status: 'In review' } }));
  go(f, [SUB]);
  assert.equal(f.state[SUB].state, 'OPEN');
  assert.equal(f.state[SUB].status, 'In review');
  go(f, [T2]);
  assert.equal(f.state[T2].status, 'Done');
  assert.equal(f.state[FEATURE].status, 'In progress', 'the Sub-Feature, not its Task, is the Feature\'s sub-issue: no roll-up from a Task beneath a Sub-Feature');
});

test('Guarantee: an untouched nested Feature, still typed Feature under a Feature, is closed and Done by its parent edge, as before', () => {
  const f = fakeBoard(board({ [SUB]: { type: 'Feature', state: 'OPEN', parent: FEATURE, status: 'In review' } }));
  go(f, [SUB]);
  assert.deepEqual([f.state[SUB].state, f.state[SUB].status], ['CLOSED', 'Done']);
});

test('Guarantee: a Feature under a Requirement that a pull request names is set Landed and left open, never closed and never Done', () => {
  const f = fakeBoard(board());
  go(f, [FEATURE]);
  assert.deepEqual([f.state[FEATURE].state, f.state[FEATURE].status], ['OPEN', 'Landed']);
  assert.deepEqual(f.closed, []);
});

test('Guarantee: an issue that cannot be found or is on no project does not stop the others the pull request names', () => {
  const f = fakeBoard(board());
  const ghost = `${REPO}#999`;
  const { failed, o } = go(f, [ghost, TASK]);
  assert.equal(failed, 0, o.errs.join('\n'));
  assert.deepEqual(f.closed, [TASK]);
  const bare = fakeBoard({ ...board(), [`${REPO}#120`]: { type: 'Task', state: 'OPEN', parent: FEATURE } });
  assert.equal(go(bare, [`${REPO}#120`, TASK]).failed, 0);
  assert.equal(bare.state[TASK].state, 'CLOSED');
  void REQUIREMENT;
});

test('F1: a Task under an older nested Feature (still typed Feature) under a Sub-Feature rolls nothing up: only a Feature under a Requirement is rolled to Landed', () => {
  const MID = `${REPO}#112`;
  const T = `${REPO}#113`;
  const f = fakeBoard(board({
    ...sub({ status: 'In progress' }),
    [MID]: { type: 'Feature', state: 'OPEN', parent: SUB, status: 'In progress' },
    [T]: { type: 'Task', state: 'OPEN', parent: MID, status: 'In review' },
  }));
  go(f, [T]);
  assert.equal(f.state[T].status, 'Done');
  assert.equal(f.state[MID].status, 'In progress', 'an old-typed Feature under a Sub-Feature is a Sub-Feature by position: not rolled up');
  assert.equal(f.state[FEATURE].status, 'In progress');
});
