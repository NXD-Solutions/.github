// What admission and the run read from GitHub to know a repository's clusters at a commit and the passes recorded in a commit history (NXD-Solutions/.github#467). Over an injected `gh`
// (a function from an argument list to text) so the suite holds no GitHub call. The key comes out of the same `clusterGraph` the run computes from a checkout, so both agree: a blob id
// is the same id in a tree read here and in `git ls-files -s` there.
import { clusterGraph, ROOT } from './clusters.mjs';
import { CONTEXT_PREFIX } from './cluster-record.mjs';

export const COMMITS_CAP = 600;

const json = (gh, args) => JSON.parse(gh(args) || 'null');
const lines = (text) => String(text).split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A commit's (or branch name's) tree: every non-tree entry with its blob and mode, and the text of each cluster's manifest. A tree GitHub cut short is not read: it throws, and a caller that
// throws is never admitted.
export function treeAt({ gh, repo, ref }) {
  const tree = json(gh, ['api', `repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`]);
  if (tree.truncated) throw new Error(`the tree of ${ref} is too large for GitHub to list whole`);
  const entries = tree.tree.filter((e) => e.type !== 'tree').map((e) => ({ path: e.path, blob: e.sha, mode: e.mode }));
  const manifestPaths = entries.filter((e) => e.path === 'package.json' || e.path.endsWith('/package.json'));
  const manifests = {};
  for (const m of manifestPaths) {
    const folder = m.path === 'package.json' ? ROOT : m.path.slice(0, -'/package.json'.length);
    manifests[folder] = gh(['api', `repos/${repo}/git/blobs/${m.blob}`, '-H', 'Accept: application/vnd.github.raw+json']);
  }
  return { entries, manifests };
}

// The graph of a commit (or branch name), from its tree.
export function graphAt({ gh, repo, ref, runtime, distributedTested = [] }) {
  const { entries, manifests } = treeAt({ gh, repo, ref });
  return clusterGraph({ entries, manifests, runtime, distributedTested });
}

// A file's text by its blob id.
export const blobText = ({ gh, repo }) => (blob) => gh(['api', `repos/${repo}/git/blobs/${blob}`, '-H', 'Accept: application/vnd.github.raw+json']);

// The commits a head carries that the base does not, oldest first, plus the head itself: the history a pass is looked for in. More than the cap is not read.
export function historyOf({ gh, repo, base, head }) {
  const shas = lines(gh(['api', '--paginate', `repos/${repo}/compare/${encodeURIComponent(base)}...${head}?per_page=100`, '--jq', '.commits[]|{sha}|tojson'])).map((c) => c.sha);
  if (!shas.includes(head)) shas.push(head);
  if (shas.length > COMMITS_CAP) throw new Error(`${shas.length} commits are more than the ${COMMITS_CAP} whose records are read`);
  return shas;
}

// Every landing-test record on those commits, with its creator and id.
export function recordsOn({ gh, repo, shas }) {
  return shas.flatMap((sha) => lines(gh(['api', '--paginate', `repos/${repo}/commits/${sha}/statuses?per_page=100`, '--jq',
    `.[]|select(.context|startswith("${CONTEXT_PREFIX}"))|{id,context,state,description,creator:.creator.login}|tojson`])));
}
