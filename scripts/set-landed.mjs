// A pull request merged into a feature branch (`feature/…`, `bug/…`) or a landing branch (`landed/<name>`) settles each issue it closes, in its own repository (NXD-Solutions/dna#2004, #2260):
// a Task, a Bug or a sub-Feature is closed and its card set to Done on every project the card is on; a top-level Feature, or an issue of another kind, is set to Landed and left open.
// An issue of any of these kinds with a sub-issue still open is left as it is: an open sub-issue keeps its parent open, whatever the kind of the sub-issue. When a closed issue was the last open one beneath its top-level Feature, that Feature is set to Landed.
// Only the Status field is written. A card already Done is left as it is, so is a Landed one where Landed is the target, and so is a card on a project with no such option (Critical, Priority).
// A run is a function of the workflow's environment and an injected gql and close; the gh edge sits at the bottom.
// Env: GH_TOKEN (writes the organisation's projects), CLOSE_TOKEN (closes issues of this repository), PR_MERGED, PR_BASE, PR_BODY, PR_REPO (owner/repo).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const STATUS_LANDED = 'Landed';
export const STATUS_DONE = 'Done';

// Only a merge qualifies, and only into a feature branch, a bug branch or `landed/<something>`: the event's own `merged` flag and the base, both, so a closed-unmerged pull request or a merge into any other base moves nothing.
export const qualifies = ({ merged, base }) => String(merged) === 'true' && /^(?:landed|feature|bug)\/.+/.test(String(base ?? ''));

// Issues a body closes in the pull request's own repository, as `owner/repo#n`: Closes/Fixes/Resolves, bare or qualified, once each. A reference to another repository is ignored.
export function closedIssues(body, repo) {
  const found = new Set();
  const re = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+((?:[\w.-]+\/[\w.-]+)?#\d+)/gi;
  for (const m of String(body ?? '').matchAll(re)) {
    const [r, n] = m[1].split('#');
    if (r && r.toLowerCase() !== String(repo).toLowerCase()) continue;
    found.add(`${repo}#${n}`);
  }
  return [...found];
}

const ISSUE = `query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ issue(number:$n){ number state issueType{ name } subIssuesSummary{ total completed } parent{ number repository{ nameWithOwner } issueType{ name } parent{ issueType{ name } } subIssues(first:100){ nodes{ number state } } } projectItems(first:50){ nodes{ id project{ id number } status:fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } } } } }`;
const STATUS = `query($p:ID!){ node(id:$p){ ... on ProjectV2{ field(name:"Status"){ ... on ProjectV2SingleSelectField{ id options{ id name } } } } } }`;
const SET = `mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){ updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){ projectV2Item{ id } } }`;

// What an issue is, from the board's own types: a Task or a Bug and a sub-Feature (a Feature whose parent is a Feature) are settled Done; anything else, a top-level Feature included, is set Landed.
export function kindOf(issue) {
  const type = issue?.issueType?.name;
  if (type === 'Task' || type === 'Bug') return 'leaf';
  if (type === 'Feature' && issue?.parent?.issueType?.name === 'Feature') return 'sub-feature';
  return 'other';
}

// Sets one issue's cards, on every project they are on, to `target`; a card already in `past` is left as it is. A failure throws to the caller.
function setCards(issue, ref, target, past, gql, log) {
  const cards = issue?.projectItems?.nodes ?? [];
  if (!cards.length) { log(`${ref}: no card on any project`); return; }
  for (const c of cards) {
    const now = c.status?.name;
    if (past.has(now)) { log(`${ref}: card on project ${c.project.number} is already ${now}: left as it is`); continue; }
    const field = gql(STATUS, { p: c.project.id }).data.node.field;
    const option = field?.options.find((o) => o.name === target);
    if (!option) { log(`${ref}: project ${c.project.number} has no Status ${target}: left as it is`); continue; }
    gql(SET, { p: c.project.id, i: c.id, f: field.id, o: option.id });
    log(`${ref}: card on project ${c.project.number} set to ${target}`);
  }
}

const fetchIssue = (ref, gql) => { const [repo, num] = ref.split('#'); const [owner, name] = repo.split('/'); return gql(ISSUE, { o: owner, r: name, n: Number(num) }).data.repository.issue; };

// Settles each issue. Returns the number of failures; an issue's failure never stops the others. `close(ref)` closes an issue of this repository.
export function land(refs, gql, log, err, close = () => { throw new Error('no way to close an issue was given'); }) {
  let failed = 0;
  for (const ref of refs) {
    try {
      const issue = fetchIssue(ref, gql);
      const kind = kindOf(issue);
      if (kind === 'other') { setCards(issue, ref, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log); continue; }
      const open = (issue.subIssuesSummary?.total ?? 0) - (issue.subIssuesSummary?.completed ?? 0);
      if (open > 0) { log(`${ref}: ${open} sub-issue(s) beneath it still open: left open and as it is`); continue; }
      if (issue.state === 'OPEN') { close(ref); log(`${ref}: closed`); } else log(`${ref}: already closed`);
      setCards(issue, ref, STATUS_DONE, new Set([STATUS_DONE]), gql, log);
      rollUp(issue, ref, gql, log);
    } catch (e) {
      err(`${ref}: ${e.message}`);
      failed++;
    }
  }
  return failed;
}

// When the issue just closed was the last open one beneath its top-level Feature (a Feature whose own parent is its Requirement, not a Feature; in this repository), that Feature is set Landed: the work of every issue beneath it sits on a branch.
function rollUp(issue, ref, gql, log) {
  const parent = issue.parent;
  const repo = ref.split('#')[0];
  if (!parent || parent.issueType?.name !== 'Feature' || parent.parent?.issueType?.name === 'Feature' || parent.repository?.nameWithOwner?.toLowerCase() !== repo.toLowerCase()) return;
  const stillOpen = (parent.subIssues?.nodes ?? []).filter((n) => n.state === 'OPEN' && n.number !== issue.number);
  const parentRef = `${repo}#${parent.number}`;
  if (stillOpen.length) { log(`${parentRef}: ${stillOpen.length} sub-issue(s) still open: not set ${STATUS_LANDED}`); return; }
  setCards(fetchIssue(parentRef, gql), parentRef, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
}

// Returns the exit code. A run that cannot work (no token) fails visibly and makes no call, never a quiet pass.
export function run({ env, gql = realGql, close = (ref) => realClose(ref, env.CLOSE_TOKEN), log = console.log, err = console.error }) {
  if (!qualifies({ merged: env.PR_MERGED, base: env.PR_BASE })) { log('not a merge into a feature, bug or landing branch: nothing to move'); return 0; }
  const refs = closedIssues(env.PR_BODY, env.PR_REPO);
  if (!refs.length) { log('no issue of this repository named by a closing keyword: nothing to move'); return 0; }
  if (!env.GH_TOKEN) { err('no token that writes the organisation\'s projects was given'); return 1; }
  return land(refs, gql, log, err, close) ? 1 : 0;
}

// A string goes with -f and stays a string; only a number takes -F (a numeric-looking option id sent with -F is sent as a number and the write fails: dna#2013).
export const ghArgs = (query, vars = {}) => ['api', 'graphql', '-f', `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => [typeof v === 'number' ? '-F' : '-f', `${k}=${v}`])];

function realGql(query, vars) {
  return JSON.parse(execFileSync('gh', ghArgs(query, vars), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
}

// Closes an issue of this repository as completed, with the workflow's own token, which is scoped to this repository alone.
function realClose(ref, token) {
  if (!token) throw new Error('no token that closes issues was given');
  const [repo, num] = ref.split('#');
  execFileSync('gh', ['api', '-X', 'PATCH', `repos/${repo}/issues/${num}`, '-f', 'state=closed', '-f', 'state_reason=completed'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, GH_TOKEN: token } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(run({ env: process.env }));
