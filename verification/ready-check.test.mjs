import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTEXT, DESCRIPTION_MAX, verdictOf, evaluate, run, dorOf, statusOf } from '../scripts/ready-check.mjs';

// The promise (NXD-Solutions/.github#462, under NXD-Solutions/dna#2494): a pull request naming a Task, Bug or Feature whose DoR field reads *Not checked* or *Failed* fails a required check
// that names the readiness check. Fixture reads only: no GitHub call anywhere in this suite. That the workflow does what these say is the run of the workflow on a scratch repository, recorded on the pull request.
const item = (dor, status, n = 7, type = 'Task') => ({ ref: `NXD-Solutions/x#${n}`, type, dor, status });
const state = (issues, headRef = 'feature/a') => evaluate({ issues, headRef });

test('Case: a draft pull request closing an item whose DoR field is empty in Backlog fails the check, naming the readiness check', () => {
  const r = state([item(null, 'Backlog')]);
  assert.equal(r.state, 'failure');
  assert.match(r.description, /NXD-Solutions\/x#7: no readiness check recorded/);
  assert.match(r.description, /readiness check \(DoR\)/);
  assert.ok(r.description.length <= DESCRIPTION_MAX);
});

test('an item whose check failed, or whose card is Ready with no record, fails too', () => {
  assert.equal(state([item('Failed', 'Backlog')]).state, 'failure');
  assert.equal(state([item(null, 'Ready')]).state, 'failure');
});

test('a Passed item lets the pull request pass; one unready item among several fails it and is the one named', () => {
  assert.equal(state([item('Passed', 'Ready')]).state, 'success');
  const r = state([item('Passed', 'Ready', 1), item(null, 'Backlog', 2)]);
  assert.equal(r.state, 'failure');
  assert.match(r.description, /#2/);
  assert.doesNotMatch(r.description, /#1:/);
});

test('Mutation: an item past Ready whose field is empty (not recorded) is left alone', () => {
  for (const status of ['In progress', 'In review', 'Landed', 'Done']) assert.equal(state([item(null, status)]).state, 'success', status);
});

test('an empty field whose stage could not be read fails: unread is no, never yes', () => {
  const r = state([item(null, null)]);
  assert.equal(r.state, 'failure');
  assert.match(r.description, /stage could not be read/);
  assert.equal(verdictOf(item('Someday', 'Ready')).ok, false, 'a value it does not know is not Passed');
});

test('a pull request naming no issue, and a release or automated one, is not this check\'s', () => {
  assert.equal(state([]).state, 'success');
  assert.equal(state([item(null, 'Backlog')], 'release/platform-44.2.0').state, 'success');
  assert.equal(state([item(null, 'Backlog')], 'automated/update-ai-coding-rules').state, 'success');
});

test('a kind that carries no DoR field passes whatever its field and stage read; each kind that does is held', () => {
  for (const type of ['Spike', 'Decision Request', 'Incident', 'Gap']) assert.equal(state([item(null, 'Backlog', 7, type)]).state, 'success', type);
  for (const type of ['Task', 'Bug', 'Feature', 'Sub-Feature']) assert.equal(state([item(null, 'Backlog', 7, type)]).state, 'failure', type);
  assert.equal(state([item(null, 'Backlog', 7, null)]).state, 'failure', 'a type that could not be read is no');
});

test('a gap issue, typed Task and labelled `gap`, passes; the same Task without the label is held', () => {
  assert.equal(state([{ ...item(null, 'Done'), labels: ['gap'] }, { ...item(null, 'Backlog', 8), labels: ['gap'] }]).state, 'success');
  assert.equal(state([{ ...item(null, 'Backlog'), labels: ['bug-ish'] }]).state, 'failure');
  assert.equal(state([{ ...item(null, 'Backlog'), labels: [] }]).state, 'failure');
});

test('the readers take the DoR field and the card Status out of GitHub\'s answer', () => {
  const node = { issueFieldValues: { nodes: [{ name: 'Passed', field: { name: 'DoR' } }, { name: 'x', field: { name: 'Other' } }] }, projectItems: { nodes: [{ fieldValueByName: null }, { fieldValueByName: { name: 'Ready' } }] } };
  assert.equal(dorOf(node), 'Passed');
  assert.equal(statusOf(node), 'Ready');
  assert.equal(dorOf({ issueFieldValues: { nodes: [] } }), null);
  assert.equal(statusOf({}), null);
});

test('a run sets the status on the pull request\'s head and nothing else', async () => {
  const calls = [];
  const readers = { pull: () => ({ headSha: 'abc123', headRef: 'feature/a', issues: [item(null, 'Backlog')] }) };
  const r = await run({ repo: 'NXD-Solutions/x', number: 5, readers, gh: (args) => { calls.push(args); return ''; } });
  assert.equal(r.state, 'failure');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('repos/NXD-Solutions/x/statuses/abc123'));
  assert.ok(calls[0].includes(`context=${CONTEXT}`));
});

test('the workflow files read the API and write one status; the caller is registered for every subscriber', () => {
  const reusable = readFileSync(new URL('../.github/workflows/ready-check-check.yml', import.meta.url), 'utf8');
  assert.match(reusable, /statuses: write/);
  assert.doesNotMatch(reusable, /pull_request_target|ref: \$\{\{ github\.event\.pull_request\.head/, 'no pull-request code is checked out');
  const caller = readFileSync(new URL('../distributed/ready-check.yml', import.meta.url), 'utf8');
  assert.match(caller, /ready-check-check\.yml@main/);
});
