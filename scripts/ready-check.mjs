// Holds a pull request from merging while the item it names has not passed its readiness check (NXD-Solutions/.github#462, under NXD-Solutions/dna#2494): it sets one commit status,
// `ready-check`, on the pull request's head, draft or not, and does it again whenever a condition changes. The item's DoR field reads *Passed*, or the status fails and names the readiness check.
// An item past *Ready* whose field is empty was never checked at all (*not recorded*, `project-management.md`): the rule keeps its forward moves, so it passes. The merge stays a person's act.
// The decision is a pure function of reads; the gh edge sits at the bottom, and a run is a function of injected readers and gh, so the suite holds no GitHub call.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXEMPT_HEAD_PREFIXES } from './pr-names-issue.mjs';

export const CONTEXT = 'ready-check';
export const DESCRIPTION_MAX = 140; // GitHub keeps 140 characters of a status description.

// The kinds that carry a DoR field (`project-management.md`: Tasks, Bugs and Features, a Sub-Feature read as a Feature). Any other kind, a Spike, Decision Request, gap or Incident, has no readiness check to pass.
export const CHECKED_TYPES = ["Task", "Bug", "Feature", "Sub-Feature"];

// A gap issue is typed Task but is no unit of work to be readied: it is marked by the label `gap` (`gaps.md`), its plan closes it, and its card reads Done with no readiness record. It passes.
export const GAP_LABEL = "gap";

// The stages past *Ready*, where an empty field means *not recorded*, not *Not checked*.
export const PAST_READY = ['In progress', 'In review', 'Landed', 'Done'];

// verdictOf(issue) → { ok, why }: `issue` is { ref, type, dor, status }; `type` the issue type's name. A kind that carries no DoR field passes; a type that could not be read is no (whitelisting-only); `dor` the DoR field's value or null when it is empty, `status` the card's Status or null when none could be read.
// Whitelisting-only: an item passes when it is found Passed, or found past *Ready* with no record; a field or a Status that could not be read is no.
export function verdictOf({ ref, type, labels, dor, status }) {
  if (type === null || type === undefined) return { ok: false, why: `${ref}: its type could not be read` };
  if (!CHECKED_TYPES.includes(type)) return { ok: true };
  if ((labels ?? []).includes(GAP_LABEL)) return { ok: true };
  if (dor === 'Passed') return { ok: true };
  if (dor === 'Failed') return { ok: false, why: `${ref}: its readiness check failed` };
  if (dor === null || dor === undefined) {
    if (PAST_READY.includes(status)) return { ok: true };
    if (status === null || status === undefined) return { ok: false, why: `${ref}: no readiness check recorded, and its stage could not be read` };
    return { ok: false, why: `${ref}: no readiness check recorded` };
  }
  return { ok: false, why: `${ref}: its readiness check reads "${dor}", not Passed` };
}

const cut = (text) => (text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`);

// evaluate({ issues, headRef }) → { state, description }: the issues the pull request names (read from GitHub's own link, never from text). A pull request from a head the rule exempts, or one that
// names no issue (the check `pr-names-issue` owns that), is no business of this check, and passes.
export function evaluate({ issues, headRef }) {
  if (EXEMPT_HEAD_PREFIXES.some((p) => String(headRef ?? '').startsWith(p))) return { state: 'success', description: 'A release or automated pull request delivers no item' };
  if (!issues || issues.length === 0) return { state: 'success', description: 'Names no issue: the item check is pr-names-issue' };
  const failing = issues.map(verdictOf).filter((v) => !v.ok);
  if (failing.length === 0) return { state: 'success', description: 'Every item it names has passed its readiness check' };
  return { state: 'failure', description: cut(`${failing.map((f) => f.why).join('; ')}: run the readiness check (DoR) first`) };
}

const QUERY = `query($owner:String!,$name:String!,$n:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$n){ headRefOid headRefName
  closingIssuesReferences(first:20){ nodes{ number repository{ nameWithOwner } issueType{ name } labels(first:30){ nodes{ name } }
    issueFieldValues(first:20){ nodes{ ... on IssueFieldSingleSelectValue{ name field{ ... on IssueFieldSingleSelect{ name } } } } }
    projectItems(first:10){ nodes{ fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } } } } } } }`;

// The Status is read from the card the item sits on; an item on no card, or a card the token cannot read, has none.
export const statusOf = (node) => (node.projectItems?.nodes ?? []).map((i) => i.fieldValueByName?.name ?? null).find((s) => s) ?? null;
export const dorOf = (node) => (node.issueFieldValues?.nodes ?? []).find((v) => v?.field?.name === 'DoR')?.name ?? null;

export function ghReaders({ repo, number, gh = ghExec }) {
  return {
    pull() {
      const [owner, name] = repo.split('/');
      const p = JSON.parse(gh(['api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${number}`])).data.repository.pullRequest;
      return { headSha: p.headRefOid, headRef: p.headRefName, issues: p.closingIssuesReferences.nodes.map((n) => ({ ref: `${n.repository.nameWithOwner}#${n.number}`, type: n.issueType?.name ?? null, labels: (n.labels?.nodes ?? []).map((l) => l.name), dor: dorOf(n), status: statusOf(n) })) };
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
