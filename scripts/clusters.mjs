// Clusters and their input keys (NXD-Solutions/.github#467, NXD-Solutions/dna#2513). A cluster is each folder with its own build manifest (`package.json`), found by one search over the
// tracked files and never declared; the repository root is none, and a repository with no manifest below its root is one cluster (the root). A cluster's key is a hash of everything its test
// reads: its own folder, the clusters it uses (transitively), its test command, the runtime version, and every tracked file in no cluster except a Markdown file at the repository root.
// Pure functions of a tracked-file listing and the manifests' text: the run reads them from a checkout, and the admission from the API, and both get the same key.
import { createHash } from 'node:crypto';

export const ROOT = '.';

// entries: [{ path, blob, mode }] — every tracked file at the commit, `blob` its git object id, `mode` its git mode (`100644`, `100755`, `120000`). manifests: { [folder]: text of that folder's package.json }.
const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ROOT);
const isManifest = (path) => path === 'package.json' || path.endsWith('/package.json');

// The cluster folders, sorted: every folder below the root holding a package.json; none → the root alone.
export function findClusters(entries) {
  const folders = [...new Set(entries.filter((e) => isManifest(e.path) && e.path !== 'package.json').map((e) => dirOf(e.path)))].sort();
  return folders.length > 0 ? folders : [ROOT];
}

// The cluster a file belongs to: the deepest cluster folder holding it, or null (a file in no cluster). A repository that is one cluster (the root) holds every file.
export function clusterOfPath(path, clusters) {
  if (clusters.length === 1 && clusters[0] === ROOT) return ROOT;
  let best = null;
  for (const folder of clusters) if (path.startsWith(`${folder}/`) && (best === null || folder.length > best.length)) best = folder;
  return best;
}

// A Markdown file at the repository root is no input to any cluster: nothing tested lives at the root, so no test reads it (the principal's ruling, dna#2513). Inside a cluster's folder
// every file counts, since tests there do read Markdown.
export const isRootMarkdown = (path) => !path.includes('/') && /\.md$/i.test(path);

// Distributed DNA content is no input to any cluster (NXD-Solutions/dna#2541): the distribution's copy list is the DNA's rules, commands, scripts, appendix and practices under `.claude/`, the
// settings backfill, the pull request template, and the caller workflows other than the ones that run a test. A sync that changes only these must not rerun every cluster. A file the repository
// lists in LANDING_DISTRIBUTED_TESTED (one path per line) is read by its tests and is an input to every cluster again.
const DISTRIBUTED_PREFIXES = ['.claude/rules/', '.claude/commands/', '.claude/scripts/', '.claude/dna/', '.claude/nxd-practices/'];
const DISTRIBUTED_FILES = ['.claude/settings.json', '.github/PULL_REQUEST_TEMPLATE.md', '.github/workflows/pr-names-issue.yml', '.github/workflows/set-landed.yml', '.github/workflows/review-verdict.yml', '.github/workflows/ready-check.yml', '.github/workflows/main-depends-only-on-releases.yml', '.github/workflows/closes-no-feature.yml'];
export const isDistributed = (path, tested = []) => !tested.includes(path) && (DISTRIBUTED_FILES.includes(path) || DISTRIBUTED_PREFIXES.some((p) => path.startsWith(p)));
export const testedOf = (text) => String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);

const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };

// The clusters a cluster uses, read from its manifest: a dependency naming another cluster's package, or a `file:` / `link:` path resolving into another cluster's folder. A manifest that does not
// parse, or a dependency path that cannot be resolved, makes the cluster `unreadable`: its key then holds the whole repository, so it reruns on every change, never on a guess.
export function usesOf(cluster, clusters, manifests) {
  const manifest = parseJson(manifests[cluster] ?? '');
  if (manifest === null) return { uses: [], unreadable: cluster !== ROOT || manifests[cluster] !== undefined };
  const names = new Map(clusters.map((folder) => [parseJson(manifests[folder] ?? '')?.name, folder]).filter(([name]) => typeof name === 'string'));
  const uses = new Set(); let unreadable = false;
  for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(manifest[group] ?? {})) {
      const text = String(spec);
      if (/^(file|link):/.test(text)) {
        const target = resolveRelative(cluster, text.replace(/^(file|link):/, ''));
        const hit = target === null ? null : clusterOfPath(`${target}/x`, clusters);
        if (target === null) unreadable = true;
        else if (hit !== null && hit !== cluster && hit !== ROOT) uses.add(hit);
      } else if (names.has(name) && names.get(name) !== cluster) uses.add(names.get(name));
    }
  }
  return { uses: [...uses].sort(), unreadable };
}

// A relative path against a cluster folder, as a repository path; null when it leaves the repository or is not relative.
function resolveRelative(folder, rel) {
  if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null;
  const parts = folder === ROOT ? [] : folder.split('/');
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (parts.length === 0) return null; parts.pop(); } else parts.push(part);
  }
  return parts.length === 0 ? ROOT : parts.join('/');
}

// The cluster plus everything it uses, transitively, sorted; a cycle ends where it closes.
export function closureOf(cluster, graph) {
  const seen = new Set([cluster]); const queue = [cluster];
  while (queue.length > 0) for (const next of graph[queue.shift()]?.uses ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  return [...seen].sort();
}

// The manifest's `test` script, the cluster's own test command; null when it has none (the cluster shows `no test` and is not run).
export const testCommandOf = (manifestText) => {
  const command = parseJson(manifestText ?? '')?.scripts?.test;
  return typeof command === 'string' && command.trim() !== '' ? command : null;
};

// The graph of a commit: clusters, what each uses, whether its uses could be read, its test command and its key.
export function clusterGraph({ entries, manifests, runtime, distributedTested = [] }) {
  const clusters = findClusters(entries);
  const graph = {};
  for (const folder of clusters) graph[folder] = { ...usesOf(folder, clusters, manifests), test: testCommandOf(manifests[folder]) };
  const owned = Object.fromEntries(clusters.map((folder) => [folder, []]));
  const shared = [];
  for (const e of entries) {
    const owner = clusterOfPath(e.path, clusters);
    if (isRootMarkdown(e.path) || isDistributed(e.path, distributedTested)) continue; // no input to any cluster, the one-cluster repository's root included
    if (owner !== null) owned[owner].push(e);
    else shared.push(e);
  }
  // A file's mode is an input too (NXD-Solutions/.github#496): carried when it is not an ordinary file's `100644`, so every key over ordinary files stays as it was.
  const line = (e) => (e.mode && e.mode !== '100644' ? `${e.path}\0${e.blob}\0${e.mode}` : `${e.path}\0${e.blob}`);
  for (const folder of clusters) {
    const closure = closureOf(folder, graph);
    const unreadable = closure.some((f) => graph[f].unreadable);
    // An unreadable manifest or dependency: the key holds every file, so any change reruns the cluster.
    const files = unreadable ? entries.filter((e) => !isRootMarkdown(e.path) && !isDistributed(e.path, distributedTested)) : [...closure.flatMap((f) => owned[f]), ...shared];
    const text = [`test:${graph[folder].test ?? ''}`, `runtime:${runtime}`, `unreadable:${unreadable}`, ...files.map(line).sort()].join('\n');
    graph[folder].key = createHash('sha256').update(text).digest('hex').slice(0, 20);
    graph[folder].closure = closure;
  }
  return graph;
}

// The order to run clusters in: every cluster after the ones it uses, ties by folder name; a cycle is cut at its first folder, so every cluster appears once.
export function runOrder(graph) {
  const order = []; const state = {};
  const visit = (folder) => {
    if (state[folder]) return;
    state[folder] = 'visiting';
    for (const dep of graph[folder].uses) if (graph[dep] && state[dep] !== 'visiting') visit(dep);
    state[folder] = 'done'; order.push(folder);
  };
  for (const folder of Object.keys(graph).sort()) visit(folder);
  return order;
}

// The clusters a pull request affects: those whose key differs from the key the same cluster has on the branch it merges into, or that the branch lacks. A move into the default branch
// affects every cluster (`all`): its plan lists them all, and only the ones without a pass run (NXD-Solutions/dna#2513).
export function affectedClusters({ graph, baseGraph, all = false }) {
  return Object.keys(graph).filter((c) => all || baseGraph?.[c] === undefined || baseGraph[c].key !== graph[c].key).sort();
}
