import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { followArgs, realFollow, run } from '../scripts/set-landed.mjs';
import { REPO, REQUIREMENT, FEATURE, TASK, fakeBoard, board } from './fake-board.mjs';

// The promise (NXD-Solutions/.github#517, under NXD-Solutions/dna#2882): a merge handles each project's cards by the one reading of done that project's switch names, the literal `**Done by:** promises` line of its README.
// Each guarantee is a named test with its Case and its Mutation. A fake board; no GitHub call is made. The readiness check's guarantee is in item-hash.test.mjs and ready-check.test.mjs.
const ON = 'What the project is for.\n\n**Done by:** promises\n';
const SECOND = `${REPO}#102`;
const env = (over = {}) => ({ PR_MERGED: 'true', PR_BASE: 'feature/flow', PR_HEAD_REF: 'task/x', PR_NUMBER: '7', PR_REPO: REPO, PR_BODY: 'Closes #101', GH_TOKEN: 'p', CLOSE_TOKEN: 'c', ...over });
const go = (f, over = {}, pulls = () => [], follow = () => true) => {
  const o = { lines: [], errs: [], warns: [], notes: [], sum: [], followed: [] };
  o.code = run({ env: env(over), gql: f.gql, close: f.close, pulls, follow: (ref) => { o.followed.push(ref); return follow(ref); }, comment: (ref, body) => o.notes.push({ ref, body }), log: (l) => o.lines.push(l), err: (l) => o.errs.push(l), warn: (l) => o.warns.push(l), summary: (l) => o.sum.push(l) });
  return o;
};
const openPull = (number, body = 'Closes #101') => ({ number, state: 'open', body });
const keyless = { GH_TOKEN: '' };

test('off: a merge changes cards and closes issues as today, whatever else the README says', () => {
  for (const readme of [null, '', 'The line `**Done by:** promises` turns it on.', '**Done by:** closing\n', '**Done by:** promises, later\n']) {
    const f = fakeBoard(board(), { 12: { readme } });
    const o = go(f, {}, () => [openPull(8)]);
    assert.equal(o.code, 0, o.errs.join('\n'));
    assert.deepEqual(f.writes, [{ ref: TASK, to: 'Done' }, { ref: FEATURE, to: 'Landed' }], String(readme));
    assert.deepEqual(f.closed, [TASK], 'a second open pull request does not hold it back today');
    assert.deepEqual(o.followed, [], 'and no project script is asked');
  }
});

test('off: a closed project\'s line decides nothing', () => {
  const f = fakeBoard(board({ [TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review', on: [12, 9] } }), { 9: { closed: true, readme: ON } });
  assert.equal(go(f).code, 0);
  assert.equal(f.state[FEATURE].status, 'Landed');
});

test('on: the last issue beneath a Feature closes, the Feature\'s Status is read by the project scripts, and it is neither set here nor closed', () => {
  const f = fakeBoard(board(), { 12: { readme: ON.replace(/\n/g, '\r\n') } });
  const o = go(f);
  assert.equal(o.code, 0, o.errs.join('\n'));
  assert.deepEqual(f.closed, [TASK]);
  assert.deepEqual(f.writes, [{ ref: TASK, to: 'Done' }]);
  assert.deepEqual(o.followed, [TASK]);
  assert.equal(f.state[FEATURE].state, 'OPEN');
});

test('on: a pull request naming the Feature itself has it read from its issues, and so does a candidate\'s merge into main', () => {
  const named = fakeBoard(board(), { 12: { readme: ON } });
  assert.deepEqual(go(named, { PR_BODY: 'Closes #100' }).followed, [FEATURE]);
  assert.deepEqual(named.writes, []);
  const mixed = fakeBoard(board({ [FEATURE]: { type: 'Feature', state: 'OPEN', parent: REQUIREMENT, status: 'Landed' }, [TASK]: { type: 'Task', state: 'CLOSED', parent: FEATURE, status: 'Done' }, [SECOND]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'Backlog' } }), { 12: { readme: ON } });
  const o = go(mixed, { PR_BASE: 'main', PR_HEAD_REF: 'candidate/x' });
  assert.equal(o.code, 0, o.errs.join('\n'));
  assert.deepEqual(mixed.writes, []);
  assert.deepEqual(o.followed, [FEATURE]);
  assert.deepEqual(o.notes, []);
});

test('on: a Feature with only a Spike, a gap or a rejected Task beneath it follows its own merge, as today', () => {
  for (const child of [{ type: 'Spike', state: 'CLOSED', parent: FEATURE, status: 'Done' }, { type: 'Task', state: 'OPEN', parent: FEATURE, labels: ['gap'] }, { type: 'Task', state: 'CLOSED', stateReason: 'NOT_PLANNED', parent: FEATURE }]) {
    const f = fakeBoard({ ...board(), [TASK]: child }, { 12: { readme: ON } });
    assert.equal(go(f, { PR_BODY: 'Closes #100' }).code, 0);
    assert.deepEqual(f.writes, [{ ref: FEATURE, to: 'Landed' }], child.type);
  }
});

test('on: an open sub-issue does not stop a Task\'s own merge from closing it, and a Sub-Feature with work beneath it is never closed by a merge', () => {
  const task = fakeBoard(board({ [SECOND]: { type: 'Task', state: 'OPEN', parent: TASK, status: 'Backlog' } }), { 12: { readme: ON } });
  go(task);
  assert.deepEqual(task.closed, [TASK]);
  const sub = fakeBoard(board({ [TASK]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE, status: 'In review' }, [SECOND]: { type: 'Task', state: 'CLOSED', parent: TASK, status: 'Done' } }), { 12: { readme: ON } });
  const o = go(sub);
  assert.deepEqual(sub.closed, []);
  assert.deepEqual(sub.writes, []);
  assert.match(o.lines.join('\n'), /#101: closes on a review confirming its Guarantees/);
});

test('on: a Task with two pull requests stays open at the first merge and closes at the second', () => {
  const f = fakeBoard(board(), { 12: { readme: ON } });
  const first = go(f, {}, () => [openPull(8), { number: 7, state: 'closed', body: 'Closes #101' }]);
  assert.equal(first.code, 0);
  assert.deepEqual(f.closed, []);
  assert.deepEqual(f.writes, []);
  assert.match(first.lines.join('\n'), /#101: #8 still open/);
  go(f, {}, () => [{ number: 8, state: 'closed', body: 'Closes #101' }]);
  assert.deepEqual(f.closed, [TASK]);
});

test('on: an open pull request that only mentions the Task, closes its Feature too, or delivers an increment does not hold it open', () => {
  for (const body of ['See #101', 'Closes #100\nCloses #101', '**Increment:** the first half\nCloses #101', 'Closes NXD-Solutions/Other#101', null]) {
    const f = fakeBoard(board(), { 12: { readme: ON } });
    go(f, {}, () => [openPull(8, body)]);
    assert.deepEqual(f.closed, [TASK], String(body));
  }
});

test('unreadable: the item whose switch cannot be read is left alone, the other is handled, and the run fails naming the first', () => {
  for (const broken of [{ readme: undefined }, { closed: undefined }]) {
    const f = fakeBoard(board({ [TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review', on: [13] }, [SECOND]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review' } }), { 13: broken });
    const o = go(f, { PR_BODY: 'Closes #101\nCloses #102' });
    assert.equal(o.code, 1);
    assert.deepEqual(f.closed, [SECOND]);
    assert.equal(f.state[TASK].status, 'In review');
    assert.match(o.errs.join('\n'), /#101: the switch of project 13 could not be read/);
  }
});

test('no key: an issue both readings close is closed, one with an open sub-issue stays open, and the run passes', () => {
  const f = fakeBoard(board({ [SECOND]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review' }, [`${REPO}#103`]: { type: 'Task', state: 'OPEN', parent: SECOND } }), { 12: { readme: undefined } });
  const o = go(f, { ...keyless, PR_BODY: 'Closes #101\nCloses #102' });
  assert.equal(o.code, 0, 'a missing key is no unreadable switch');
  assert.deepEqual(f.closed, [TASK]);
  assert.deepEqual(f.writes, []);
});

test('no key: a Task with another pull request open, and a Sub-Feature with issues beneath it, stay open and are named for the hub', () => {
  const two = fakeBoard(board());
  const o = go(two, keyless, () => [openPull(8)]);
  assert.equal(o.code, 0);
  assert.deepEqual(two.closed, []);
  assert.match(o.sum.join('\n'), /#101: #8 still open.*for the hub/);
  const sub = fakeBoard(board({ [TASK]: { type: 'Sub-Feature', state: 'OPEN', parent: FEATURE }, [SECOND]: { type: 'Task', state: 'CLOSED', parent: TASK } }));
  const s = go(sub, keyless);
  assert.equal(s.code, 0);
  assert.deepEqual(sub.closed, []);
  assert.match(s.sum.join('\n'), /#101: closes on a review.*for the hub/);
});

test('no key: pull requests that cannot be read are no "none is open": the issue stays open and the run fails', () => {
  const f = fakeBoard(board());
  const o = go(f, keyless, () => { throw new Error('the timeline did not answer'); });
  assert.equal(o.code, 1);
  assert.deepEqual(f.closed, []);
});

test('differ: an item on two open projects whose switches differ keeps its cards and stays open, and a comment on it names both', () => {
  const f = fakeBoard(board({ [TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review', on: [12, 17] } }), { 17: { readme: ON } });
  const o = go(f);
  assert.equal(o.code, 0);
  assert.deepEqual(f.closed, []);
  assert.deepEqual(f.writes, []);
  assert.equal(o.notes.length, 1);
  assert.equal(o.notes[0].ref, TASK);
  assert.match(o.notes[0].body, /#17 by promises, #12 by today's rules/);
});

test('differ: the Feature above keeps its card where its own projects differ, at the last merge beneath it and at a candidate\'s merge', () => {
  const both = { type: 'Feature', state: 'OPEN', parent: REQUIREMENT, status: 'Landed', on: [12, 17] };
  const f = fakeBoard(board({ [FEATURE]: { ...both, status: 'In progress' } }), { 17: { readme: ON } });
  const o = go(f);
  assert.deepEqual(f.writes, [{ ref: TASK, to: 'Done' }]);
  assert.equal(o.notes[0].ref, FEATURE);
  const c = fakeBoard(board({ [FEATURE]: both, [TASK]: { type: 'Task', state: 'CLOSED', parent: FEATURE, status: 'Done' }, [SECOND]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'Backlog' } }), { 17: { readme: ON } });
  const m = go(c, { PR_BASE: 'main', PR_HEAD_REF: 'candidate/x' });
  assert.deepEqual(c.writes, []);
  assert.equal(m.notes[0].ref, FEATURE);
});

test('no project: a merged issue on no project closes as today', () => {
  const f = fakeBoard(board({ [TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, on: [] } }));
  const o = go(f);
  assert.equal(o.code, 0);
  assert.deepEqual(f.closed, [TASK]);
});

test('the reads ask GitHub for what the switch and the issues beneath need', () => {
  const src = readFileSync(new URL('../scripts/set-landed.mjs', import.meta.url), 'utf8');
  assert.match(src, /project\{ id number closed readme \}/);
  assert.equal(src.match(/subIssues\(first:100\)\{ nodes\{ number state stateReason issueType\{ name \} labels\(first:30\)/g).length, 2);
});

test('on: an item with no Feature above it stays open at a merge that is not into main, its card set to Landed, and one beneath a Bug of a Feature closes', () => {
  const bug = { type: 'Bug', state: 'OPEN', parent: REQUIREMENT, status: 'In review' };
  const under = fakeBoard(board({ [TASK]: bug }), { 12: { readme: ON } });
  const o = go(under, { PR_BASE: 'landed/alpha' });
  assert.equal(o.code, 0, o.errs.join('\n'));
  assert.deepEqual([under.closed, under.writes], [[], [{ ref: TASK, to: 'Landed' }]]);
  assert.equal(under.state[TASK].state, 'OPEN');
  assert.match(o.lines.join('\n'), /#101: no Feature is above it.*until its work is on main/);
  const off = fakeBoard(board({ [TASK]: bug }));
  assert.equal(go(off, { PR_BASE: 'landed/alpha' }).code, 0);
  assert.deepEqual(off.closed, [TASK], 'today it closes at that merge');
  const deep = fakeBoard(board({ [SECOND]: { type: 'Bug', state: 'OPEN', parent: FEATURE, status: 'In progress' }, [TASK]: { type: 'Task', state: 'OPEN', parent: SECOND, status: 'In review' } }), { 12: { readme: ON } });
  assert.equal(go(deep).code, 0);
  assert.deepEqual(deep.closed, [TASK]);
});

test('on: the card of an item with no Feature above it is left as it is when Landed or Done already, and while another pull request of its own is open', () => {
  const bug = (status) => fakeBoard(board({ [TASK]: { type: 'Bug', state: 'OPEN', parent: REQUIREMENT, status } }), { 12: { readme: ON } });
  for (const status of ['Landed', 'Done']) {
    const f = bug(status);
    assert.equal(go(f, { PR_BASE: 'landed/alpha' }).code, 0);
    assert.deepEqual([f.closed, f.writes], [[], []], status);
  }
  const f = bug('In review');
  const first = go(f, { PR_BASE: 'landed/alpha' }, () => [openPull(8)]);
  assert.deepEqual([f.closed, f.writes], [[], []]);
  assert.match(first.lines.join('\n'), /#101: #8 still open.*its card is left as it is/);
  go(f, { PR_BASE: 'landed/alpha' }, () => [{ number: 8, state: 'closed', body: 'Closes #101' }]);
  assert.deepEqual([f.closed, f.writes], [[], [{ ref: TASK, to: 'Landed' }]]);
});

test('on: a Sub-Feature with no Feature above it and work beneath it has its Status read from that work, never set by its own merge', () => {
  const f = fakeBoard(board({ [TASK]: { type: 'Sub-Feature', state: 'OPEN', parent: REQUIREMENT, status: 'In progress' }, [SECOND]: { type: 'Task', state: 'OPEN', parent: TASK, status: 'Backlog' } }), { 12: { readme: ON } });
  const o = go(f, { PR_BASE: 'landed/alpha' });
  assert.deepEqual([f.closed, f.writes, o.followed], [[], [], [TASK]]);
});

test('no key: an item with no Feature above it stays open and is named for the hub, in the warning and the summary', () => {
  const f = fakeBoard(board({ [TASK]: { type: 'Bug', state: 'OPEN', parent: REQUIREMENT, status: 'In review' } }));
  const o = go(f, keyless);
  assert.equal(o.code, 0, o.errs.join('\n'));
  assert.deepEqual(f.closed, []);
  assert.match(o.warns.join('\n'), /#101: no Feature is above it.*its card to be set Landed.*for the hub/);
  assert.match(o.sum.join('\n'), /#101/);
});

test('on: several issues of one merge are settled first, and then each has the Features above it read; one that stays open changes nothing', () => {
  const f = fakeBoard(board({ [SECOND]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review' } }), { 12: { readme: ON } });
  const open = [];
  const o = go(f, { PR_BODY: 'Closes #101\nCloses #102' }, () => [], () => { open.push(f.state[SECOND].state); return true; });
  assert.deepEqual([o.followed, open], [[TASK, SECOND], ['CLOSED', 'CLOSED']]);
  const waits = fakeBoard(board(), { 12: { readme: ON } });
  assert.deepEqual(go(waits, {}, () => [openPull(8)]).followed, []);
});

test('on: with no project script that knows the reading the Feature is left to the hub\'s sweep and named; one that fails fails the run, the issues settled', () => {
  const none = fakeBoard(board(), { 12: { readme: ON } });
  const o = go(none, {}, () => [], () => false);
  assert.equal(o.code, 0);
  assert.match(o.sum.join('\n'), /#101: the Status of the Features above it is left to the hub's sweep/);
  const broken = fakeBoard(board(), { 12: { readme: ON } });
  const b = go(broken, {}, () => [], () => { throw new Error('HTTP 502'); });
  assert.equal(b.code, 1);
  assert.deepEqual(broken.closed, [TASK]);
  assert.match(b.errs.join('\n'), /#101: the Status of the Features above it was not set: HTTP 502/);
  assert.deepEqual(go(fakeBoard(board()), keyless).followed, [], 'without a key nothing is asked');
});

test('the project script is run from the checkout with the key, asked for the promises reading alone, and a copy from before it is no failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'follow-'));
  const at = { PROJECT_SCRIPTS_ROOT: root, PR_REPO: REPO, PR_NUMBER: '7', GH_TOKEN: 'p' };
  try {
    assert.equal(realFollow(TASK, at), false, 'no copy');
    assert.equal(realFollow(TASK, { ...at, PROJECT_SCRIPTS_ROOT: undefined }), false);
    const script = followArgs(TASK, at)[0];
    mkdirSync(dirname(script), { recursive: true });
    const holding = (body) => { writeFileSync(script, body); return realFollow(TASK, at); };
    assert.equal(holding(`const a = process.argv.slice(2); process.exit(a[0] === 'NXD-Solutions' && a.includes('--only-promises') && a.at(-1) === '${TASK}' && process.env.GH_TOKEN === 'p' ? 0 : 1);`), true);
    assert.equal(holding('process.exit(2);'), false, 'an older copy refuses the flag');
    assert.throws(() => holding("console.error('no answer'); process.exit(1);"), /no answer/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the workflow gives the script the project scripts of the default branch, and only where there is a key', () => {
  const yml = readFileSync(new URL('../.github/workflows/set-landed-check.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(yml, /if: \$\{\{ env\.HAS_PROJECT_KEY == 'true' \}\}\n\s+uses: actions\/checkout@v5\n\s+with:\n\s+ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n\s+path: project-scripts\n/);
  assert.match(yml, /PROJECT_SCRIPTS_ROOT: project-scripts\n/);
});
