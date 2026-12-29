import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRESENT, MISSING, CANNOT_BE_READ, scopesHeader, workflowScope, summaryLine, observe } from '../scripts/token-workflow-scope.mjs';
import { callersFor } from '../scripts/caller-workflows.mjs';

// The promise (NXD-Solutions/dna#2390): the distribution copies no workflow file until it has observed that its token can push one, still ends green for every subscriber whose sync needs none,
// and reports present, missing or cannot be read. Fixture reads only: the response text of `gh api -i user` is injected; the run on the live token is the issue's, recorded there.

const response = (scopes) => `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${scopes === null ? '' : `X-Oauth-Scopes: ${scopes}\r\n`}X-Ratelimit-Limit: 5000\r\n\r\n{"login":"x"}`;
const MARKED = 'NXD-Solutions/with-a-landing-branch';
const registry = { 'distribute-caller-workflows': true, overrides: { [MARKED]: { 'landing-gate': true } } };

test('Guarantee 3: the scope reads present, missing or cannot be read from the scopes the token reports', () => {
  assert.equal(workflowScope(response('repo, workflow, read:org')), PRESENT);
  assert.equal(workflowScope(response('repo, read:org')), MISSING);
  assert.equal(workflowScope(response('')), MISSING, 'a classic token with no scopes reports an empty header: the scope is missing');
  assert.equal(workflowScope(response(null)), CANNOT_BE_READ, 'a fine-grained token sends no header');
  assert.equal(workflowScope(''), CANNOT_BE_READ);
  assert.equal(scopesHeader(response('repo')), 'repo');
});

test('Guarantee 3: the answer is one line, and a missing or unreadable scope says nothing is copied; it never shows a token', () => {
  assert.equal(summaryLine(PRESENT), 'workflow scope: present');
  assert.match(summaryLine(MISSING), /^workflow scope: missing \(no workflow file is copied to any repository\)$/);
  assert.match(summaryLine(CANNOT_BE_READ), /^workflow scope: cannot be read \(no workflow file is copied/);
  const out = observe(() => response('repo, workflow'));
  assert.equal(out, PRESENT);
  assert.doesNotMatch(summaryLine(out), /ghp_|github_pat_|Bearer|token/i);
});

test('Guarantee 1, Case: with the flag on, a token lacking the right or whose rights cannot be read gets no workflow file to any subscriber', () => {
  for (const workflowScopeValue of [MISSING, CANNOT_BE_READ, undefined, '', 'Present']) {
    for (const repo of [MARKED, 'NXD-Solutions/other']) assert.deepEqual(callersFor({ registry, repo, workflowScope: workflowScopeValue }), [], `${workflowScopeValue} ${repo}`);
  }
});

test('Guarantee 1, Mutation: only an observed `present` lets the callers flow, and the flag still decides after it', () => {
  assert.deepEqual(callersFor({ registry, repo: MARKED, workflowScope: PRESENT }), ['pr-names-issue.yml', 'set-landed.yml', 'review-verdict.yml', 'ready-check.yml', 'main-depends-only-on-releases.yml', 'closes-no-feature.yml', 'landing-gate.yml', 'landing-admission.yml', 'landing-test.yml']);
  assert.deepEqual(callersFor({ registry: { ...registry, 'distribute-caller-workflows': false }, repo: MARKED, workflowScope: PRESENT }), []);
});

test('Guarantee 2: a read that fails never throws and never fails the run: it reads as cannot be read', () => {
  assert.equal(observe(() => { throw new Error('HTTP 502'); }), CANNOT_BE_READ);
});

const workflow = readFileSync(new URL('../.github/workflows/distribute-claude-config.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the first job reads the scope with the token and hands it on; the sync reads it from there and passes it to the caller decision', () => {
  assert.match(workflow, /preflight:[\s\S]*?outputs:\s*\n\s*workflow-scope: \$\{\{ steps\.token\.outputs\.workflow-scope \}\}/);
  assert.match(workflow, /id: token[\s\S]*?GH_TOKEN: \$\{\{ secrets\.REPOS_PAT \}\}[\s\S]*?node scripts\/token-workflow-scope\.mjs/);
  assert.match(workflow, /sync:\s*\n\s*needs: \[preflight, load-subscribers\]/);
  assert.match(workflow, /WORKFLOW_SCOPE: \$\{\{ needs\.preflight\.outputs\.workflow-scope \}\}/);
  assert.match(workflow, /caller-workflows\.mjs --registry "\$RUNNER_TEMP\/caller-registry\.json" --repo "\$REPO" --workflow-scope "\$WORKFLOW_SCOPE"/);
});

test('Guarantee 2, Mutation: the scope step cannot fail the run: its script exits 0 whatever it observed, and the step has no exit of its own', () => {
  const step = workflow.slice(workflow.indexOf('id: token'), workflow.indexOf('id: token') + 600);
  assert.doesNotMatch(step.split('\n\n')[0], /exit [1-9]/);
  const script = readFileSync(new URL('../scripts/token-workflow-scope.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /process\.exit|exitCode/);
});

test('Guarantee 2: the steps that observe the token may fail without failing the first job, which every sync needs', () => {
  const first = workflow.slice(workflow.indexOf('  preflight:'), workflow.indexOf('  load-subscribers:'));
  assert.match(first, /actions\/setup-node@v5\n\s+continue-on-error: true/);
  assert.match(first, /id: token\n\s+continue-on-error: true/);
  assert.match(workflow, /load-subscribers:\n\s+needs: preflight/, 'the sync reaches the first job through load-subscribers as well');
});
