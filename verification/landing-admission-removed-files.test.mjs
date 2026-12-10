import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONDITIONS, FILES_CAP, evaluateCandidate, keptRemoved, ghReaders, run } from '../scripts/landing-admission.mjs';

// The promise (NXD-Solutions/dna#2378): a candidate's pull request is refused admission when its tree holds a file the default branch removed after the landing branch was created,
// and the refusal names each such file. The landing branch's start is the commit of the default branch it was created from, read as the first parent of the oldest commit the candidate carries
// that the default branch lacks, so it stays fixed when the landing branch takes the default branch in. Fixture reads only: gh is a stub that answers the three compares.

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const START = '0123456789abcdef0123456789abcdef01234567';
const MEETS = { statuses: [{ context: 'landing-gate', state: 'success' }], comparison: 'ahead', checkRuns: [], draft: false, mergeState: 'clean', mergeable: true };
const failing = (extra) => evaluateCandidate({ ...MEETS, ...extra }).failures.map((f) => f.condition);

test('Guarantee: a candidate holding a file the default branch removed is refused, naming each file', () => {
  const r = evaluateCandidate({ ...MEETS, kept: ['x.md', 'docs/y.md'] });
  assert.equal(r.admitted, false);
  assert.deepEqual(r.failures.map((f) => f.condition), [CONDITIONS.removed]);
  assert.match(r.failures[0].detail, /x\.md, docs\/y\.md/);
  assert.match(r.failures[0].detail, /restore each on main first, by a pull request into main that adds each/);
  assert.match(r.failures[0].detail, /take each out of the landing branch/);
});

test('Guarantee: once the default branch restores the file, nothing is kept and the candidate is admitted', () => {
  assert.equal(evaluateCandidate({ ...MEETS, kept: [] }).admitted, true);
  assert.deepEqual(failing({ kept: [] }), []);
});

test('Mutation: a read that failed is a refusal naming the cause, never an admission', () => {
  const r = evaluateCandidate({ ...MEETS, keptError: 'HTTP 502' });
  assert.equal(r.admitted, false);
  assert.match(r.failures[0].detail, /could not be read \(HTTP 502\).*never admitted/);
});

test('the files a candidate keeps are those the default branch removed or renamed away that the candidate adds back against it', () => {
  assert.deepEqual(keptRemoved({ removed: ['b.md', 'a.md', 'gone.md'], added: ['a.md', 'b.md', 'new.md'] }), ['a.md', 'b.md']);
  assert.deepEqual(keptRemoved({ removed: [], added: ['new.md'] }), [], 'a file only the landing branch adds is not one the default branch removed');
  assert.deepEqual(keptRemoved({ removed: ['a.md'], added: [] }), [], 'a removal the landing branch accepted is not kept');
  assert.deepEqual(keptRemoved({}), []);
});

// gh answers the three reads of the reader: the oldest commit's first parent, the files the default branch removed since it, the files the candidate adds against the default branch.
const ghFor = ({ start = START, removed = [], added = [] }) => (args) => {
  const url = args.find((a) => a.startsWith('repos/')) ?? '';
  const jq = args[args.indexOf('--jq') + 1] ?? '';
  if (url.includes(`compare/main...${HEAD}`) && jq.includes('parents[0]')) return start;
  if (url.includes(`compare/${START}...main`)) return removed.map((p) => JSON.stringify(typeof p === 'string' ? { s: 'removed', f: p } : p)).join('\n');
  if (url.includes(`compare/main...${HEAD}`)) return added.map((p) => JSON.stringify({ s: 'added', f: p })).join('\n');
  throw new Error(`unexpected read: ${args.join(' ')}`);
};

test('Case: the landing branch keeps x.md which main removed after it was created: the reader names x.md; once main restores it, nothing', async () => {
  const kept = await ghReaders({ repo: 'o/r', number: 1, gh: ghFor({ removed: ['x.md', 'old.md'], added: ['x.md', 'brand-new.md'] }) }).keptRemoved({ baseRef: 'main', headSha: HEAD });
  assert.deepEqual(kept, ['x.md']);
  const restored = await ghReaders({ repo: 'o/r', number: 1, gh: ghFor({ removed: ['old.md'], added: ['brand-new.md'] }) }).keptRemoved({ baseRef: 'main', headSha: HEAD });
  assert.deepEqual(restored, [], 'x.md is on main again, so the candidate no longer adds it back');
});

test('a candidate carrying no commit beyond the default branch has nothing to bring back', async () => {
  const kept = await ghReaders({ repo: 'o/r', number: 1, gh: ghFor({ start: '' }) }).keptRemoved({ baseRef: 'main', headSha: HEAD });
  assert.deepEqual(kept, []);
});

const readersFor = (keptRemovedReader) => ({
  pull: () => ({ headSha: HEAD, baseRef: 'main', headRef: 'candidate/c1', draft: false, mergeState: 'clean', mergeable: true, body: '' }),
  adopted: async () => true, testFailure: async () => null, notes: () => [], comments: () => [], checkRuns: () => [], statuses: () => MEETS.statuses, compare: () => 'ahead', keptRemoved: keptRemovedReader, linked: async () => [],
});

test('a run on a candidate that keeps a removed file sets a failure status naming the condition, and posts the file in its comment', async () => {
  const posted = [];
  const r = await run({ gh: (a) => { posted.push(a.join(' ')); return ''; }, repo: 'o/r', number: 9, readers: readersFor(async () => ['x.md']) });
  assert.equal(r.admitted, false);
  assert.equal(r.state, 'failure');
  assert.match(posted.join('\n'), /x\.md/);
});

test('a run whose read of the removed files throws returns the candidate and says why, instead of failing the job or admitting it', async () => {
  const r = await run({ gh: () => '', repo: 'o/r', number: 9, readers: readersFor(async () => { throw new Error('HTTP 502'); }) });
  assert.equal(r.admitted, false);
  assert.ok(r.failures.some((f) => /HTTP 502/.test(f.detail)));
});

test('a renamed-away file counts as removed, and a file the landing branch only modifies is not one the candidate adds back', async () => {
  const gh = ghFor({ removed: [{ s: 'renamed', f: 'new-name.md', p: 'old-name.md' }, { s: 'modified', f: 'm.md' }], added: ['old-name.md'] });
  assert.deepEqual(await ghReaders({ repo: 'o/r', number: 1, gh }).keptRemoved({ baseRef: 'main', headSha: HEAD }), ['old-name.md']);
});

test('Mutation: a compare that lists the GitHub cap of files may be cut, so the read fails and the candidate is returned, never admitted', async () => {
  const many = Array.from({ length: FILES_CAP }, (_, i) => `f${i}.md`);
  await assert.rejects(ghReaders({ repo: 'o/r', number: 1, gh: ghFor({ removed: many, added: ['x.md'] }) }).keptRemoved({ baseRef: 'main', headSha: HEAD }), /GitHub's cap/);
  const r = await run({ gh: () => '', repo: 'o/r', number: 9, readers: readersFor(async () => { throw new Error(`a compare lists ${FILES_CAP} files, GitHub's cap, so it may be cut`); }) });
  assert.equal(r.admitted, false);
});
