import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, closingQuery, container, decide, EXEMPT_HEAD_PREFIXES, failureAnnotation, MAX_PAGES, MAX_REFS, namedElsewhere, readClosing } from '../scripts/closes-no-feature.mjs';
import { decide as deliveredDecide, check as deliveredCheck, readHeld } from '../scripts/feature-closes-delivered.mjs';
import { callersFor } from '../scripts/caller-workflows.mjs';
import { REPO, OTHER, FEATURE, TASK, REQUIREMENT, fakeBoard, board } from './fake-board.mjs';
import { run } from '../scripts/set-landed.mjs';

// The promise (NXD-Solutions/.github#521, under NXD-Solutions/dna#2882): no merge closes a Feature or Sub-Feature with an issue beneath it on a project done by promises; `moveto: done` closes it.
// Each Guarantee is a named test with its Case and its Mutation. No GitHub call is made.
const ON = 'What the project is for.\n\n**Done by:** promises\n';
const project = (number, readme = null, closed = false) => ({ project: { number, closed, readme } });
const issue = (number, type, total, projects = [project(12, ON)], repo = REPO) => ({ number, repository: { nameWithOwner: repo }, issueType: { name: type }, subIssuesSummary: { total }, projectItems: { nodes: projects } });
const PR = { headRef: 'feature/flow', baseRef: 'main', defaultBranch: 'main', repo: REPO };

test('Guarantee 1: with the switch on, a pull request into main whose closing references hold a Feature or Sub-Feature with an issue beneath it fails, naming each one', () => {
  const r = decide({ ...PR, issues: [issue(100, 'Feature', 2), issue(110, 'Sub-Feature', 1), issue(101, 'Task', 0)] });
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.refused, [`${REPO}#100`, `${REPO}#110`]);
  assert.match(r.message, new RegExp(`${REPO}#100 \\(a Feature`));
  assert.match(r.message, new RegExp(`${REPO}#110 \\(a Sub-Feature`));
  assert.match(r.message, /moveto: done/);
  assert.match(r.message, /Development field, remove that link/, 'the way out of a linked branch is named');
  const closedBeneath = decide({ ...PR, issues: [issue(100, 'Feature', 1)] });
  assert.equal(closedBeneath.status, 'fail', 'an issue beneath counts whether it is open or closed: the total, never the open count');
});

test('Mutation 1: the check passes such a Feature, or reads only the body: it is refused, and what counts is the list GitHub gives, a linked branch included', () => {
  assert.match(closingQuery(true), /closingIssuesReferences/);
  assert.doesNotMatch(closingQuery(true), /body/);
  const r = check({ ...PR, read: () => ({ issues: [issue(100, 'Feature', 3)], truncated: false }) });
  assert.equal(r.status, 'fail');
});

test('Guarantee 1, off: with the switch off on every open project the item is on, the same pull request passes, as today', () => {
  for (const projects of [[project(12, null)], [project(12, '**Done by:** closing\n')], [project(12, ON, true)], []]) {
    assert.equal(decide({ ...PR, issues: [issue(100, 'Feature', 2, projects)] }).status, 'pass', JSON.stringify(projects));
  }
  assert.equal(decide({ ...PR, issues: [issue(100, 'Feature', 2, [project(12, null), project(7, ON)])] }).status, 'fail', 'one open project done by promises is enough to refuse it');
});

test('Guarantee 1, no token: with no project token the switch cannot be read, and such a Feature fails the check, saying why and how to fix it', () => {
  const r = decide({ ...PR, cards: false, issues: [issue(100, 'Feature', 2, undefined)] });
  assert.equal(r.status, 'fail');
  assert.match(r.message, /no project token/);
  assert.match(r.message, /PROJECTS_PAT/);
  assert.equal(decide({ ...PR, cards: false, issues: [issue(101, 'Task', 0, undefined)] }).status, 'pass', 'a Task needs no switch');
  assert.doesNotMatch(closingQuery(false), /projectItems/, 'the workflow token is never asked for a project');
});

test('Guarantee 2: a candidate into main is checked like any other: a Feature with issues beneath it in its closing lines fails, and one without passes', () => {
  const cand = { ...PR, headRef: 'candidate/mvp-2026-12-29' };
  assert.equal(decide({ ...cand, issues: [issue(100, 'Feature', 2)] }).status, 'fail');
  assert.equal(decide({ ...cand, issues: [issue(101, 'Task', 0), issue(102, 'Bug', 0)] }).status, 'pass');
  assert.ok(!EXEMPT_HEAD_PREFIXES.includes('candidate/'), 'a candidate is not skipped');
});

test('Guarantee 2, the candidate\'s lines: the closing lines a candidate is cut with name no such Feature, so a Feature that is not done never refuses the candidate', () => {
  // A candidate's lines are copied from the pull requests merged into its landing branch, where this check does not run, so a Feature with issues beneath it can be among them;
  // the candidate is then refused like any other pull request (Guarantee 1), and the rule for cutting a candidate leaves such a Feature out (NXD-Solutions/dna#2892). Here, lines without one pass.
  const lines = [issue(101, 'Task', 0), issue(102, 'Bug', 0), issue(120, 'Feature', 0)];
  assert.equal(decide({ ...PR, headRef: 'candidate/x', issues: lines }).status, 'pass');
});

test('Guarantee 4: a Feature or Sub-Feature with no issue beneath it is still closed by its own pull request', () => {
  assert.equal(container(issue(100, 'Feature', 0)), false);
  assert.equal(container(issue(110, 'Sub-Feature', 0)), false);
  assert.equal(decide({ ...PR, issues: [issue(100, 'Feature', 0), issue(110, 'Sub-Feature', 0)] }).status, 'pass');
  assert.equal(decide({ ...PR, cards: false, issues: [issue(100, 'Feature', 0, undefined)] }).status, 'pass', 'no switch is needed for it');
});

test('Mutation 4: the check refuses every Feature: one with nothing beneath it passes', () => {
  assert.equal(container({ issueType: { name: 'Feature' }, subIssuesSummary: { total: 0 } }), false);
  assert.equal(container({ issueType: { name: 'Feature' }, subIssuesSummary: { total: 1 } }), true);
  assert.equal(container({ issueType: { name: 'Requirement' }, subIssuesSummary: { total: 4 } }), false);
});

test('another repository: GitHub closes an issue of another repository too, so it is checked like any other', () => {
  const r = decide({ ...PR, issues: [issue(5, 'Feature', 2, [project(12, ON)], OTHER)] });
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.refused, [`${OTHER}#5`]);
  assert.equal(decide({ ...PR, issues: [issue(5, 'Feature', 2, [project(12, null)], OTHER)] }).status, 'pass', 'off there too, it passes');
});

test('an issue the token cannot see is never a pass: a null node, or one GitHub counts and leaves out, fails the check and says why', () => {
  const page = (nodes, totalCount) => () => JSON.stringify({ data: { repository: { pullRequest: { closingIssuesReferences: { totalCount, nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } } });
  const nulled = readClosing({ repo: REPO, number: 7, cards: true }, page([issue(101, 'Task', 0), null], 2));
  assert.deepEqual([nulled.issues.length, nulled.unreadable, nulled.truncated], [1, 1, false]);
  const omitted = readClosing({ repo: REPO, number: 7, cards: true }, page([issue(101, 'Task', 0)], 2));
  assert.deepEqual([omitted.issues.length, omitted.unreadable], [1, 1]);
  const r = check({ ...PR, read: () => omitted });
  assert.equal(r.status, 'fail');
  assert.match(r.message, /token can read/);
  assert.match(r.message, /PROJECTS_PAT/);
});

test('an issue the text names and GitHub does not list fails the check, so one left out of both list and count is never a silent pass', () => {
  const r = check({ ...PR, body: 'Closes NXD-Solutions/dna#2915\nCloses #101', read: () => ({ issues: [issue(101, 'Task', 0)], truncated: false, unreadable: 0 }) });
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.refused, ['NXD-Solutions/dna#2915']);
  assert.match(r.message, /does not list it/);
  const listed = check({ ...PR, body: 'Closes #101\n```\nCloses NXD-Solutions/dna#2915\n```', read: () => ({ issues: [issue(101, 'Task', 0)], truncated: false }) });
  assert.equal(listed.status, 'pass', 'an example in a code fence names nothing');
});

test('only other repositories\' names are compared, and inline code names nothing (F5)', () => {
  assert.deepEqual(namedElsewhere('Closes #2859 and Closes NXD-Solutions/dna#1', REPO), ['NXD-Solutions/dna#1']);
  assert.deepEqual(namedElsewhere(`See \`Closes ${REPO}#2859\` and \`Closes NXD-Solutions/dna#1\``, REPO), []);
  const own = check({ ...PR, body: `mentions \`Closes #2859\`; Closes ${REPO}#2860`, read: () => ({ issues: [], truncated: false }) });
  assert.equal(own.status, 'pass', 'this repository\'s own list is complete: an own-repository name GitHub does not list is not refused');
});

test('scope: a release or the distribution\'s own pull request, and a pull request into another branch, are not checked', () => {
  const boom = () => assert.fail('nothing is read for a pull request that is not checked');
  for (const pr of [{ headRef: 'release/platform-56.0.0' }, { headRef: 'automated/update-ai-coding-rules' }, { baseRef: 'landed/mvp' }, { baseRef: 'feature/flow' }]) {
    assert.equal(check({ ...PR, ...pr, read: boom }).status, 'skip', JSON.stringify(pr));
  }
});

test('a read that fails or stops short is never a pass', () => {
  assert.equal(decide({ ...PR, truncated: true, issues: [] }).status, 'fail');
  assert.throws(() => readClosing({ repo: REPO, number: 7, cards: true }, () => JSON.stringify({ data: { repository: { pullRequest: null } } })), /could not be read/);
  const pages = (n, more, total) => JSON.stringify({ data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: total, pageInfo: { hasNextPage: more, endCursor: `c${n}` }, nodes: Array.from({ length: 100 }, (_, i) => issue(n * 100 + i, 'Task', 0)) } } } } });
  let calls = 0;
  const two = readClosing({ repo: REPO, number: 7, cards: true }, () => { calls += 1; return pages(calls, calls < 2, 200); });
  assert.deepEqual([two.issues.length, two.truncated, two.unreadable, calls], [200, false, 0, 2], 'a candidate closing more than a hundred is read to the end (F4: 111 and 128 observed)');
  const endless = readClosing({ repo: REPO, number: 7, cards: true }, () => pages(1, true, 5000));
  assert.deepEqual([endless.truncated, endless.issues.length], [true, MAX_REFS]);
  assert.equal(MAX_REFS, 100 * MAX_PAGES);
  assert.throws(() => decide({ ...PR, issues: [issue(100, 'Feature', 2, [{ project: { number: 12, closed: false } }])] }), /could not be read/, 'a README that did not come back is a failed read');
  assert.match(failureAnnotation(new Error('gh api failed: HTTP 502\nmore')), /^::error title=Could not read what this pull request closes::gh api failed: HTTP 502\. /);
});

test('Guarantee 3: with the switch on, a merge into a landing or feature branch never closes a Sub-Feature with any issue beneath it, open or closed', () => {
  const SUB = `${REPO}#110`;
  const T = `${REPO}#111`;
  const f = fakeBoard(board({ [SUB]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE, status: 'In review' }, [T]: { type: 'Spike', state: 'CLOSED', parent: SUB, status: 'Done' } }), { 12: { readme: ON } });
  const env = { PR_MERGED: 'true', PR_BASE: 'landed/mvp', PR_HEAD_REF: 'task/x', PR_NUMBER: '7', PR_REPO: REPO, PR_BODY: 'Closes #110', GH_TOKEN: 'p', CLOSE_TOKEN: 'c' };
  const code = run({ env, gql: f.gql, close: f.close, pulls: () => [], follow: () => true, comment: () => {}, log: () => {}, err: () => {}, warn: () => {}, summary: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(f.closed, [], 'its only issue beneath is a closed Spike, no worked type, and still the merge leaves it open');
  assert.equal(f.state[SUB].state, 'OPEN');
});

test('Mutation 3: the merge closes a Sub-Feature whose issues beneath are all closed: it stays open; one with nothing beneath it still closes', () => {
  const SUB = `${REPO}#110`;
  const f = fakeBoard(board({ [SUB]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE, status: 'In review' } }), { 12: { readme: ON } });
  const env = { PR_MERGED: 'true', PR_BASE: 'landed/mvp', PR_HEAD_REF: 'task/x', PR_NUMBER: '7', PR_REPO: REPO, PR_BODY: 'Closes #110', GH_TOKEN: 'p', CLOSE_TOKEN: 'c' };
  run({ env, gql: f.gql, close: f.close, pulls: () => [], follow: () => true, comment: () => {}, log: () => {}, err: () => {}, warn: () => {}, summary: () => {} });
  assert.deepEqual(f.closed, [SUB], 'Guarantee 4 on the merge: nothing beneath, so its own pull request closes it');
});

test('the pair agrees: the closing-lines check never asks a Feature PR to close what this check refuses', async () => {
  const delivered = new Map([[`${REPO}#110`, { repo: REPO, number: 110, prs: [11] }]]);
  const states = new Map([[`${REPO}#110`, 'OPEN']]);
  const asked = deliveredDecide({ ...PR, body: '', delivered, states, held: new Set([`${REPO}#110`]) });
  assert.equal(asked.status, 'pass', 'a held Feature is not asked for');
  assert.equal(deliveredDecide({ ...PR, body: '', delivered, states }).status, 'fail', 'off, it is asked for as today');
  const read = (body) => () => JSON.stringify({ data: { repository: { issue: body } } });
  assert.deepEqual([...readHeld([`${REPO}#110`], { repo: REPO, cards: true }, read({ issueType: { name: 'Sub-Feature' }, subIssuesSummary: { total: 1 }, projectItems: { nodes: [project(12, ON)] } }))], [`${REPO}#110`]);
  assert.deepEqual([...readHeld([`${REPO}#110`], { repo: REPO, cards: true }, read({ issueType: { name: 'Sub-Feature' }, subIssuesSummary: { total: 1 }, projectItems: { nodes: [project(12, null)] } }))], [], 'off: not held');
  assert.deepEqual([...readHeld([`${REPO}#110`], { repo: REPO, cards: false }, read({ issueType: { name: 'Sub-Feature' }, subIssuesSummary: { total: 1 } }))], [`${REPO}#110`], 'no token: held, as this check refuses it');
  assert.deepEqual([...readHeld([`${OTHER}#5`], { repo: REPO, cards: true }, read({ issueType: { name: 'Feature' }, subIssuesSummary: { total: 2 }, projectItems: { nodes: [project(12, ON)] } }))], [`${OTHER}#5`], 'another repository is read and held too');
  assert.throws(() => readHeld([`${OTHER}#5`], { repo: REPO, cards: true }, () => { throw new Error('gh api failed: Could not resolve to a Repository'); }), /Could not resolve/, 'one the token cannot see is a failed read, never a pass');
  const r = await deliveredCheck({ ...PR, body: '', readMerged: async () => ({ prs: [{ number: 11, body: 'Closes #110', linked: [] }], truncated: false }), readStates: async () => states, readHeld: async () => new Set([`${REPO}#110`]) });
  assert.equal(r.status, 'pass');
});

test('every subscriber receives the caller, which runs on pull requests into main, passes the project token and grants only reads', () => {
  const callers = callersFor({ registry: { 'distribute-caller-workflows': true }, repo: 'NXD-Solutions/x', workflowScope: 'present' });
  assert.ok(callers.includes('closes-no-feature.yml'));
  const caller = readFileSync(new URL('../distributed/closes-no-feature.yml', import.meta.url), 'utf8');
  assert.match(caller, /branches:\n\s+- main/);
  assert.match(caller, /secrets: inherit/);
  assert.match(caller, /closes-no-feature-check\.yml@main/);
  assert.doesNotMatch(caller, /: write/);
  const check = readFileSync(new URL('../.github/workflows/closes-no-feature-check.yml', import.meta.url), 'utf8');
  assert.match(check, /PROJECT_TOKEN: \$\{\{ secrets\.PROJECTS_PAT \|\| secrets\.ADD_TO_PROJECT_PAT \}\}/);
  assert.match(check, /scripts\/set-landed\.mjs/, 'the sparse checkout holds the modules it imports');
  for (const m of ['feature-closes-delivered', 'pr-names-issue']) assert.match(check, new RegExp(`scripts/${m}\\.mjs`));
  assert.match(check, /PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/);
});
