import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { evaluate, run, ghReaders, sessionOf, CONDITIONS } from '../scripts/landing-admission.mjs';
import { parseChecked, parseFindings, sectionDiff, matchesPath, standsFailure } from '../scripts/review-stands.mjs';

// The promise (NXD-Solutions/.github#470, the review Guarantees of NXD-Solutions/dna#2513), one test per guarantee, its Case and its Mutation. Fixture reads only: no GitHub call anywhere in
// this suite. That the workflow does what these say is the run of the workflow on a scratch pull request, recorded on the issue.

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const EARLIER = '1111111111111111111111111111111111111111';
const FIX = 'bbbbbbbb22222222222222222222222222222222'; // the commit that answers a finding
const PR_BODY = '**From session:** framework\n\nCloses #1';
const green = { name: 'pre-push / build+test', status: 'completed', conclusion: 'success' };
const note = (id, { checked, findings = '', answer = 'approved', head = EARLIER, from = 'reviewer' } = {}) => ({
  id,
  body: `## Review: ${answer}\n\n**From session:** ${from}\n**Head reviewed:** ${head}\n${checked === undefined ? '' : `**Checked:** ${checked}\n`}${findings}`,
});
const finding = (id, where) => `\n**${id} — read, not run:** a finding.\n${where === undefined ? '' : `**Where:** ${where}\n`}**Disposition:** replace — the other way\n`;
const answer = (id, text, { from = 'framework' } = {}) => ({ id, body: `**From session:** ${from}\n\n${text}` });
const unchangedSections = { found: true, sectionChanged: false, outsideChanged: true };
const since = (files, extra = {}) => ({ ancestor: true, commits: [FIX], files, sections: {}, ...extra });

const MEETS = { linkedIssues: [{ repo: 'NXD-Solutions/x', number: 1 }], requiredChecks: ['pre-push / build+test'], checkRuns: [green], prBody: PR_BODY, headSha: HEAD, draft: false, mergeState: 'clean', mergeable: true, statuses: [] };
const verdict = (notes, s) => evaluate({ ...MEETS, notes, since: s });
const approvalFails = (notes, s) => verdict(notes, s).failures.some((f) => f.condition === CONDITIONS.approval);

test('Guarantee 1: an approval at an earlier head stands when its note states what it checked and no change since, by the pull request\'s own commits, touches any of it', () => {
  // The case: dna#2521 — the reviewer judged one section of jira-cloud.md, the principal reworded the need under another heading of the same file.
  const notes = [note(10, { checked: 'jira-cloud.md#Buildability' })];
  assert.equal(approvalFails(notes, since(['jira-cloud.md'], { sections: { 'jira-cloud.md': unchangedSections } })), false);
  // A take-in of the base that changed none of the pull request's own files is no change at all.
  assert.equal(approvalFails(notes, since([])), false);
  assert.equal(approvalFails([note(10, { checked: 'src/**, docs/a.md' })], since(['README.md', 'docs/b.md'])), false);
  assert.equal(approvalFails([note(10, { checked: 'whole' })], since([])), false, '`whole` with no change since still stands');
});

test('Mutation of Guarantee 1: a note with no **Checked:** line, an earlier head that is not an ancestor, or a read that failed or was not made is never a standing approval', () => {
  const some = since(['x.md']);
  assert.equal(approvalFails([note(10)], since([])), true, 'no Checked line keeps the exact-head rule');
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], { ...since([]), ancestor: false }), true, 'a rewritten history is new work');
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], { error: 'boom' }), true);
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], undefined), true);
  assert.match(verdict([note(10)], some).failures[0].detail, /no "\*\*Checked:\*\*" line/);
  assert.match(verdict([note(10, { checked: 'src/**' })], { error: 'boom' }).failures[0].detail, /could not be read \(boom\)/);
  assert.equal(approvalFails([note(10, { head: HEAD })], undefined), false, 'an approval at the head itself needs no read of what changed');
});

test('Guarantee 2: an approval at an earlier head does not stand when a change since lies within what its note says the reviewer checked, and the pull request is returned for a new review', () => {
  const notes = [note(10, { checked: 'jira-cloud.md#Buildability' })];
  const changed = { found: true, sectionChanged: true, outsideChanged: false };
  const r = verdict(notes, since(['jira-cloud.md'], { sections: { 'jira-cloud.md': changed } }));
  assert.deepEqual(r.failures.map((f) => f.condition), [CONDITIONS.approval]);
  assert.match(r.failures[0].detail, /within what the reviewer checked: jira-cloud\.md/);
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], since(['src/a/b.js'])), true, 'a glob matches a nested file');
  assert.equal(approvalFails([note(10, { checked: 'whole' })], since(['anything.md'])), true, '`whole` means every change');
  // A mistyped heading names nothing the reviewer checked, so it is read as the whole file, never as nothing.
  assert.equal(approvalFails(notes, since(['jira-cloud.md'], { sections: { 'jira-cloud.md': { found: false, sectionChanged: false, outsideChanged: false } } })), true);
});

test('Mutation of Guarantee 2: a conflict resolved in a checked file is the pull request\'s own change there, and one in an unchecked file is not', () => {
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], since(['src/conflict.js'])), true);
  assert.equal(approvalFails([note(10, { checked: 'src/**' })], since(['docs/conflict.md'])), false);
});

test('Guarantee 3: an approval at an earlier head stands when every change since lies in what the findings\' **Where:** lines name, each finding is answered with the commit, and the reviewer posted nothing newer', () => {
  const findings = finding('F1', 'a.md');
  const notes = [note(10, { checked: 'a.md, b.md', findings }), answer(11, `**Answers:** F1, ${FIX.slice(0, 10)}`)];
  assert.equal(approvalFails(notes, since(['a.md'])), false, 'a change inside a checked file, in the finding\'s own file, answered');
  // The author's answer is no verdict on the finding's intent: it is only what bounds the change, and that is left unasserted.
  assert.equal(approvalFails(notes, since(['a.md', 'b.md'])), true, 'a change outside what the finding names, though checked, is returned');
  // A section named by the finding covers its file only while nothing outside the section changed.
  const sectioned = [note(10, { checked: 'a.md', findings: finding('F1', 'a.md#The need') }), answer(11, `**Answers:** F1, ${FIX}`)];
  assert.equal(approvalFails(sectioned, since(['a.md'], { sections: { 'a.md': { found: true, sectionChanged: true, outsideChanged: false } } })), false);
  assert.equal(approvalFails(sectioned, since(['a.md'], { sections: { 'a.md': { found: true, sectionChanged: true, outsideChanged: true } } })), true);
});

test('Mutation of Guarantee 3: an answer from the reviewer or another session, posted before the note, naming no commit of the pull request, or a finding naming nothing, does not admit', () => {
  const base = { checked: 'a.md', findings: finding('F1', 'a.md') };
  const ok = `**Answers:** F1, ${FIX}`;
  assert.equal(approvalFails([note(10, base), answer(11, ok, { from: 'reviewer' })], since(['a.md'])), true, 'not the author\'s session');
  assert.equal(approvalFails([answer(9, ok), note(10, base)], since(['a.md'])), true, 'an answer older than the note answers nothing in it');
  assert.equal(approvalFails([note(10, base), answer(11, '**Answers:** F1, cccccccccc')], since(['a.md'])), true, 'a commit that is not one the pull request made after the review');
  assert.equal(approvalFails([note(10, { checked: 'a.md', findings: finding('F1') }), answer(11, ok)], since(['a.md'])), true, 'a finding with no **Where:** covers no change');
  assert.equal(approvalFails([note(10, base), answer(11, ok), note(12, { answer: 'changes requested' })], since(['a.md'])), true, 'the reviewer\'s newer note decides');
});

test('NXD-Solutions/.github#492 Guarantee 1: an approval stands when every change lies outside its **Checked:**, whether or not its findings are answered; a reopened finding is the reviewer\'s newer `changes requested`, which decides as today', () => {
  const unanswered = [note(10, { checked: 'a.md', findings: finding('F1', 'a.md') })];
  assert.equal(approvalFails(unanswered, since(['c.md'])), false, 'the Case: an unanswered finding, a change to c.md only');
  const partly = [note(10, { checked: 'src/**', findings: finding('F1', 'a.md') + finding('F2', 'a.md') }), answer(11, `**Answers:** F1, ${FIX}`)];
  assert.equal(approvalFails(partly, since(['docs/x.md'])), false, 'one finding answered, one not, the change outside');
  assert.equal(approvalFails([...partly, note(12, { answer: 'changes requested', head: HEAD })], since(['docs/x.md'])), true, 'a reopened finding');
});

test('NXD-Solutions/.github#492 Guarantee 2: a change inside **Checked:** stands only within what answered findings name, and the refusal names the unanswered finding', () => {
  const base = { checked: 'a.md', findings: finding('F1', 'a.md') };
  assert.equal(approvalFails([note(10, base), answer(11, `**Answers:** F1, ${FIX}`)], since(['a.md'])), false, 'answered: it stands');
  const r = verdict([note(10, base)], since(['a.md']));
  assert.match(r.failures[0].detail, /F1 .* not answered/, 'unanswered: refused, naming F1');
  // Mutation: counting an unanswered finding's **Where:** would admit this one.
  const two = [note(10, { checked: 'a.md, b.md', findings: finding('F1', 'a.md') + finding('F2', 'b.md') }), answer(11, `**Answers:** F1, ${FIX}`)];
  assert.equal(approvalFails(two, since(['a.md', 'b.md'])), true, 'b.md lies only in what the unanswered F2 names');
  assert.match(verdict(two, since(['a.md', 'b.md'])).failures[0].detail, /F2 .* not answered/);
  assert.doesNotMatch(verdict(two, since(['a.md', 'b.md'])).failures[0].detail, /F1 /);
});

test('Mutation of Guarantee 4: the unanswered-finding condition applies only to the earlier-head path, so an approval at the present head with an open finding is admitted as today', () => {
  const open = note(10, { head: HEAD, findings: finding('F1', 'a.md') });
  assert.equal(approvalFails([open], undefined), false);
});

test('the note\'s lines are read as written: Checked takes globs, `path#Heading` or `whole`; each finding\'s Where is the line under it; CRLF and backticks read the same', () => {
  assert.deepEqual(parseChecked('**Checked:** `src/**`, jira-cloud.md#Write scopes\r\n'), { entries: [{ path: 'src/**' }, { path: 'jira-cloud.md', heading: 'Write scopes' }] });
  assert.deepEqual(parseChecked('**Checked:** whole'), { whole: true });
  assert.equal(parseChecked('no line'), null);
  assert.deepEqual(parseFindings(`${finding('F1', 'a.md, b.md#X')}${finding('F2')}`).map((f) => [f.id, f.where.length]), [['F1', 2], ['F2', 0]]);
  assert.ok(matchesPath('src/**', 'src/a/b.js') && !matchesPath('src/*', 'src/a/b.js') && matchesPath('docs/', 'docs/a/b.md') && !matchesPath('a.md', 'xa.md'));
});

test('a markdown section runs from its heading to the next heading of its level or above; a deeper heading is inside it; a fenced `#` line is no heading', () => {
  const before = '# T\n## The need\nold\n### Detail\nd\n## Other\no\n```\n## The need\n```\n';
  assert.deepEqual(sectionDiff(before, before.replace('old', 'new'), ['The need']), { found: true, sectionChanged: true, outsideChanged: false });
  assert.deepEqual(sectionDiff(before, before.replace('\no\n', '\nO\n'), ['The need']), { found: true, sectionChanged: false, outsideChanged: true });
  assert.equal(sectionDiff(before, before.replace('\nd\n', '\nD\n'), ['The need']).sectionChanged, true, 'the deeper heading is inside the section');
  assert.equal(sectionDiff(before, before, ['Missing']).found, false);
  assert.equal(sectionDiff(null, before, ['The need']).found, false, 'a file absent at the reviewed head is a change');
});

// The reads over gh, against a fake that answers each API path from fixtures.
const fakeGh = (fixture, log = []) => (args) => {
  const url = args.find((a) => a.startsWith('repos/'));
  log.push(url);
  if (url.includes('/compare/')) {
    const [range] = url.split('/compare/')[1].split('?');
    const hit = fixture.compare[range];
    if (hit === undefined) throw new Error('Not Found (HTTP 404)');
    return args.includes('.status') ? hit.status : hit.out.map((x) => JSON.stringify(x)).join('\n');
  }
  if (url.includes('/pulls/')) return fixture.pullCommits.map((sha) => JSON.stringify({ sha })).join('\n');
  if (url.includes('/commits/')) return JSON.stringify(fixture.parents[url.split('/commits/')[1]]);
  if (url.includes('/contents/')) {
    const [file, ref] = [url.split('/contents/')[1].split('?ref=')[0], url.split('?ref=')[1]];
    const text = fixture.contents[`${ref}:${decodeURIComponent(file)}`];
    if (text === undefined) throw new Error('Not Found (HTTP 404)');
    return text;
  }
  throw new Error(`unexpected ${url}`);
};

test('the read of what changed since: only the pull request\'s own commits count, and a take-in of the base adds a file only where its resolution differs from both parents', async () => {
  const OWN = 'cccccccc33333333333333333333333333333333'; const MERGE = 'dddddddd44444444444444444444444444444444'; const BASE = 'eeeeeeee55555555555555555555555555555555'; const P2 = 'ffffffff66666666666666666666666666666666';
  const files = (...names) => names.map((f) => ({ f }));
  const fixture = {
    compare: {
      [`${EARLIER}...${HEAD}`]: { status: 'ahead', out: [{ sha: OWN }, { sha: BASE }, { sha: MERGE }] },
      [`${EARLIER}...${OWN}`]: { status: 'ahead', out: [] },
      [`${EARLIER}...${MERGE}`]: { status: 'ahead', out: files('a.md') },
      [`${EARLIER}...${P2}`]: { status: 'ahead', out: files('a.md') },
      [`${OWN}...${MERGE}`]: { out: files('base-only.txt', 'conflict.txt') },
      [`${P2}...${MERGE}`]: { out: files('pr-only.txt', 'conflict.txt') },
      [`${EARLIER}...${OWN}?per_page=100`]: { out: [] },
    },
    pullCommits: [OWN, MERGE],
    parents: { [OWN]: [EARLIER], [MERGE]: [OWN, P2] },
    contents: {},
  };
  // The own commit changes a.md against its parent EARLIER; the merge's two compares are keyed by parent.
  fixture.compare[`${EARLIER}...${OWN}`] = { out: files('a.md') };
  const readers = ghReaders({ repo: 'NXD-Solutions/x', number: 5, gh: fakeGh(fixture), sleep: async () => {} });
  const got = await readers.since({ earlierHead: EARLIER, headSha: HEAD, targets: [] });
  assert.equal(got.ancestor, true);
  assert.deepEqual(got.commits, [OWN, MERGE], 'the base\'s own commit is not the pull request\'s');
  assert.deepEqual(got.files, ['a.md', 'conflict.txt'], 'a.md by the own commit, conflict.txt by the merge\'s resolution; base-only.txt and pr-only.txt differ from one parent only');
});

test('the read: a section target is compared between the reviewed head and the present one; an earlier head GitHub does not know, or a diverged one, is not an ancestor; a list at the cap throws', async () => {
  const fixture = { compare: { [`${EARLIER}...${HEAD}`]: { status: 'ahead', out: [{ sha: FIX }] }, [`${EARLIER}...${FIX}`]: { out: [{ f: 'jira.md' }] } }, pullCommits: [FIX], parents: { [FIX]: [EARLIER] }, contents: { [`${EARLIER}:jira.md`]: '## Need\na\n## Build\nb\n', [`${HEAD}:jira.md`]: '## Need\nA\n## Build\nb\n' } };
  const readers = (f) => ghReaders({ repo: 'NXD-Solutions/x', number: 5, gh: fakeGh(f), sleep: async () => {} });
  const got = await readers(fixture).since({ earlierHead: EARLIER, headSha: HEAD, targets: [{ path: 'jira.md', headings: ['Build'] }] });
  assert.deepEqual(got.sections['jira.md'], { found: true, sectionChanged: false, outsideChanged: true });
  assert.equal((await readers({ ...fixture, compare: {} }).since({ earlierHead: EARLIER, headSha: HEAD })).ancestor, false, 'unknown commit');
  assert.equal((await readers({ ...fixture, compare: { [`${EARLIER}...${HEAD}`]: { status: 'diverged', out: [] } } }).since({ earlierHead: EARLIER, headSha: HEAD })).ancestor, false);
  const huge = { ...fixture, pullCommits: Array.from({ length: 250 }, (_, i) => String(i).padStart(40, '0')) };
  await assert.rejects(readers(huge).since({ earlierHead: EARLIER, headSha: HEAD }), /cap/);
});

test('a run reads what changed since only for an approval at an earlier head whose note has a **Checked:** line, and a read that throws returns the pull request', async () => {
  const calls = [];
  const posted = [];
  const readersFor = (notes, sinceFn) => ({
    pull: () => ({ headSha: HEAD, baseRef: 'landed/x', headRef: 'f', draft: false, mergeState: 'clean', mergeable: true, body: PR_BODY }),
    testFailure: async () => null, notes: () => notes, comments: () => [], checkRuns: () => [green], statuses: () => [], linked: async () => MEETS.linkedIssues,
    since: async (a) => { calls.push(a); return sinceFn(a); },
  });
  const env = { gh: (args) => { const s = args.find((x) => x.startsWith('state=')); if (s) posted.push(s); return ''; }, repo: 'NXD-Solutions/x', number: 5, requiredChecks: ['pre-push / build+test'] };
  const ok = await run({ ...env, readers: readersFor([note(10, { checked: 'jira.md#Build' })], () => since(['jira.md'], { sections: { 'jira.md': unchangedSections } })) });
  assert.equal(ok.state, 'success');
  assert.deepEqual(calls[0].targets, [{ path: 'jira.md', headings: ['Build'] }]);
  assert.equal(calls[0].earlierHead, EARLIER);
  calls.length = 0;
  await run({ ...env, readers: readersFor([note(10)], () => since([])) });
  await run({ ...env, readers: readersFor([note(10, { head: HEAD, checked: 'src/**' })], () => since([])) });
  assert.equal(calls.length, 0, 'no Checked line, or an approval at the head: nothing is read');
  const failed = await run({ ...env, readers: readersFor([note(10, { checked: 'src/**' })], () => { throw new Error('API down'); }) });
  assert.equal(failed.state, 'failure');
  assert.match(failed.failures[0].detail, /API down/);
  assert.deepEqual(posted, ['state=success', 'state=failure', 'state=success', 'state=failure']);
});

test('standsFailure reads the author\'s session from the pull request, never from the note', () => {
  const notes = [note(10, { checked: 'a.md', findings: finding('F1', 'a.md') }), answer(11, `**Answers:** F1, ${FIX}`, { from: 'someone else' })];
  assert.match(standsFailure({ note: notes[0], notes, session: 'framework', sessionOf, since: since(['a.md']) }), /F1 .* not answered/);
  assert.equal(standsFailure({ note: notes[0], notes: [notes[0], answer(11, `**Answers:** F1, ${FIX}`)], session: 'framework', sessionOf, since: since(['a.md']) }), null);
});

test('the job checks out every script the admission imports: its sparse checkout lists each relative import, so a new module is never missing from a run', () => {
  const workflow = readFileSync(new URL('../.github/workflows/landing-admission-check.yml', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../scripts/landing-admission.mjs', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/from '\.\/([\w-]+\.mjs)'/g)].map((m) => m[1]);
  assert.ok(imports.includes('review-stands.mjs'));
  for (const file of [...imports, 'landing-admission.mjs']) assert.match(workflow, new RegExp(`^\\s+scripts/${file.replace('.', '\\.')}\\s*$`, 'm'), file);
});
