import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTEXT, DESCRIPTION_MAX, nameOf, evaluate, statusFor, run } from '../scripts/review-verdict.mjs';

// The promise (NXD-Solutions/dna#2475), one test per guarantee. Fixture reads only: no GitHub call anywhere in this suite. That the workflow does what these say is the run of the
// workflow on the scratch repository, recorded on the pull request.
//
// Guarantee: a pull request into `main` must not read as passing while its newest `## Review:` verdict reads `changes requested`.

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PR_BODY = '**From session:** Framework [80dc8f]\n\nCloses #1';
const note = (id, answer, from = 'DNA [06bbe6]') => ({ id, body: `## Review: ${answer}\n\n**From session:** ${from}\n**Head reviewed:** ${HEAD}\n`, html_url: `https://github.com/NXD-Solutions/x/pull/5#issuecomment-${id}` });
const blocked = (notes, prBody = PR_BODY) => evaluate({ notes, prBody }).blocked;

test('a pull request whose newest verdict asks for changes is not passing, and the status names the review that asks', () => {
  const r = evaluate({ notes: [note(10, 'changes requested')], prBody: PR_BODY });
  assert.equal(r.blocked, true);
  const s = statusFor(r, { prBody: PR_BODY });
  assert.equal(s.state, 'failure');
  assert.match(s.description, /DNA \[06bbe6\] asks for changes/);
  assert.equal(s.targetUrl, 'https://github.com/NXD-Solutions/x/pull/5#issuecomment-10', 'the status links to the review');
  assert.ok(s.description.length <= DESCRIPTION_MAX);
});

test('a pull request with no review note at all is not made red by this check', () => {
  assert.equal(blocked([]), false);
  assert.equal(blocked([{ id: 1, body: 'chat, not a review note' }]), false);
  assert.equal(statusFor(evaluate({ notes: [], prBody: PR_BODY }), { prBody: PR_BODY }).state, 'success');
});

test('a session other than the author posting `## Review: approved` after the request makes it pass', () => {
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework Steward')]), false);
});

test('an approval from the author\'s own session leaves it not passing: the same name with or without its id is one session', () => {
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework [80dc8f]')]), true);
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'framework')]), true, 'the id is not part of the name');
  assert.equal(nameOf('DNA [06bbe6]'), nameOf('DNA'));
  assert.equal(nameOf('DNA Steward (4)'), 'dna steward', 'an aside in parentheses is not part of the name');
});

test('an approval that is not the literal `approved` clears nothing, and an approval before the request clears nothing', () => {
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approve', 'Framework Steward')]), true);
  assert.equal(blocked([note(9, 'approved', 'Framework Steward'), note(10, 'changes requested')]), true, 'the newest verdict decides, whatever approved before it');
});

test('the order is the order they were posted, not the order they were read: a later request over an earlier approval holds it', () => {
  assert.equal(blocked([note(12, 'changes requested'), note(10, 'changes requested'), note(11, 'approved', 'Framework Steward')]), true);
  assert.equal(blocked([note(11, 'approved', 'Framework Steward'), note(10, 'changes requested')]), false);
});

test('a pull request that names no session has no author to exclude: an approval cannot be read as independent there, and the status says to name the session', () => {
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework Steward')], 'no session line'), true);
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework Steward')], ''), true);
  assert.match(statusFor(evaluate({ notes: [note(10, 'changes requested')], prBody: 'none' }), { prBody: 'none' }).description, /From session/);
  assert.equal(blocked([], 'no session line'), false, 'with no request standing, an unnamed author blocks nothing');
});

test('an approval that names no session clears nothing', () => {
  assert.equal(blocked([note(10, 'changes requested'), { id: 11, body: '## Review: approved\n\n**Head reviewed:** x\n' }]), true);
});

test('a later request after an independent approval holds it again, and a later independent approval clears that', () => {
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework Steward'), note(12, 'changes requested')]), true);
  assert.equal(blocked([note(10, 'changes requested'), note(11, 'approved', 'Framework Steward'), note(12, 'changes requested'), note(13, 'approved', 'Framework Steward')]), false);
});

test('Mutation: a run reads the notes again each time: red on the note with no push, still red after a commit, green on an independent approval with no push', async () => {
  const posted = [];
  const gh = (args) => { posted.push(args); return ''; };
  const pull = (headSha) => () => ({ headSha, baseRef: 'main', draft: false, body: PR_BODY });
  const readers = (headSha, notes) => ({ pull: pull(headSha), notes: () => notes });
  const env = { gh, repo: 'NXD-Solutions/x', number: 5 };
  const NEW_HEAD = 'b'.repeat(40);
  const states = () => posted.filter((a) => a.some((x) => x.startsWith('state='))).map((a) => `${a.find((x) => x.startsWith('state='))}@${a.join(' ').match(/statuses\/(\w+)/)[1].slice(0, 7)}`);

  assert.equal((await run({ ...env, readers: readers(HEAD, []) })).state, 'success');
  assert.equal((await run({ ...env, readers: readers(HEAD, [note(10, 'changes requested')]) })).state, 'failure', 'posting the note, with no push');
  assert.equal((await run({ ...env, readers: readers(NEW_HEAD, [note(10, 'changes requested')]) })).state, 'failure', 'a commit alone does not clear it');
  assert.equal((await run({ ...env, readers: readers(NEW_HEAD, [note(10, 'changes requested'), note(11, 'approved', 'Framework Steward')]) })).state, 'success', 'an independent approval, with no push');
  assert.deepEqual(states(), ['state=success@a1b2c3d', 'state=failure@a1b2c3d', 'state=failure@bbbbbbb', 'state=success@bbbbbbb']);
});

test('the status is one fixed context, `review-verdict`, on the pull request\'s head, and a draft or a pull request into another branch is left alone', async () => {
  assert.equal(CONTEXT, 'review-verdict');
  const posted = [];
  const gh = (args) => { posted.push(args.join(' ')); return ''; };
  const base = { gh, repo: 'NXD-Solutions/x', number: 5 };
  const readers = (over) => ({ pull: () => ({ headSha: HEAD, baseRef: 'main', draft: false, body: PR_BODY, ...over }), notes: () => [note(10, 'changes requested')] });
  assert.equal((await run({ ...base, readers: readers({ draft: true }) })).skipped, true);
  assert.equal((await run({ ...base, readers: readers({ baseRef: 'landed/x' }) })).skipped, true, 'a landing branch has its own admission');
  assert.equal(posted.length, 0);
  await run({ ...base, readers: readers({}) });
  assert.equal(posted.length, 1);
  assert.match(posted[0], new RegExp(`statuses/${HEAD}`));
  assert.match(posted[0], /context=review-verdict/);
});

// The shape of the workflow files. Reading text is not the proof (the run on the scratch repository is); these keep the pieces the run relies on from being edited away unnoticed.
const caller = readFileSync(new URL('../distributed/review-verdict.yml', import.meta.url), 'utf8');
const reusable = readFileSync(new URL('../.github/workflows/review-verdict-check.yml', import.meta.url), 'utf8');

test('the caller runs again when a condition changes, not only on a push: a pull request into main, and a comment that opens `## Review:` created, edited or deleted', () => {
  assert.match(caller, /pull_request:\s*\n\s*branches:\s*\n\s*- main\s*\n\s*types: \[[^\]]*opened[^\]]*synchronize[^\]]*ready_for_review[^\]]*\]/);
  assert.match(caller, /issue_comment:\s*\n\s*types: \[created, edited, deleted\]/);
  assert.match(caller, /startsWith\(github\.event\.comment\.body, '## Review:'\)/);
  assert.match(caller, /startsWith\(github\.event\.changes\.body\.from, '## Review:'\)/, 'a note edited so it no longer opens `## Review:` is heard, or its request would stand');
});

test('the caller grants the status write and reads the rest, and the job runs no pull-request code', () => {
  assert.match(caller, /statuses: write/);
  assert.ok(!/(?:contents|issues|actions|checks|packages|pull-requests):\s*write/.test(caller));
  assert.ok(!/ref: \$\{\{ github\.(?:event\.pull_request\.head|head_ref)/.test(reusable));
  assert.ok(!/pull_request_target/.test(caller + reusable));
  assert.match(reusable, /repository: NXD-Solutions\/\.github/);
});

test('one run per pull request, the latest event\'s, so a later evaluation is never overtaken by an earlier one', () => {
  assert.match(reusable, /concurrency:\s*\n\s*group: review-verdict-\$\{\{ github\.repository \}\}-\$\{\{ inputs\.number \}\}\s*\n\s*cancel-in-progress: true/);
});

test('the job checks out every script the run imports: the verdict script, the note readers it shares with the admission, and what those import', () => {
  for (const f of ['scripts/review-verdict.mjs', 'scripts/landing-admission.mjs', 'scripts/pr-names-issue.mjs']) assert.ok(reusable.includes(f), f);
});
