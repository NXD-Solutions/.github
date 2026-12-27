// The test of a pull request's clusters (NXD-Solutions/.github#467, NXD-Solutions/dna#2513): on the pull request's own head in a fresh checkout, it finds the clusters, computes each one's
// input key, skips every cluster that already has a pass at its key among the pull request's commits, and tests the rest in dependency order. Each cluster's result is one commit status
// (`cluster-record.mjs`), written only here: by the workflow's bot, or on a session's own machine as the person. A cluster that uses a failed one is `not run`, never run on code known to be broken, while the independent
// ones keep running. The run is a function of injected readers and writers, so the suite holds no GitHub call and starts no test.
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { clusterGraph, runOrder, affectedClusters, testedOf, ROOT } from './clusters.mjs';
import { graphAt, historyOf, recordsOn } from './cluster-read.mjs';
import { machineOf, report } from './landing-test-report.mjs';
import { contextOf, describe, passAmong } from './cluster-record.mjs';

// What a run does with each cluster, in the order it will be handled: skip (a pass stands at its key), notest, or run. `forced` clusters run whatever stands.
export function planOf({ graph, statuses, forced = [], affected = null }) {
  return runOrder(graph).map((cluster) => {
    const { key, test } = graph[cluster];
    // A cluster the pull request does not affect is neither run nor recorded: its key is the branch's, and the branch's own test stands for it.
    if (affected !== null && !affected.includes(cluster) && !forced.includes(cluster)) return { cluster, key, action: 'unaffected' };
    if (forced.includes(cluster)) return { cluster, key, action: test === null ? 'notest' : 'run' };
    if (passAmong(statuses, { cluster, key })) return { cluster, key, action: 'skip' };
    return { cluster, key, action: test === null ? 'notest' : 'run' };
  });
}

// run({ graph, statuses, head, io }) → { plan, results }. io: { post(status), test(cluster) → { ok, seconds }, log(line) }; the status is { context, state, description }.
export async function runClusters({ graph, statuses, forced = [], affected = null, io }) {
  const plan = planOf({ graph, statuses, forced, affected });
  const results = {};
  // What this run measured: each cluster whose test it ran, with its seconds, and the run's wall time from its first cluster starting to its last finishing (NXD-Solutions/.github#498).
  const now = io.now ?? Date.now;
  const measured = {};
  let first = null, last = null;
  const post = (cluster, fields) => io.post({ context: contextOf(cluster), ...describe({ key: graph[cluster].key, ...fields }) });
  for (const p of plan) {
    if (p.action === 'skip') io.log(`skipping ${p.cluster}: a pass stands at key ${p.key}`);
    if (p.action === 'notest') { post(p.cluster, { result: 'notest' }); results[p.cluster] = 'notest'; io.log(`${p.cluster}: no test`); }
  }
  // The plan is shown first: every cluster to run reads `pending` before the first one starts.
  for (const p of plan.filter((x) => x.action === 'run')) post(p.cluster, { result: 'pending' });
  for (const p of plan.filter((x) => x.action === 'run')) {
    const failedUse = graph[p.cluster].closure.filter((c) => c !== p.cluster).find((c) => results[c] === 'failed' || results[c] === 'notrun');
    if (failedUse) { post(p.cluster, { result: 'notrun', waitsOn: failedUse }); results[p.cluster] = 'notrun'; io.log(`${p.cluster}: not run, it uses ${failedUse}, which did not pass`); continue; }
    io.log(`testing ${p.cluster}`);
    post(p.cluster, { result: 'running' });
    io.running = p.cluster;
    first ??= now();
    const { ok, seconds } = await io.test(p.cluster);
    last = now();
    measured[p.cluster] = seconds;
    io.running = null;
    post(p.cluster, { result: ok ? 'passed' : 'failed', seconds });
    results[p.cluster] = ok ? 'passed' : 'failed';
    io.log(`${p.cluster}: ${ok ? 'passed' : 'failed'} in ${Math.round(seconds)}s`);
  }
  return { plan, results, measured, wallSeconds: first === null ? 0 : (last - first) / 1000 };
}

// ---- the edge: git, gh and npm. Nothing below is reached by the suite's fixtures.

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();

// Every tracked file of the checkout and its git object id; `-z` keeps a path with a space whole.
export function trackedFiles(cwd) {
  return execFileSync('git', ['ls-files', '-s', '-z'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean)
    .map((line) => { const [meta, file] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)]; const [mode, blob] = meta.split(' '); return { path: file, blob, mode }; });
}

export function readManifests(cwd, clusters) {
  const out = {};
  for (const folder of clusters) { try { out[folder] = readFileSync(path.join(cwd, folder === ROOT ? '' : folder, 'package.json'), 'utf8'); } catch { /* none */ } }
  return out;
}

// env: what main() received, so a cluster's test sees the same REPO, PR_NUMBER and HEAD_SHA whichever route started the run (NXD-Solutions/.github#500).
export function testNpm(cwd, folder, { install, minutes, env = process.env }) {
  const where = path.join(cwd, folder === ROOT ? '' : folder);
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (ok) => resolve({ ok, seconds: (Date.now() - started) / 1000 });
    const step = (args, next) => {
      const child = spawn('npm', args, { cwd: where, stdio: 'inherit', shell: true, env });
      const timer = setTimeout(() => child.kill(), minutes * 60 * 1000);
      child.on('exit', (code) => { clearTimeout(timer); if (code === 0) next(); else done(false); });
      child.on('error', () => { clearTimeout(timer); done(false); });
    };
    if (install) step(install, () => step(['test'], () => done(true))); else step(['test'], () => done(true));
  });
}

export async function main(env = process.env) {
  const { REPO, PR_NUMBER, HEAD_SHA, FORCE_CLUSTERS, RUN_URL } = env;
  // The account this run records as: the workflow's bot, or on a session's own machine the person's login. Whoever it is, its pass counts (NXD-Solutions/.github#490).
  const poster = env.LANDING_TEST_POSTER || 'github-actions[bot]';
  const runtime = `node${env.LANDING_TEST_NODE || '24'}`;
  const minutes = Number(env.LANDING_TEST_TIMEOUT_MINUTES || 55);
  const cwd = process.cwd();
  const gh = (args) => sh('gh', args);
  const distributedTested = testedOf(env.LANDING_DISTRIBUTED_TESTED);
  const entries = trackedFiles(cwd);
  const manifests = readManifests(cwd, [ROOT, ...new Set(entries.filter((e) => e.path.endsWith('/package.json')).map((e) => e.path.slice(0, -'/package.json'.length)))]);
  const graph = clusterGraph({ entries, manifests, runtime, distributedTested });
  // The pull request's base decides what it affects: into the default branch (a candidate's cut) every cluster, into any other branch the clusters whose key differs from the branch's.
  const pull = JSON.parse(gh(['api', `repos/${REPO}/pulls/${PR_NUMBER}`]));
  const defaultBranch = JSON.parse(gh(['api', `repos/${REPO}`])).default_branch;
  const all = pull.base.ref === defaultBranch;
  const baseGraph = all ? null : graphAt({ gh, repo: REPO, ref: pull.base.ref, runtime, distributedTested });
  const affected = affectedClusters({ graph, baseGraph, all });
  const statuses = recordsOn({ gh, repo: REPO, shas: historyOf({ gh, repo: REPO, base: pull.base.ref, head: HEAD_SHA }) });
  const lockfiles = new Set(entries.filter((e) => e.path.endsWith('package-lock.json')).map((e) => path.posix.dirname(e.path)));
  // What this run wrote, kept with ids above any the API holds: a status list read straight after a write can lag it, and the comment must show what this run decided.
  const own = [];
  const io = {
    running: null,
    log: (line) => console.log(line),
    post: (status) => { own.push({ ...status, creator: poster, id: Number.MAX_SAFE_INTEGER - 1000000 + own.length }); return gh(['api', '-X', 'POST', `repos/${REPO}/statuses/${HEAD_SHA}`, '-f', `state=${status.state}`, '-f', `context=${status.context}`, '-f', `description=${status.description}`, ...(RUN_URL ? ['-f', `target_url=${RUN_URL}`] : [])]); },
    test: (cluster) => {
      return testNpm(cwd, cluster, { install: lockfiles.has(cluster === ROOT ? '.' : cluster) ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'], minutes, env });
    },
  };
  // A cancelled job (a newer commit) ends the cluster that was running as `did not finish`, never leaves it `running`.
  const unfinished = () => { if (io.running) { try { io.post({ context: contextOf(io.running), ...describe({ result: 'unfinished', key: graph[io.running].key }) }); } catch { /* the run is ending */ } } process.exit(1); };
  process.on('SIGTERM', unfinished); process.on('SIGINT', unfinished);
  const { results, measured, wallSeconds } = await runClusters({ graph, statuses, affected, forced: String(FORCE_CLUSTERS ?? '').split(',').map((s) => s.trim()).filter(Boolean), io });
  // The comment and the failure notes are rebuilt from the records the run just wrote, read again: the statuses decide each row, never this run's memory of them.
  const fresh = recordsOn({ gh, repo: REPO, shas: historyOf({ gh, repo: REPO, base: pull.base.ref, head: HEAD_SHA }) });
  const comments = String(gh(['api', '--paginate', `repos/${REPO}/issues/${PR_NUMBER}/comments`, '--jq', '.[]|{id,body}|tojson'])).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  report({
    affected, graph, statuses: [...fresh, ...own], results, headSha: HEAD_SHA, runUrl: RUN_URL, comments, run: { machine: machineOf(os), measured, wallSeconds },
    post: (action, body, id) => (action === 'update'
      ? gh(['api', '-X', 'PATCH', `repos/${REPO}/issues/comments/${id}`, '-f', `body=${body}`])
      : gh(['api', '-X', 'POST', `repos/${REPO}/issues/${PR_NUMBER}/comments`, '-f', `body=${body}`])),
  });
  if (Object.values(results).some((r) => r === 'failed' || r === 'notrun')) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
