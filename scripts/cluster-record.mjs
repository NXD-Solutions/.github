// The per-cluster record (NXD-Solutions/.github#467): one commit status per cluster, `landing-test/<cluster>`, on the head the run tested. Its description holds the cluster's input key, its
// state and its wall time, so admission reads a pass from the status alone, never from a comment. Only the workflow's own account writes it, and admission reads a record only from that
// account (a session's token writes as the person), so no session can record a pass; the creator check is the read's, `passAmong` below.

export const CONTEXT_PREFIX = 'landing-test/';
export const DESCRIPTION_MAX = 140;

// GitHub statuses carry four states. The record's own words ride in the description: pending is `running` or `pending`; error is `did not finish`; failure is `failed` or `not run`;
// success is `passed` or `no test` (a cluster with no test has nothing to fail, and is satisfied).
export const WORDS = Object.freeze({
  pending: { state: 'pending', word: 'pending' },
  running: { state: 'pending', word: 'running' },
  passed: { state: 'success', word: 'passed' },
  failed: { state: 'failure', word: 'failed' },
  unfinished: { state: 'error', word: 'did not finish' },
  notrun: { state: 'failure', word: 'not run' },
  notest: { state: 'success', word: 'no test' },
});

export const contextOf = (cluster) => `${CONTEXT_PREFIX}${cluster}`;
export const clusterOfContext = (context) => (String(context ?? '').startsWith(CONTEXT_PREFIX) ? String(context).slice(CONTEXT_PREFIX.length) : null);

// `<word> key=<key> [<n>s] [waits on <cluster>]`, within the 140 characters GitHub keeps.
export function describe({ result, key, seconds, waitsOn }) {
  const { state, word } = WORDS[result];
  const text = `${word} key=${key}${seconds === undefined ? '' : ` ${Math.round(seconds)}s`}${waitsOn ? ` waits on ${waitsOn}` : ''}`;
  return { state, description: text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…` };
}

// The record a status holds, or null when it is no record of this form.
export function parse(status) {
  const cluster = clusterOfContext(status.context);
  if (cluster === null) return null;
  const m = /^(pending|running|passed|failed|did not finish|not run|no test) key=(\S+)(?: (\d+)s)?(?: waits on (.+))?$/.exec(String(status.description ?? ''));
  if (!m) return null;
  const result = Object.keys(WORDS).find((k) => WORDS[k].word === m[1]);
  if (WORDS[result].state !== status.state) return null; // a status whose state disagrees with its words is no record
  return { cluster, result, key: m[2], seconds: m[3] === undefined ? undefined : Number(m[3]), waitsOn: m[4], creator: status.creator ?? null, id: status.id ?? 0 };
}

// Is there a pass for this cluster at this key among the statuses of a pull request's commits? Each status is { id, context, state, description, creator }. Only the workflow's own account
// is read. The NEWEST record at the key decides, over every commit: a pass is `passed` or `no test`, and a later `running`, `failed` or `pending` (a rerun, or a cluster set back to
// pending) at the same key means it no longer stands, so a rerun that is asked for really runs.
// The accounts whose records are read: one name, or several separated by commas (the workflow's bot, and the login a session's own machine records as). The first is the one a run writes as.
export const accountsOf = (account) => (Array.isArray(account) ? account : String(account ?? '').split(',')).map((a) => a.trim()).filter(Boolean);

export function passAmong(statuses, { cluster, key, account }) {
  const records = (statuses ?? []).map((s) => parse(s)).filter((r) => r !== null && r.cluster === cluster && r.key === key && accountsOf(account).includes(r.creator));
  if (records.length === 0) return false;
  const newest = records.reduce((a, b) => (b.id > a.id ? b : a));
  return ['passed', 'notest'].includes(newest.result);
}

// The clusters in `affected` that lack a pass at their present key, as sentences. A cluster with no test has nothing to pass and is satisfied; one whose uses could not be read is held to
// its key all the same (that key holds the whole repository).
export function missingPasses({ graph, affected, statuses, account }) {
  return affected.filter((c) => graph[c].test !== null && !passAmong(statuses, { cluster: c, key: graph[c].key, account }));
}
