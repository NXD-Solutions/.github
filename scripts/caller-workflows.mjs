// Decides which caller workflows the sync copies into a subscriber (NXD-Solutions/.github#394, #422).
// A pure decision over the registry; the sync's copy step runs the command line and copies what it prints, so no workflow text names a caller file.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The callers every subscriber receives while the registry's global flag is true: the PR names its issue, the merged work is settled (`set-landed.yml`: every Feature has a branch, so every repository has use for it; NXD-Solutions/dna#2260), and a pull request into the default branch is held while a review's request for changes is the latest word on it (`review-verdict.yml`: every repository merges into `main`; NXD-Solutions/dna#2475), and nothing closes a Feature that only `moveto: done` closes (`closes-no-feature.yml`, NXD-Solutions/.github#521).
export const EVERY_SUBSCRIBER = ['pr-names-issue.yml', 'set-landed.yml', 'review-verdict.yml', 'ready-check.yml', 'main-depends-only-on-releases.yml', 'closes-no-feature.yml'];
// The callers only a repository the registry marks `landing-gate: true` receives, because only a repository with a landing branch has use for them: the full test's gate and the admission of a pull request into the landing branch.
export const MARKED_ONLY = [{ key: 'landing-gate', file: 'landing-gate.yml' }, { key: 'landing-gate', file: 'landing-admission.yml' }, { key: 'landing-gate', file: 'landing-test.yml' }];

// Returns the file names (under `distributed/`) the repository receives, in a fixed order.
// Nothing is copied while `distribute-caller-workflows` is not true, marked or not: a push of a workflow file needs the `workflow` scope on REPOS_PAT,
// and a refused push would fail every repo's sync. Nor is anything copied unless the run observed that the token can push one (`workflowScope` is `present`,
// from token-workflow-scope.mjs): a scope that is missing or cannot be read withholds the callers and never fails a sync (NXD-Solutions/dna#2390).
export function callersFor({ registry, repo, workflowScope }) {
  if (workflowScope !== 'present') return [];
  if (registry?.['distribute-caller-workflows'] !== true) return [];
  const override = registry.overrides?.[repo] ?? {};
  return [...EVERY_SUBSCRIBER, ...MARKED_ONLY.filter(({ key }) => override[key] === true).map(({ file }) => file)];
}

function main(argv) {
  const arg = (name) => argv[argv.indexOf(name) + 1];
  const registry = JSON.parse(readFileSync(arg('--registry'), 'utf8'));
  for (const file of callersFor({ registry, repo: arg('--repo'), workflowScope: arg('--workflow-scope') })) console.log(file);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
