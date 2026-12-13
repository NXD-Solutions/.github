import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { ghReaders, waivedClusters } from '../scripts/landing-admission.mjs';
import { clusterGraph } from '../scripts/clusters.mjs';
import { tokensOf, isDirective, differing } from '../scripts/code-unchanged.mjs';

// The promise (NXD-Solutions/.github#494): a pull request into a landing branch is admitted without a landing-test pass for each affected cluster whose code it leaves unchanged; every other
// admission condition still holds. Fixture reads only: a fake `gh` answers the API's shapes for trees with modes, blobs, compares and statuses.

const pkg = (name) => JSON.stringify({ name, scripts: { test: 'node --test' } });
const blobId = (text) => `blob-${Buffer.from(String(text)).toString('hex')}`;
const TREES = {};
// A state: path → text, or path → { text, mode }.
const state = (ref, files) => { TREES[ref] = files; };
const entryOf = ([path, v]) => ({ path, type: 'blob', sha: blobId(typeof v === 'string' ? v : v.text), mode: typeof v === 'string' ? '100644' : v.mode });
const gh = (args) => {
  const url = args.find((a) => a.startsWith('repos/')) ?? '';
  const tree = /git\/trees\/([^?]+)\?recursive=1/.exec(url);
  if (tree) return JSON.stringify({ truncated: false, tree: Object.entries(TREES[decodeURIComponent(tree[1])]).map(entryOf) });
  const blob = /git\/blobs\/(.+)$/.exec(url);
  if (blob) for (const files of Object.values(TREES)) for (const v of Object.values(files)) { const text = typeof v === 'string' ? v : v.text; if (blobId(text) === blob[1]) return text; }
  if (/compare\//.test(url)) return JSON.stringify({ sha: 'head1' });
  if (/\/statuses/.test(url)) return '';
  throw new Error(`unexpected gh ${args.join(' ')}`);
};

const SCREEN = 'export function Team() {\n  // the list of people\n  const url = "https://a";\n  return <ul title={url}>{/* rows */}</ul>;\n}\n';
const BASE = {
  'package.json': JSON.stringify({ name: 'root', private: true }),
  'apps/web/package.json': pkg('@x/web'), 'apps/web/Team.tsx': SCREEN, 'apps/web/style.css': '/* a */ .a { color: red; }',
  'apps/web/run.sh': { text: 'echo hi\n', mode: '100644' },
  'apps/web/promises/team.md': 'Invariant', 'apps/web/promises/team.test.ts': '// a\nexport const x = 1;\n',
  'services/tasks/package.json': pkg('@x/tasks'), 'services/tasks/t.ts': '// tasks\nexport const t = 1;\n',
};
state('landed/x', BASE);
const failureOf = (mergeSha, kind = 'landing') => ghReaders({ repo: 'o/r', number: 1, gh }).testFailure({ kind, baseRef: kind === 'landing' ? 'landed/x' : 'main', headSha: kind === 'landing' ? 'head1' : mergeSha, mergeSha });
const edit = (name, files) => { state(name, { ...BASE, ...files }); return name; };

test('NXD-Solutions/.github#494 Guarantee 1: a cluster\'s code is unchanged only when its changed files have the same tokens, comments and whitespace aside; such a cluster needs no pass', async () => {
  const comments = edit('comments', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// everyone on the manager\'s team,\n  // in order').replace('{/* rows */}', '{/* one row each */}').replace('  return', '\n\n  return') });
  assert.equal(await failureOf(comments), null, 'the Case: comments only, no pass, admitted on the approval');
  const url = edit('url', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// people').replace('https://a', 'https://b') });
  assert.equal(await failureOf(url), 'no pass at its key for apps/web: run `node .claude/scripts/landing-test/landing-test-local.mjs o/r 1` on this pull request, which records each on its commits', 'the Mutation: a changed string beside a comment edit');
  const both = edit('both', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// people'), 'services/tasks/t.ts': '// tasks\nexport const t = 2;\n' });
  assert.match(await failureOf(both), /no pass at its key for services\/tasks:/, 'many clusters: the one with a code change needs its pass, the comments-only one does not');
  assert.deepEqual(tokensOf(ts, 'a.ts', 'const s = "x // y"; // z'), tokensOf(ts, 'a.ts', 'const s = "x // y";'), 'a `//` inside a string is the string\'s, not a comment');
  assert.notDeepEqual(tokensOf(ts, 'a.ts', 'const s = "x // y";'), tokensOf(ts, 'a.ts', 'const s = "x";'));
});

test('NXD-Solutions/.github#494 Guarantee 2: a comment a tool reads counts as code', async () => {
  const directive = edit('directive', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// @ts-expect-error') });
  assert.match(await failureOf(directive), /no pass at its key for apps\/web:/, 'the Case: adding `// @ts-expect-error` needs the pass');
  assert.match(await failureOf(edit('lint', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// eslint-disable-next-line') })), /apps\/web/, 'a linter directive');
  // The Mutation: read as plain comments, these would compare equal.
  for (const c of ['// @ts-expect-error', '// eslint-disable-next-line', '/// <reference types="vite/client" />', '/* @vite-ignore */', '/*#__PURE__*/', '// prettier-ignore', '/* istanbul ignore next */', '/*! keep */', '// @vitest-environment jsdom']) assert.equal(isDirective(c, 'a.ts'), true, c);
  assert.equal(isDirective('// the list of people', 'a.ts'), false);
  assert.equal(isDirective('/** @type {string} */', 'a.js'), true, 'in JavaScript any comment with @ counts: `// @ts-check` reads JSDoc types');
  assert.equal(isDirective('/** @param x the person */', 'a.ts'), false, 'in TypeScript a JSDoc tag is documentation');
});

test('NXD-Solutions/.github#494 Guarantee 3: a changed file the script cannot tokenize counts as changed code', async () => {
  assert.match(await failureOf(edit('css', { 'apps/web/style.css': '/* b */ .a { color: red; }' })), /apps\/web/, 'the Case: a comment-only edit in a file type the script does not read');
  assert.match(await failureOf(edit('broken', { 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// people') + 'const = ;' })), /apps\/web/, 'a file the parser refuses');
  // The Mutation, at its edge: with no tokenizer installed, nothing is waived.
  const head = { entries: Object.entries(TREES.comments).map(entryOf).map((e) => ({ path: e.path, blob: e.sha, mode: e.mode })) };
  const base = { entries: Object.entries(BASE).map(entryOf).map((e) => ({ path: e.path, blob: e.sha, mode: e.mode })) };
  const graph = clusterGraph({ entries: head.entries, manifests: { '.': BASE['package.json'], 'apps/web': BASE['apps/web/package.json'], 'services/tasks': BASE['services/tasks/package.json'] }, runtime: 'node24' });
  const text = (blob) => gh(['api', `repos/o/r/git/blobs/${blob}`]);
  assert.deepEqual(await waivedClusters({ kind: 'landing', graph, affected: ['apps/web'], base, head, text }), ['apps/web']);
  assert.deepEqual(await waivedClusters({ kind: 'landing', graph, affected: ['apps/web'], base, head, text, tokenizer: async () => null }), [], 'no tokenizer: every change reads as changed');
});

test('NXD-Solutions/.github#494 Guarantee 4: a file added, removed or renamed, or whose mode changed, counts as changed code', async () => {
  const renamed = { ...BASE }; delete renamed['services/tasks/t.ts']; renamed['services/tasks/u.ts'] = BASE['services/tasks/t.ts'];
  state('renamed', renamed);
  assert.match(await failureOf('renamed'), /no pass at its key for services\/tasks:/, 'the Case: a rename, content identical');
  assert.match(await failureOf(edit('added', { 'services/tasks/notes.ts': '// only a comment\n' })), /services\/tasks/, 'a new file holding only a comment');
  const removed = { ...BASE }; delete removed['services/tasks/t.ts']; state('removed', removed);
  assert.match(await failureOf('removed'), /services\/tasks/, 'a removed file');
  assert.match(await failureOf(edit('mode', { 'apps/web/run.sh': { text: 'echo hi\n', mode: '100755' }, 'apps/web/Team.tsx': SCREEN.replace('// the list of people', '// people') })), /apps\/web/, 'a changed mode beside a comment edit');
  // The Mutation: comparing the renamed file's tokens alone would find them equal.
  assert.deepEqual(differing([{ path: 'a.ts', blob: 'x', mode: '100644' }], [{ path: 'b.ts', blob: 'x', mode: '100644' }]).map((c) => `${c.path}:${c.kind}`), ['a.ts:removed', 'b.ts:added']);
});

test('NXD-Solutions/.github#494 Guarantee 5: a pull request that changes a promise file still takes the test, comments-only or not', async () => {
  assert.match(await failureOf(edit('promise', { 'apps/web/promises/team.test.ts': '// b\nexport const x = 1;\n' })), /no pass at its key for apps\/web:/, 'the Case: a comment-only edit under `promises/`');
});

test('NXD-Solutions/.github#494 Guarantee 6: a candidate into the default branch still needs a pass for every cluster at the key on its head, so the waiver never reaches the full test', async () => {
  state('cand', TREES.comments);
  assert.match(await failureOf('cand', 'candidate'), /no pass at its key for apps\/web, services\/tasks:/, 'the Case: after a comments-only change, the candidate still needs the cluster\'s pass');
  assert.deepEqual(await waivedClusters({ kind: 'candidate', graph: {}, affected: ['apps/web'], base: null, head: { entries: [] }, text: () => '' }), [], 'the Mutation\'s edge: no waiver on a candidate');
});
