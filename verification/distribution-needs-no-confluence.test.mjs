// The promise: NXD-Solutions/.github#511. Invariant: a distribution run needs nothing from Confluence.
// Its second guarantee, that a subscriber receives the same files, is shown by a run of the workflow, recorded on the pull request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const workflow = readFileSync(new URL('.github/workflows/distribute-claude-config.yml', root), 'utf8').replace(/\r\n/g, '\n');
// `*.confluence.md` is a file name the distribution leaves out, not a request.
const asks = (text) => /atlassian\.net|CONFLUENCE_|\/wiki\/(rest|api)\b/i.test(text);
const secretsOf = (text) => [...new Set([...text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))];
// Every path of a script of this repository a step names, from the checkout or from $GITHUB_WORKSPACE; a script of another checkout, such as dna-repo/, is not one.
const scriptPaths = (text) => [...new Set([...text.matchAll(/(?:(?<![\w-]\/)|(?<=\$GITHUB_WORKSPACE\/))\bscripts\/([\w.-]+\.(?:mjs|cjs|js|ts|sh|py))/g)].map((m) => m[1]))];
const scriptsOf = (text) => scriptPaths(text).filter((f) => existsSync(new URL(`scripts/${f}`, root)));

test('Guarantee 1: the distribution must reach a subscriber without any request to Confluence: the workflow names no Confluence address or credential, and no script it runs does', () => {
  assert.equal(asks(workflow), false);
  const scripts = scriptsOf(workflow);
  assert.ok(scripts.includes('whitelist-visibility.mjs'), 'the scripts the workflow runs were found');
  for (const f of scripts) assert.equal(asks(readFileSync(new URL(`scripts/${f}`, root), 'utf8')), false, f);
});

test('Guarantee 1: the one secret a distribution run is given is the GitHub token', () => {
  assert.deepEqual(secretsOf(workflow), ['REPOS_PAT']);
});

test('Guarantee 1, its mutation: a step that reads Confluence, added back, is caught', () => {
  const step = "\n      - name: Run sync script\n        env:\n          CONFLUENCE_API_TOKEN: ${{ secrets.CONFLUENCE_API_TOKEN }}\n        run: node scripts/sync.mjs\n";
  assert.equal(asks(workflow + step), true);
  assert.notDeepEqual(secretsOf(workflow + step), ['REPOS_PAT']);
});

test('A script is found however a step names it, and one of another checkout is not taken for ours', () => {
  assert.deepEqual(scriptPaths('node scripts/a.mjs\nnode "$GITHUB_WORKSPACE/scripts/b.mjs"\npython3 $GITHUB_WORKSPACE/dna-repo/dna/scripts/c.py\n'), ['a.mjs', 'b.mjs']);
});
