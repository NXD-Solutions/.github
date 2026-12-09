import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTEXT, DESCRIPTION_MAX, acceptanceOf, verdictOf, evaluate, run } from '../scripts/ready-check.mjs';
import { itemHash } from '../scripts/item-hash.mjs';

// The promise (NXD-Solutions/.github#468, under NXD-Solutions/dna#2504): the readiness check of a pull request passes only when the item's newest `## Build: accepted` carries the item's present hash, read from its `Hash:` line
// with anything after the twelve characters ignored. It replaces the read of the DoR field (NXD-Solutions/.github#462). Fixture reads only: no GitHub call anywhere in this suite. That the workflow does what these say is the
// run of the workflow on a scratch repository, recorded on the pull request.
const BODY = ['**The need:** x', '**Invariant:** it holds', '- **Guarantee:** one', '  - **Case:** a', '  - **Mutation:** b'].join('\n');
const H = itemHash(BODY);
const note = (heading, lines = [], at = '2026-12-09T10:00:00Z') => ({ at, body: [`## ${heading}`, '**From session:** x', ...lines].join('\n') });
const accepted = (hash = H, at = '2026-12-09T10:00:00Z') => note('Build: accepted', ['**Team:** NXD-Solutions/x', `Hash: ${hash}`, 'Blockers: none'], at);
const item = (notes, n = 7, type = 'Task', extra = {}) => ({ ref: `NXD-Solutions/x#${n}`, type, body: BODY, notes, ...extra });
const state = (issues, headRef = 'feature/a') => evaluate({ issues, headRef });

test('Case: an item edited after its acceptance fails the check until its building team accepts it again', () => {
  const edited = item([accepted()], 7, 'Task', { body: `${BODY}\n- **Guarantee:** two` });
  const r = state([edited]);
  assert.equal(r.state, 'failure');
  assert.match(r.description, new RegExp(`NXD-Solutions/x#7: its acceptance is at ${H}, its lines are now [0-9a-f]{12}`));
  assert.match(r.description, /needs ## Build: accepted/);
  assert.ok(r.description.length <= DESCRIPTION_MAX);
  const again = { ...edited, notes: [accepted(), accepted(itemHash(edited.body), '2026-12-09T12:00:00Z')] };
  assert.equal(state([again]).state, 'success', 'accepted again at the new hash, the same pull request passes');
});

test('Mutation: the check reads no DoR field, and does not pass a stale hash or an item with no acceptance', () => {
  assert.equal(state([{ ...item([]), dor: 'Passed' }]).state, 'failure', 'a field that reads Passed is not read');
  assert.equal(state([item([accepted('000000000000')])]).state, 'failure', 'a stale hash');
  const none = state([item([])]);
  assert.equal(none.state, 'failure');
  assert.match(none.description, /NXD-Solutions\/x#7: its building team has not accepted it/);
});

test('an acceptance at the present hash passes; one item without it among several fails the pull request and is the one named', () => {
  assert.equal(state([item([accepted()])]).state, 'success');
  const r = state([item([accepted()], 1), item([], 2)]);
  assert.equal(r.state, 'failure');
  assert.match(r.description, /#2/);
  assert.doesNotMatch(r.description, /#1:/);
});

test('the newest `## Build: accepted` decides, whatever notes follow it: a review, a question or a later confirmation do not hide it, and an older acceptance does not stand over a newer one', () => {
  const follows = [accepted(H, '2026-12-09T10:00:00Z'), note('Review: changes requested', [], '2026-12-09T11:00:00Z'), note('Build: question', [], '2026-12-09T12:00:00Z'), note('Intent: confirmed', [`Hash: ${H}`], '2026-12-09T13:00:00Z'), note('Discussion', [], '2026-12-09T14:00:00Z')];
  assert.equal(state([item(follows)]).state, 'success');
  assert.equal(state([item([accepted(H, '2026-12-09T10:00:00Z'), accepted('000000000000', '2026-12-09T11:00:00Z')])]).state, 'failure', 'the newer acceptance is at another hash');
  assert.equal(state([item([accepted('000000000000', '2026-12-09T10:00:00Z'), accepted(H, '2026-12-09T11:00:00Z')])]).state, 'success');
  assert.equal(acceptanceOf([note('Intent: confirmed', [`Hash: ${H}`])]), null, 'an upstream confirmation is no acceptance');
});

test('the hash is the twelve lower-case hex characters, anything after them on the line ignored; one that is no hash is no acceptance (Manager-Assistant-v2#4567)', () => {
  assert.equal(state([item([note('Build: accepted', [`Hash: ${H} (checked twice)`])])]).state, 'success');
  assert.match(state([item([note('Build: accepted', ['Hash: ABCDEFABCDEF'])])]).description, /its newest acceptance carries no hash/);
  assert.match(state([item([note('Build: accepted', ['Hash: abc'])])]).description, /carries no hash/);
  assert.match(state([item([note('Build: accepted', [])])]).description, /carries no hash/);
});

test('an item whose notes could not be read fails, and one with more notes than were read says so', () => {
  assert.match(state([item(undefined)]).description, /its notes could not be read/);
  assert.match(state([item([], 7, 'Task', { moreNotes: true })]).description, /more than were read/);
  assert.equal(state([item([accepted()], 7, 'Task', { moreNotes: true })]).state, 'success', 'an acceptance found among the notes read stands');
});

test('Mutation: an item past Ready with no acceptance fails whatever its card reads: the check reads the note and its hash alone', () => {
  assert.equal(state([item([], 7, 'Task', { status: 'In progress' })]).state, 'failure');
  assert.equal(state([item([], 7, 'Task', { status: 'Done' })]).state, 'failure');
});

test('a pull request naming no issue, and a release or automated one, is not this check\'s', () => {
  assert.equal(state([]).state, 'success');
  assert.equal(state([item([])], 'release/platform-44.2.0').state, 'success');
  assert.equal(state([item([])], 'automated/update-ai-coding-rules').state, 'success');
});

test('a kind that carries no acceptance passes; each kind that does is held; a type that could not be read is no', () => {
  for (const type of ['Spike', 'Decision Request', 'Incident', 'Gap']) assert.equal(state([item([], 7, type)]).state, 'success', type);
  for (const type of ['Task', 'Bug', 'Feature', 'Sub-Feature']) assert.equal(state([item([], 7, type)]).state, 'failure', type);
  assert.equal(state([item([], 7, null)]).state, 'failure');
  assert.equal(verdictOf(item([], 7, undefined)).ok, false);
});

test('a gap issue, typed Task and labelled `gap`, passes; the same Task without the label is held', () => {
  assert.equal(state([item([], 7, 'Task', { labels: ['gap'] }), item([], 8, 'Task', { labels: ['gap'] })]).state, 'success');
  assert.equal(state([item([], 7, 'Task', { labels: ['bug-ish'] })]).state, 'failure');
  assert.equal(state([item([], 7, 'Task', { labels: [] })]).state, 'failure');
});

test('a run sets the status on the pull request\'s head and nothing else', async () => {
  const calls = [];
  const readers = { pull: () => ({ headSha: 'abc123', headRef: 'feature/a', issues: [item([])] }) };
  const r = await run({ repo: 'NXD-Solutions/x', number: 5, readers, gh: (args) => { calls.push(args); return ''; } });
  assert.equal(r.state, 'failure');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('repos/NXD-Solutions/x/statuses/abc123'));
  assert.ok(calls[0].includes(`context=${CONTEXT}`));
});

test('the workflow files read the API and write one status; the caller is registered for every subscriber', () => {
  const reusable = readFileSync(new URL('../.github/workflows/ready-check-check.yml', import.meta.url), 'utf8');
  assert.match(reusable, /statuses: write/);
  assert.match(reusable, /issues: read/, 'the notes of an issue are read with the workflow token');
  assert.match(reusable, /scripts\/item-hash\.mjs/,'the sparse checkout carries every script the check imports: a missing one fails the run, never the suite');
  assert.doesNotMatch(reusable, /pull_request_target|ref: \$\{\{ github\.event\.pull_request\.head/, 'no pull-request code is checked out');
  const caller = readFileSync(new URL('../distributed/ready-check.yml', import.meta.url), 'utf8');
  assert.match(caller, /ready-check-check\.yml@main/);
});

test('Mutation: a note counts only when it opens with the heading: a discussion comment quoting it mid-body, or a heading that merely begins with it, is no acceptance', () => {
  const quoted = { at: '2026-12-09T12:00:00Z', body: ['I read the note again.', '', '## Build: accepted', `Hash: ${H}`].join('\n') };
  assert.equal(acceptanceOf([quoted]), null, 'quoted below the first line');
  assert.equal(state([item([quoted])]).state, 'failure');
  assert.equal(acceptanceOf([{ at: '1', body: `## Build: acceptedly\nHash: ${H}` }]), null, 'a longer word is another heading');
  assert.equal(state([item([accepted(), quoted])]).state, 'success', 'a quoting comment neither hides nor replaces the real acceptance');
});
