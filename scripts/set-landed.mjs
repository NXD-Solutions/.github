// A pull request merged into a feature branch (`feature/…`, `bug/…`) or a landing branch (`landed/<name>`) settles each issue it closes, in its own repository (NXD-Solutions/dna#2004, #2260):
// a Task, a Bug or a sub-Feature is closed and its card set to Done on every project the card is on; a top-level Feature, or an issue of another kind, is set to Landed and left open.
// An issue of any of these kinds with a sub-issue still open is left as it is: an open sub-issue keeps its parent open, whatever the kind of the sub-issue. When a closed issue was the last open one beneath its top-level Feature, that Feature is set to Landed.
// Only the Status field is written. A card already Done is left as it is, so is a Landed one where Landed is the target, and so is a card on a project with no such option (Critical, Priority).
// A run is a function of the workflow's environment and an injected gql and close; the gh edge sits at the bottom.
// Env: CLOSE_TOKEN (the workflow's own token: reads and closes issues of this repository, holds no secret), GH_TOKEN (optional: writes the organisation's projects), PR_MERGED, PR_BASE, PR_BODY, PR_REPO (owner/repo).
// An organisation's secrets do not reach a private repository on the Free plan (observed on NXD-Solutions/test-board, NXD-Solutions/dna#2260), so a repository may have no project token. Without one the issue is closed
// and its card left to the project's own "Item closed" automation, and a top-level Feature's Landed to the hub; each skipped card write is a warning and a job-summary line, never a silent pass. A run that closed
// nothing and wrote nothing for want of the token fails.
// GAP: Unplaced: https://github.com/NXD-Solutions/.github/issues/437
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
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

// What an issue is and what lies beneath and above it: read with the workflow's own token, no project scope needed.
const ISSUE_BASE = 'number state issueType{ name } subIssuesSummary{ total completed } parent{ number repository{ nameWithOwner } issueType{ name } parent{ issueType{ name } } subIssues(first:100){ nodes{ number state } } }';
const ISSUE_CARDS = 'projectItems(first:50){ nodes{ id project{ id number } status:fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } }';
// With a project token the cards are read too; without one the query holds no project field, which the workflow's own token may not read.
const issueQuery = (cards) => `query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ issue(number:$n){ ${ISSUE_BASE}${cards ? ` ${ISSUE_CARDS}` : ''} } } }`;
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

const fetchIssue = (ref, gql, cards = true) => { const [repo, num] = ref.split('#'); const [owner, name] = repo.split('/'); return gql(issueQuery(cards), { o: owner, r: name, n: Number(num) }).data.repository.issue; };

// Settles each issue. Returns the number of failures; an issue's failure never stops the others. `close(ref)` closes an issue of this repository.
// `opts.cards` false (no project token): no card is read or written; each card write that is owed instead goes to `opts.warn` and `opts.stats.owed`, and `opts.stats.settled` counts the issues closed or already closed.
export function land(refs, gql, log, err, close = () => { throw new Error('no way to close an issue was given'); }, opts = {}) {
  const { cards = true, warn = () => {}, stats = { settled: 0, owed: [] } } = opts;
  const owe = (line) => { stats.owed.push(line); warn(line); };
  let failed = 0;
  for (const ref of refs) {
    try {
      const issue = fetchIssue(ref, gql, cards);
      const kind = kindOf(issue);
      if (kind === 'other') {
        if (cards) setCards(issue, ref, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
        else owe(`${ref}: set ${STATUS_LANDED} is left to the hub (moveto: landed ${ref}): no project token reached this run`);
        continue;
      }
      const open = (issue.subIssuesSummary?.total ?? 0) - (issue.subIssuesSummary?.completed ?? 0);
      if (open > 0) { log(`${ref}: ${open} sub-issue(s) beneath it still open: left open and as it is`); continue; }
      if (issue.state === 'OPEN') { close(ref); log(`${ref}: closed`); } else log(`${ref}: already closed`);
      stats.settled++;
      if (cards) setCards(issue, ref, STATUS_DONE, new Set([STATUS_DONE]), gql, log);
      else owe(`${ref}: closed; its card is left to the project's own automation and the hub's sweep: no project token reached this run`);
      rollUp(issue, ref, gql, log, cards, owe);
    } catch (e) {
      err(`${ref}: ${e.message}`);
      failed++;
    }
  }
  return failed;
}

// When the issue just closed was the last open one beneath its top-level Feature (a Feature whose own parent is its Requirement, not a Feature; in this repository), that Feature is set Landed: the work of every issue beneath it sits on a branch.
// Without a project token that write is the hub's (`moveto: landed`), and is owed.
function rollUp(issue, ref, gql, log, cards, owe) {
  const parent = issue.parent;
  const repo = ref.split('#')[0];
  if (!parent || parent.issueType?.name !== 'Feature' || parent.parent?.issueType?.name === 'Feature' || parent.repository?.nameWithOwner?.toLowerCase() !== repo.toLowerCase()) return;
  const stillOpen = (parent.subIssues?.nodes ?? []).filter((n) => n.state === 'OPEN' && n.number !== issue.number);
  const parentRef = `${repo}#${parent.number}`;
  if (stillOpen.length) { log(`${parentRef}: ${stillOpen.length} sub-issue(s) still open: not set ${STATUS_LANDED}`); return; }
  if (!cards) { owe(`${parentRef}: its last sub-issue is closed, so it is to be set ${STATUS_LANDED}: left to the hub (moveto: landed ${parentRef}): no project token reached this run`); return; }
  setCards(fetchIssue(parentRef, gql), parentRef, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
}

// Returns the exit code. A run that cannot work (no token of any kind) fails visibly and makes no call, never a quiet pass. With only the workflow's own token the issues are closed and the cards owed are warned and summarised;
// a run that settled no issue and left a card owed fails, since it achieved nothing it was asked for.
export function run({ env, gql = (q, v) => realGql(q, v, env.GH_TOKEN || env.CLOSE_TOKEN), close = (ref) => realClose(ref, env.CLOSE_TOKEN), log = console.log, err = console.error, warn = (l) => console.log(`::warning title=Card left to the hub or the project::${l}`), summary = (l) => summaryLine(env, l) }) {
  if (!qualifies({ merged: env.PR_MERGED, base: env.PR_BASE })) { log('not a merge into a feature, bug or landing branch: nothing to move'); return 0; }
  const refs = closedIssues(env.PR_BODY, env.PR_REPO);
  if (!refs.length) { log('no issue of this repository named by a closing keyword: nothing to move'); return 0; }
  if (!env.GH_TOKEN && !env.CLOSE_TOKEN) { err("no token was given: neither one that writes the organisation's projects nor the workflow's own"); return 1; }
  const cards = Boolean(env.GH_TOKEN);
  const stats = { settled: 0, owed: [] };
  const failed = land(refs, gql, log, err, close, { cards, warn, stats });
  for (const line of stats.owed) summary(line);
  if (failed) return 1;
  if (!cards && stats.settled === 0 && stats.owed.length) { for (const line of stats.owed) err(line); return 1; }
  return 0;
}

// A line for the job's summary page, when the runner gives one.
function summaryLine(env, line) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `- ${line}
`);
}

// A string goes with -f and stays a string; only a number takes -F (a numeric-looking option id sent with -F is sent as a number and the write fails: dna#2013).
export const ghArgs = (query, vars = {}) => ['api', 'graphql', '-f', `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => [typeof v === 'number' ? '-F' : '-f', `${k}=${v}`])];

function realGql(query, vars, token) {
  return JSON.parse(execFileSync('gh', ghArgs(query, vars), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, GH_TOKEN: token } }));
}

// Closes an issue of this repository as completed, with the workflow's own token, which is scoped to this repository alone.
function realClose(ref, token) {
  if (!token) throw new Error('no token that closes issues was given');
  const [repo, num] = ref.split('#');
  execFileSync('gh', ['api', '-X', 'PATCH', `repos/${repo}/issues/${num}`, '-f', 'state=closed', '-f', 'state_reason=completed'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, GH_TOKEN: token } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(run({ env: process.env }));
