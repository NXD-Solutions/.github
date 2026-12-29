// Holds a pull request from merging while the item it names has no building-team acceptance at its present hash (NXD-Solutions/.github#468, under NXD-Solutions/dna#2504; before it, NXD-Solutions/.github#462): it sets one
// commit status, `ready-check`, on the pull request's head, draft or not, and does it again whenever a condition changes. The item's newest `## Build: accepted` note carries `Hash:` equal to the hash of the item's Invariant
// and Guarantee lines now, or the status fails and names the acceptance. The check reads the note and its hash alone: it reads no field and no card's Status, which the workflow's token cannot read. An item past Ready with no
// acceptance fails it too, until its building team accepts it. The merge stays a person's act. The DoR field is retired (`moving-an-item.md`); the move-over records an acceptance for each item that had one.
// The decision is a pure function of reads; the gh edge sits at the bottom, and a run is a function of injected readers and gh, so the suite holds no GitHub call.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXEMPT_HEAD_PREFIXES } from './pr-names-issue.mjs';
import { hashStands, itemHash } from './item-hash.mjs';

export const CONTEXT = 'ready-check';
export const DESCRIPTION_MAX = 140; // GitHub keeps 140 characters of a status description.

// The kinds that carry a DoR field (`project-management.md`: Tasks, Bugs and Features, a Sub-Feature read as a Feature). Any other kind, a Spike, Decision Request, gap or Incident, has no readiness check to pass.
export const CHECKED_TYPES = ["Task", "Bug", "Feature", "Sub-Feature"];

// A gap issue is typed Task but is no unit of work to be readied: it is marked by the label `gap` (`gaps.md`), its plan closes it, and its card reads Done with no readiness record. It passes.
export const GAP_LABEL = "gap";

// acceptanceOf(notes) — the newest `## Build: accepted` of an item's notes, by time: { hash, at }, or null. The hash is the twelve lower-case hex characters of its `Hash:` line, anything after them on the line ignored.
// A note under another heading, a newer one of another kind included (a review, a question), is not read: the acceptance stands through them, and an edit voids it through its hash.
export function acceptanceOf(notes) {
  const found = (notes ?? []).filter((n) => /^## Build: accepted(?!\w)/.test(n?.body ?? '')).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
  return found ? { hash: /^Hash: ([0-9a-f]{12})/m.exec(found.body)?.[1] ?? null, at: found.at } : null;
}

// verdictOf(issue) → { ok, why }: `issue` is { ref, type, labels, body, notes, moreNotes }; `type` the issue type's name, `notes` its comments as { body, at }, `moreNotes` true when it has more comments than were read.
// A kind that carries no readiness note passes; a type that could not be read is no (whitelisting-only); a gap passes. Whitelisting-only: an item passes only when its newest acceptance is found at its present hash; no note,
// a note with no hash, a hash that no longer matches, or notes that could not be read are each no.
export function verdictOf({ ref, type, labels, body, notes, moreNotes }) {
  if (type === null || type === undefined) return { ok: false, why: `${ref}: its type could not be read` };
  if (!CHECKED_TYPES.includes(type)) return { ok: true };
  if ((labels ?? []).includes(GAP_LABEL)) return { ok: true };
  if (!Array.isArray(notes)) return { ok: false, why: `${ref}: its notes could not be read` };
  const accepted = acceptanceOf(notes);
  if (!accepted) return { ok: false, why: moreNotes ? `${ref}: no acceptance among the notes read; it has more than were read` : `${ref}: its building team has not accepted it` };
  if (accepted.hash === null) return { ok: false, why: `${ref}: its newest acceptance carries no hash` };
  const present = itemHash(body);
  if (!hashStands(accepted.hash, body)) return { ok: false, why: `${ref}: its acceptance is at ${accepted.hash}, its lines are now ${present}` };
  return { ok: true };
}

const cut = (text) => (text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`);

// evaluate({ issues, headRef }) → { state, description }: the issues the pull request names (read from GitHub's own link, never from text). A pull request from a head the rule exempts, or one that
// names no issue (the check `pr-names-issue` owns that), is no business of this check, and passes.
export function evaluate({ issues, headRef }) {
  if (EXEMPT_HEAD_PREFIXES.some((p) => String(headRef ?? '').startsWith(p))) return { state: 'success', description: 'A release or automated pull request delivers no item' };
  if (!issues || issues.length === 0) return { state: 'success', description: 'Names no issue: the item check is pr-names-issue' };
  const failing = issues.map(verdictOf).filter((v) => !v.ok);
  if (failing.length === 0) return { state: 'success', description: 'Every item it names is accepted by its building team at its present hash' };
  return { state: 'failure', description: cut(`${failing.map((f) => f.why).join('; ')}: needs ## Build: accepted`) };
}

const QUERY = `query($owner:String!,$name:String!,$n:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$n){ headRefOid headRefName
  closingIssuesReferences(first:20){ nodes{ number body repository{ nameWithOwner } issueType{ name } labels(first:30){ nodes{ name } }
    comments(last:100){ totalCount nodes{ createdAt body } } } } } } }`;

export function ghReaders({ repo, number, gh = ghExec }) {
  return {
    pull() {
      const [owner, name] = repo.split('/');
      const p = JSON.parse(gh(['api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${number}`])).data.repository.pullRequest;
      return { headSha: p.headRefOid, headRef: p.headRefName, issues: p.closingIssuesReferences.nodes.map((n) => ({ ref: `${n.repository.nameWithOwner}#${n.number}`, type: n.issueType?.name ?? null, labels: (n.labels?.nodes ?? []).map((l) => l.name), body: n.body ?? '', notes: (n.comments?.nodes ?? []).map((c) => ({ body: c.body, at: c.createdAt })), moreNotes: (n.comments?.totalCount ?? 0) > (n.comments?.nodes ?? []).length })) };
    },
  };
}

export async function run({ repo, number, readers = ghReaders({ repo, number }), gh = ghExec }) {
  const pull = await readers.pull();
  const { state, description } = evaluate({ issues: pull.issues, headRef: pull.headRef });
  gh(['api', '-X', 'POST', `repos/${repo}/statuses/${pull.headSha}`, '-f', `state=${state}`, '-f', `context=${CONTEXT}`, '-f', `description=${description}`, '-f', `target_url=https://github.com/${repo}/pull/${number}`]);
  return { state, description };
}

const ghExec = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }).trim();

async function main() {
  const { REPO, PR_NUMBER } = process.env;
  if (!PR_NUMBER) throw new Error('PR_NUMBER is not set: the caller passes the pull request this run evaluates');
  const r = await run({ repo: REPO, number: Number(PR_NUMBER) });
  console.log(`${r.state}: ${r.description}`);
}

// `file://${process.argv[1]}` never matches on Windows; compare as paths.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
