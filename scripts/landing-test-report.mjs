// What a pull request shows of its test (NXD-Solutions/.github#467): one comment rebuilt whole from the recorded statuses after each run, and one note per failed cluster that is never
// overwritten. The comment is never the record: a merge can change a line the run did not touch, so no line is edited, and the statuses decide each cluster's row.
import { parse, accountsOf } from './cluster-record.mjs';

export const MARKER = '<!-- landing-test -->';
export const FAILURE_SESSION = 'landing-gate';

// The record that decides a cluster's row: the newest one at its present key, from the workflow's own account, over every commit of the history; none means the cluster has not started.
export function rowOf({ cluster, key, statuses, account }) {
  const records = (statuses ?? []).map((s) => parse(s)).filter((r) => r !== null && r.cluster === cluster && r.key === key && accountsOf(account).includes(r.creator));
  return records.length === 0 ? { cluster, result: 'pending', seconds: undefined } : records.reduce((a, b) => (b.id > a.id ? b : a));
}

const WORDS = { pending: 'pending', running: 'running', passed: 'passed', failed: 'failed', unfinished: 'did not finish', notrun: 'not run', notest: 'no test' };

// The comment: one row per affected cluster at the head's keys, with the wall time of the run that decided it. A cluster the pull request no longer affects has no row.
export function commentBody({ rows, headSha, runUrl }) {
  const table = rows.length === 0
    ? 'No cluster is affected by this pull request, so nothing is tested.'
    : ['| Cluster | State | Time |', '| --- | --- | --- |', ...rows.map((r) => `| \`${r.cluster}\` | ${WORDS[r.result]}${r.waitsOn ? ` (waits on \`${r.waitsOn}\`)` : ''} | ${r.seconds === undefined ? '' : `${r.seconds}s`} |`)].join('\n');
  return `${MARKER}\n**Test of ${String(headSha).slice(0, 7)}**\n\n${table}\n${runUrl ? `\n[the run](${runUrl})\n` : ''}`;
}

// The one comment to create or update: the job's own is found by its marker and replaced whole; a person's is never touched.
export function planComment(comments, body) {
  const own = (comments ?? []).find((c) => String(c.body ?? '').startsWith(MARKER));
  if (!own) return { action: 'create' };
  return own.body === body ? { action: 'none' } : { action: 'update', id: own.id };
}

// A failed cluster's note, one per failure, posted new and never edited: one search across repositories lists every failure.
export function failureNote({ cluster, key, headSha, seconds, runUrl }) {
  return `## Test failed: ${cluster}\n**From session:** ${FAILURE_SESSION}\n**Head:** ${headSha}\n**Key:** ${key}\n**Wall time:** ${Math.round(seconds ?? 0)}s${runUrl ? `\n**Run:** ${runUrl}` : ''}\n`;
}

// What a run posts after it ends: the rebuilt comment, and a note per cluster this run saw fail. `post(method, path, body)` is the edge.
export function report({ affected, graph, statuses, account, results, headSha, runUrl, comments, post }) {
  const rows = affected.map((c) => rowOf({ cluster: c, key: graph[c].key, statuses, account }));
  const body = commentBody({ rows, headSha, runUrl });
  const plan = planComment(comments, body);
  if (plan.action === 'create') post('create', body);
  else if (plan.action === 'update') post('update', body, plan.id);
  for (const r of rows.filter((x) => results[x.cluster] === 'failed')) post('note', failureNote({ cluster: r.cluster, key: graph[r.cluster].key, headSha, seconds: r.seconds, runUrl }));
}
