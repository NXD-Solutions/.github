import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// The promise: NXD-Solutions/dna#2948. An open Decision Request reads as answered exactly while its decision maker's
// answer stands. What the label run does is tested beside its script, in NXD-Solutions/dna
// (answered-decisions.test.mjs, one test per guarantee); this checks that the workflow runs it as those tests
// assume. The first run of the workflow verifies the real labelling.

const wf = readFileSync(new URL('../.github/workflows/answered-decisions.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('Every half hour: the workflow starts on the hour and the half hour, and never on a pull request', () => {
  const cron = wf.match(/schedule:\n(?:\s*#.*\n)*\s+- cron: '([\d,]+) \* \* \* \*'/);
  assert.ok(cron, 'one cron line, every hour of every day');
  assert.deepEqual(cron[1].split(',').map(Number), [0, 30], 'at :00 and :30, as the principal ruled');
  assert.doesNotMatch(wf, /pull_request/);
});

test('Guarantees 1 and 2: it runs the DNA\'s script from main, labelling with a 30-minute settle', () => {
  assert.match(wf, /repository: NXD-Solutions\/dna\n\s+ref: main/);
  assert.match(wf, /answered-decisions\.mjs --org NXD-Solutions --label --settle 30 \$DRY_RUN\n/);
  assert.doesNotMatch(wf, /--since/);
});

test('Guarantee 3: the run is the label\'s only writer, with the key that may label in every repository', () => {
  assert.match(wf, /GH_TOKEN: \$\{\{ secrets\.REPOS_PAT \}\}/);
  assert.equal((wf.match(/answered-decisions\.mjs --org/g) ?? []).length, 1, 'one script call');
});

test('Guarantee 4: the script\'s exit is the step\'s, so a request it could not label fails the run', () => {
  assert.doesNotMatch(wf, /set \+e|\|\| true|continue-on-error/);
});

test('The report to each hub\'s issue is gone, and nothing private reaches the public log', () => {
  assert.doesNotMatch(wf, /post-answered-decisions|--hubs|report\.txt|GITHUB_STEP_SUMMARY/);
  assert.equal(existsSync(new URL('../scripts/post-answered-decisions.mjs', import.meta.url)), false);
});

test('A dry run writes no label, and is only ever started by hand', () => {
  assert.match(wf, /workflow_dispatch:\n\s+inputs:\n\s+dry-run:/);
  assert.match(wf, /DRY_RUN: \$\{\{ inputs\.dry-run && '--dry-run' \|\| '' \}\}/);
});
