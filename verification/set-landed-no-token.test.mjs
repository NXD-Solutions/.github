import { test } from 'node:test';
import assert from 'node:assert/strict';
import { land, run } from '../scripts/set-landed.mjs';
import { REPO, fakeBoard, REQUIREMENT, FEATURE, TASK, board } from './fake-board.mjs';

// The promise (NXD-Solutions/dna#2260): the workflow closes an issue with its own token, which holds no secret, and writes a card only when a project token reaches the job.
// An organisation's secrets do not reach a private repository on the Free plan, so a subscriber may have no project token (observed on NXD-Solutions/test-board).
// Written before the script. That a workflow run does the same is the run on the test repository, recorded on the issue.

const ENV = { PR_MERGED: 'true', PR_BASE: 'feature/flow', PR_REPO: REPO, CLOSE_TOKEN: 'c' };
const out = () => ({ lines: [], errs: [], warns: [], sum: [], log(l) { this.lines.push(l); }, err(l) { this.errs.push(l); }, warn(l) { this.warns.push(l); }, summary(l) { this.sum.push(l); } });
const go = (f, body, env = {}) => { const o = out(); const code = run({ env: { ...ENV, ...env, PR_BODY: body }, gql: f.gql, close: f.close, pulls: () => [], log: (l) => o.log(l), err: (l) => o.err(l), warn: (l) => o.warn(l), summary: (l) => o.summary(l) }); return { code, o }; };

test('with no project token a Task is closed with the workflow\'s own token, its card is not written, and the run is green with a warning naming it', () => {
  const f = fakeBoard(board());
  const { code, o } = go(f, 'Closes #101');
  assert.equal(code, 0);
  assert.deepEqual(f.closed, [TASK]);
  assert.deepEqual(f.writes, []);
  assert.equal(f.state[TASK].status, 'In review', 'the card is left to the project\'s own automation');
  assert.equal(o.warns.length, 2, 'the Task card, and the Feature Landed since it was the last sub-issue');
  assert.match(o.warns[0], /#101/);
  assert.match(o.warns.join('\n'), /project's own automation/);
  assert.match(o.sum.join('\n'), /#101/);
});

test('with a project token the card is written as before: no warning and no skipped write', () => {
  const f = fakeBoard(board());
  const { code, o } = go(f, 'Closes #101', { GH_TOKEN: 't' });
  assert.equal(code, 0);
  assert.equal(f.state[TASK].status, 'Done');
  assert.deepEqual(o.warns, []);
  assert.deepEqual(o.sum, []);
});

test('Mutation: a close that fails fails the run, with or without a project token', () => {
  for (const env of [{}, { GH_TOKEN: 't' }]) {
    const f = fakeBoard(board());
    const o = out();
    const code = run({ env: { ...ENV, ...env, PR_BODY: 'Closes #101' }, gql: f.gql, close: () => { throw new Error('issues: write was refused'); }, pulls: () => [], log() {}, err: (l) => o.err(l), warn: (l) => o.warn(l), summary() {} });
    assert.equal(code, 1, JSON.stringify(env));
    assert.match(o.errs.join('\n'), /#101.*issues: write was refused/);
  }
});

test('with no project token, a top-level Feature named alone is green, never silent: a warning and a summary line name what is left to the hub', () => {
  const f = fakeBoard(board());
  const { code, o } = go(f, `Closes #100`);
  assert.equal(code, 0);
  assert.deepEqual(f.closed, []);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(o.errs, []);
  assert.match(o.warns.join('\n'), /#100.*Landed.*moveto: landed/);
  assert.match(o.sum.join('\n'), /#100/);
});

test('with no project token, the last sub-issue closed leaves its top-level Feature\'s Landed to the hub, named in a warning, and writes nothing', () => {
  const f = fakeBoard(board());
  const { code, o } = go(f, 'Closes #101');
  assert.equal(code, 0);
  assert.equal(f.state[FEATURE].status, 'In progress');
  assert.match(o.warns.join('\n'), /#100.*Landed.*moveto: landed/);
  assert.match(o.sum.join('\n'), /#100/);
});

test('with no project token, a Task with a sub-issue open is left open and as it is, named for the hub, and the run is green', () => {
  const f = fakeBoard(board({ [`${REPO}#102`]: { type: 'Task', state: 'OPEN', parent: TASK, status: 'In progress' } }));
  const { code, o } = go(f, 'Closes #101');
  assert.equal(code, 0);
  assert.deepEqual(f.closed, []);
  assert.match(o.warns.join('\n'), /#101.*still open.*for the hub/);
  assert.match(o.sum.join('\n'), /#101/);
});

test('with no project token, a Task already closed is not closed twice and no card write is claimed', () => {
  const f = fakeBoard(board());
  go(f, 'Closes #101');
  const again = go(f, 'Closes #101');
  assert.equal(again.code, 0);
  assert.deepEqual(f.closed, [TASK]);
  assert.deepEqual(f.writes, []);
});

test('an issue of another repository is left alone with no project token too', () => {
  const f = fakeBoard(board({ 'NXD-Solutions/Other#7': { type: 'Task', state: 'OPEN', status: 'In review' } }));
  const { code } = go(f, 'Closes NXD-Solutions/Other#7\nCloses #101');
  assert.equal(code, 0);
  assert.deepEqual(f.closed, [TASK]);
});

test('a run with neither token fails visibly: nothing can be closed, nothing is read', () => {
  const f = fakeBoard(board());
  const o = out();
  const code = run({ env: { PR_MERGED: 'true', PR_BASE: 'feature/flow', PR_REPO: REPO, PR_BODY: 'Closes #101' }, gql: f.gql, close: f.close, log() {}, err: (l) => o.err(l), warn() {}, summary() {} });
  assert.equal(code, 1);
  assert.deepEqual(f.closed, []);
  assert.ok(o.errs.length > 0);
});

test('land with cards off and a Requirement parent: nothing is written to any card', () => {
  const f = fakeBoard(board());
  const o = out();
  const failed = land([TASK], f.gql, (l) => o.log(l), (l) => o.err(l), f.close, { cards: false, warn: (l) => o.warn(l) });
  assert.equal(failed, 0);
  assert.equal(REQUIREMENT, `${REPO}#99`);
  assert.deepEqual(f.writes, []);
});
