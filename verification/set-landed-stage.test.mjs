import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideStage, qualifiesCandidate, run, stageNote } from '../scripts/set-landed.mjs';
import { REPO, REQUIREMENT, FEATURE, fakeBoard } from './fake-board.mjs';

// The promise (NXD-Solutions/dna#2432, the `.github` part, Task NXD-Solutions/.github#456): a candidate's merge into `main` restores the stage of each Feature above a leaf it closes when an issue beneath it is
// Landed or Done and another is neither, and moves no other card; the move states its cause on the Feature. A fake board and an injected comment; no GitHub call is made.
const DONE_TASK = `${REPO}#101`;
const OPEN_TASK = `${REPO}#102`;
const SUB = `${REPO}#110`;
const SUB_TASK = `${REPO}#111`;
const issues = (feature = {}, extra = {}) => ({
  [REQUIREMENT]: { type: 'Requirement', state: 'OPEN' },
  [FEATURE]: { type: 'Feature', state: 'OPEN', parent: REQUIREMENT, status: 'Landed', ...feature },
  [DONE_TASK]: { type: 'Task', state: 'CLOSED', parent: FEATURE, status: 'Done' },
  [OPEN_TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'Backlog' },
  ...extra,
});
const candidateEnv = (over = {}) => ({ PR_MERGED: 'true', PR_BASE: 'main', PR_HEAD_REF: 'candidate/mvp-1', PR_NUMBER: '77', PR_REPO: REPO, PR_BODY: `Closes #101`, GH_TOKEN: 'project-token', CLOSE_TOKEN: 'own-token', ...over });
const go = (board, env = candidateEnv()) => {
  const out = { lines: [], errs: [], warns: [], notes: [], summary: [] };
  const code = run({ env, gql: board.gql, close: () => { throw new Error('a candidate closes nothing here'); }, comment: (ref, body) => out.notes.push({ ref, body }), log: (l) => out.lines.push(l), err: (l) => out.errs.push(l), warn: (l) => out.warns.push(l), summary: (l) => out.summary.push(l) });
  return { code, ...out };
};

test('guarantee 1, the case: a candidate whose body closes one Task of a Landed Feature merges while another Task of it is open: the Feature reads In progress', () => {
  const f = fakeBoard(issues());
  const r = go(f);
  assert.equal(r.code, 0, r.errs.join('\n'));
  assert.equal(f.state[FEATURE].status, 'In progress');
  assert.deepEqual(f.writes, [{ ref: FEATURE, to: 'In progress' }], 'no other card changes');
  assert.equal(f.state[FEATURE].state, 'OPEN');
});

test('guarantee 1: a Ready Feature with one Landed Task and one open Task reads In progress, and so do Backlog and In review', () => {
  for (const status of ['Ready', 'Backlog', 'In review']) {
    const f = fakeBoard(issues({ status }));
    go(f);
    assert.equal(f.state[FEATURE].status, 'In progress', status);
  }
});

test('guarantee 1: a Sub-Feature between the leaf and the Feature is judged too, each once, and two leaves of one Feature restore it once', () => {
  const nested = issues({ status: 'Landed' }, {
    [SUB]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE, status: 'Ready' },
    [SUB_TASK]: { type: 'Task', state: 'CLOSED', parent: SUB, status: 'Done' },
    [`${REPO}#112`]: { type: 'Task', state: 'OPEN', parent: SUB, status: 'Backlog' },
  });
  const f = fakeBoard(nested);
  const r = go(f, candidateEnv({ PR_BODY: `Closes #111 and Closes #101` }));
  assert.equal(f.state[SUB].status, 'In progress');
  assert.equal(f.state[FEATURE].status, 'In progress');
  assert.equal(r.notes.length, 2, 'one note per Feature moved');
  const twice = fakeBoard(issues());
  const t = go(twice, candidateEnv({ PR_BODY: `Closes #101\nCloses #102` }));
  assert.equal(t.notes.length, 1, 'the Feature is restored once');
});

test('guarantee 1, the same law: a Feature that does not meet the state is left as it is, with no write and no note', () => {
  const cases = [
    ['every issue beneath is Landed or Done', fakeBoard(issues({}, { [OPEN_TASK]: { type: 'Task', state: 'CLOSED', parent: FEATURE, status: 'Done' } }))],
    ['it already reads In progress', fakeBoard(issues({ status: 'In progress' }))],
    ['its own issue is closed', fakeBoard(issues({ state: 'CLOSED' }))],
    ['no issue beneath is Landed or Done', fakeBoard(issues({ status: 'Backlog' }, { [DONE_TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'Backlog' } }))],
  ];
  for (const [why, f] of cases) {
    const r = go(f);
    assert.equal(r.code, 0, why);
    assert.deepEqual(f.writes, [], why);
    assert.deepEqual(r.notes, [], why);
  }
});

test('guarantee 1, the same law: a merge into main from a branch that is no candidate moves no card, and neither does a merge that is not a merge', () => {
  for (const env of [candidateEnv({ PR_HEAD_REF: 'release/platform-44.0.0' }), candidateEnv({ PR_HEAD_REF: 'automated/update-ai-coding-rules' }), candidateEnv({ PR_HEAD_REF: 'feature/x' }), candidateEnv({ PR_MERGED: 'false' }), candidateEnv({ PR_BASE: 'develop' })]) {
    const f = fakeBoard(issues());
    const r = go(f, env);
    assert.equal(r.code, 0);
    assert.deepEqual(f.writes, [], JSON.stringify(env));
    assert.deepEqual(r.notes, []);
  }
  assert.equal(qualifiesCandidate({ merged: 'true', base: 'main', head: 'candidate/mvp-1' }), true);
  assert.equal(qualifiesCandidate({ merged: 'true', base: 'landed/mvp', head: 'candidate/mvp-1' }), false);
});

test('guarantee 1, a candidate\'s body naming no issue of the repository moves nothing', () => {
  const f = fakeBoard(issues());
  const r = go(f, candidateEnv({ PR_BODY: 'Carries nothing' }));
  assert.equal(r.code, 0);
  assert.deepEqual(f.writes, []);
});

test('guarantee 1, the gap: with no project token no card is read or written; the check is owed to the hub and warned, and the run stays green (NXD-Solutions/.github#437)', () => {
  const f = fakeBoard(issues());
  const r = go(f, candidateEnv({ GH_TOKEN: '' }));
  assert.equal(r.code, 0);
  assert.deepEqual(f.writes, []);
  assert.equal(r.warns.length, 1);
  assert.match(r.warns[0], new RegExp(`${FEATURE.replace('#', '#')}.*left to the hub`));
  assert.deepEqual(r.summary, r.warns);
});

test('guarantee 2, the case: the note on the Feature names the candidate\'s pull request, the previous stage and the issues beneath it', () => {
  const f = fakeBoard(issues());
  const r = go(f);
  assert.equal(r.notes.length, 1);
  assert.equal(r.notes[0].ref, FEATURE);
  assert.match(r.notes[0].body, /^## Move: In progress\n/);
  assert.match(r.notes[0].body, new RegExp(`\\*\\*Cause:\\*\\* candidate pull request ${REPO}#77 merged into \`main\`\\. ${OPEN_TASK} beneath it is neither Landed nor Done while ${DONE_TASK} is\\.`));
  assert.match(r.notes[0].body, /\*\*Moved:\*\* Landed → In progress/);
});

test('guarantee 2, mutation: every card moved has its note: the writes and the notes agree', () => {
  const f = fakeBoard(issues());
  const r = go(f);
  assert.equal(f.writes.length, r.notes.length);
});

test('a failed read of the Feature is reported with the issue and fails the run; the others are still tried', () => {
  const f = fakeBoard(issues());
  const gql = (q, v) => { if (v?.n === 101) throw new Error('HTTP 502'); return f.gql(q, v); };
  const out = [];
  const code = run({ env: candidateEnv({ PR_BODY: 'Closes #101' }), gql, comment() {}, log() {}, err: (l) => out.push(l), warn() {}, summary() {} });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /#101: HTTP 502/);
});

test('decideStage reads the same state as the filing script: a Done sibling counts as landed, an issue closed with no card is neither landed nor open', () => {
  const feature = (subs) => ({ issueType: { name: 'Feature' }, state: 'OPEN', projectItems: { nodes: [{ status: { name: 'Landed' } }] }, subIssues: { nodes: subs } });
  const card = (name) => ({ projectItems: { nodes: [{ status: name ? { name } : null }] } });
  const sub = (n, state, name) => ({ number: n, state, repository: { nameWithOwner: 'o/r' }, ...card(name) });
  assert.equal(decideStage(feature([sub(1, 'CLOSED', 'Done'), sub(2, 'OPEN', null)])).move, true);
  assert.equal(decideStage(feature([sub(1, 'CLOSED', 'Done'), sub(2, 'CLOSED', null)])).move, false);
  assert.equal(decideStage(feature([sub(2, 'OPEN', null)])).move, false);
  assert.match(stageNote({ from: ['Landed'], landed: ['o/r#1'], open: ['o/r#2'] }, { pr: 9, repo: 'o/r' }), /o\/r#9 merged into `main`/);
});

// Review F1 on NXD-Solutions/.github#457: no runner starts for a merge into `main` that is no candidate's. The condition is a job-level `if` in the caller and in the workflow it calls; its text is checked here, its
// evaluation by GitHub needs a run on a repository that receives the caller (not run).
test('review F1, the case: the caller and the called workflow carry the candidate condition at job level, so a release or an automated merge into main starts no runner', async () => {
  const { readFileSync } = await import('node:fs');
  const COND = "github.event.pull_request.base.ref != 'main' || startsWith(github.event.pull_request.head.ref, 'candidate/')";
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const caller = read('distributed/set-landed.yml');
  const called = read('.github/workflows/set-landed-check.yml');
  assert.match(caller, /\n {4}if: \$\{\{ github\.event\.pull_request\.base\.ref != 'main' \|\| startsWith\(github\.event\.pull_request\.head\.ref, 'candidate\/'\) \}\}\n/);
  assert.ok(called.includes(COND), 'the called workflow carries it too');
  assert.match(called, /if: \$\{\{ github\.event\.pull_request\.merged == true && \(/);
  assert.match(caller, /- 'landed\/\*\*'\n\s+- 'feature\/\*\*'\n\s+- 'bug\/\*\*'/, 'the other branches are unchanged');
});
