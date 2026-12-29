// A pull request merged into a feature branch (`feature/…`, `bug/…`) or a landing branch (`landed/<name>`) settles each issue it closes, in its own repository (NXD-Solutions/dna#2004, #2260):
// a Task, a Bug or a sub-Feature is closed and its card set to Done on every project the card is on; a top-level Feature, or an issue of another kind, is set to Landed and left open.
// An issue of any of these kinds with a sub-issue still open is left as it is: an open sub-issue keeps its parent open, whatever the kind of the sub-issue. When a closed issue was the last open one beneath its top-level Feature, that Feature is set to Landed.
// That is today's reading. A project whose README holds the line `**Done by:** promises` follows the rule text of NXD-Solutions/dna#2892 instead (`readingOf`, NXD-Solutions/.github#517): the Status of each Feature above the issue is
// set on each such project from the issues beneath it there, by the project scripts' own reading, run from the checkout (`follow`; without a key, or with no copy that knows it, it is the hub's sweep's), and a
// Task closes once no pull request of its own is open, whatever lies beneath it. The line is read live in each run; removing today's reading and the line is its own change, once every project has switched.
// Only the Status field is written. A card already Done is left as it is, so is a Landed one where Landed is the target, and so is a card on a project with no such option (Critical, Priority).
// A run is a function of the workflow's environment and an injected gql and close; the gh edge sits at the bottom.
// Env: CLOSE_TOKEN (the workflow's own token: reads and closes issues of this repository, holds no secret), GH_TOKEN (optional: writes the organisation's projects), PROJECT_SCRIPTS_ROOT (optional: a checkout holding the project scripts), PR_MERGED, PR_BASE, PR_HEAD_REF, PR_NUMBER, PR_BODY, PR_REPO (owner/repo).
// An organisation's secrets do not reach a private repository on the Free plan (observed on NXD-Solutions/test-board, NXD-Solutions/dna#2260), so a repository may have no project token. Without one the issue is closed
// and its card left to the project's own "Item closed" automation, and a top-level Feature's Landed to the hub; each skipped card write is a warning and a job-summary line, never a silent pass. Only an issue that could not be closed fails the run.
// GAP: Unplaced: https://github.com/NXD-Solutions/.github/issues/437
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const STATUS_LANDED = 'Landed';
export const STATUS_DONE = 'Done';
export const STATUS_PROGRESS = 'In progress';

// Only a merge qualifies, and only into a feature branch, a bug branch or `landed/<something>`: the event's own `merged` flag and the base, both, so a closed-unmerged pull request or a merge into any other base moves nothing.
export const qualifies = ({ merged, base }) => String(merged) === 'true' && /^(?:landed|feature|bug)\/.+/.test(String(base ?? ''));

// A candidate's merge into `main` restores the stage of each Feature above the leaves it closes (NXD-Solutions/dna#2432, the `.github` part: this repository's Task NXD-Solutions/.github#456):
// a Feature with an issue beneath it Landed or Done and another beneath it neither reads In progress. Only a merge of a `candidate/<name>` branch into `main` counts; a release or an automated pull request closes no Feature's leaf.
export const qualifiesCandidate = ({ merged, base, head }) => String(merged) === 'true' && String(base ?? '') === 'main' && /^candidate\/.+/.test(String(head ?? ''));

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
const ISSUE_BASE = 'number state issueType{ name } subIssuesSummary{ total completed } parent{ number repository{ nameWithOwner } issueType{ name } parent{ issueType{ name } parent{ issueType{ name } parent{ issueType{ name } parent{ issueType{ name } } } } } subIssues(first:100){ nodes{ number state } } }';
const BENEATH = 'subIssues(first:100){ nodes{ number state stateReason issueType{ name } labels(first:30){ nodes{ name } } } }';
const ISSUE_CARDS = 'projectItems(first:50){ nodes{ id project{ id number closed readme } status:fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } }';
// With a project token the cards are read too; without one the query holds no project field, which the workflow's own token may not read.
const issueQuery = (cards) => `query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ issue(number:$n){ ${ISSUE_BASE}${cards ? ` ${BENEATH} ${ISSUE_CARDS}` : ''} } } }`;
const STATUS = `query($p:ID!){ node(id:$p){ ... on ProjectV2{ field(name:"Status"){ ... on ProjectV2SingleSelectField{ id options{ id name } } } } } }`;
const SET = `mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){ updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){ projectV2Item{ id } } }`;

// What an issue is, from the board's own types: a Task or a Bug and a Sub-Feature are settled Done; anything else, a Feature included, is set Landed (NXD-Solutions/dna#2281).
export function kindOf(issue) {
  const type = issue?.issueType?.name;
  if (type === 'Task' || type === 'Bug') return 'leaf';
  // A Sub-Feature by its type; until an older nested Feature is retyped (it changes type when next touched, NXD-Solutions/dna#2263), a Feature under a Feature or a Sub-Feature by its parent edge.
  if (type === 'Sub-Feature') return 'sub-feature';
  if (type === 'Feature' && ['Feature', 'Sub-Feature'].includes(issue?.parent?.issueType?.name)) return 'sub-feature';
  return 'other';
}

// Which reading of done an item's cards follow (NXD-Solutions/.github#517): a project whose README holds the literal line `**Done by:** promises` follows the rule text of NXD-Solutions/dna#2892, every other project today's.
// The line is read live in each run, so every repository changes at the moment the line does. A closed project decides nothing, and an item on no open project follows today's reading.
export const TODAY = 'today';
export const PROMISES = 'promises';
const SWITCH = /^[ \t]*\*\*Done by:\*\*[ \t]*promises[ \t]*\r?$/m;

// readingOf(issue, ref) → { reading, on, off }: `reading` is TODAY, PROMISES, or null when the open projects the item is on differ; `on` and `off` are their numbers. A project or README that did not come back is
// a failed read and throws: it is never taken for a project without the line, whose README GitHub gives as null or as text.
export function readingOf(issue, ref) {
  const on = []; const off = [];
  for (const { project } of issue?.projectItems?.nodes ?? []) {
    if (!project || project.readme === undefined || project.closed === undefined) throw new Error(`the switch of project ${project?.number ?? '(unnamed)'} could not be read: ${ref} is left as it is`);
    if (project.closed) continue;
    (SWITCH.test(project.readme ?? '') ? on : off).push(project.number);
  }
  return { reading: on.length && off.length ? null : on.length ? PROMISES : TODAY, on, off };
}

// readFromIssues(issue) — a Feature or Sub-Feature with a Task, Bug or Sub-Feature beneath it that is not rejected: by promises its Status is read from those issues (NXD-Solutions/dna#2897), never set here. A Spike, a
// Decision Request or a gap beneath it changes nothing. A nested Feature counts as the Sub-Feature it is read as.
const WORKED = ['Task', 'Bug', 'Sub-Feature', 'Feature'];
const rejected = (s) => s.state === 'CLOSED' && ['NOT_PLANNED', 'DUPLICATE'].includes(s.stateReason);
const readFromIssues = (issue) => FEATURE_TYPES.includes(issue?.issueType?.name) && (issue.subIssues?.nodes ?? []).some((s) => WORKED.includes(s.issueType?.name) && !rejected(s) && !(s.labels?.nodes ?? []).some((l) => l.name === 'gap'));

// featureAbove(issue) — a Feature or Sub-Feature is among the items above it, at any of the five levels the query reads.
const featureAbove = (issue) => { for (let p = issue.parent; p; p = p.parent) if (FEATURE_TYPES.includes(p.issueType?.name)) return true; return false; };

export const differsNote = ({ on, off }, { pr, repo }) => [
  `**From session:** set-landed workflow (${repo})`,
  '',
  `Pull request ${repo}#${pr} merged, and this item was left as it is: open, its cards unchanged. It is on projects that read done differently: ${on.map((n) => `#${n}`).join(', ')} by promises, ${off.map((n) => `#${n}`).join(', ')} by today's rules.`,
  '',
  '**Next step:** take the item off one of them, then close it or move it, the team building it',
].join('\n');

// carriesOnward(body, ref, parentRef) — a pull request that names the issue only to bring finished work further: it closes the issue's Feature too, or delivers an increment of one. It is no part of the issue's own work.
const carriesOnward = (body, parentRef, repo) => /^\s*\*\*Increment:\*\*/m.test(body ?? '') || (parentRef !== null && closedIssues(body, repo).some((r) => r.toLowerCase() === parentRef.toLowerCase()));

// stillInWork(issue, ref, pulls) — the open pull requests of this repository that close the issue by a closing keyword, by number: while one is open the issue's work is not all merged.
function stillInWork(issue, ref, pulls) {
  const repo = ref.split('#')[0];
  const parentRef = issue.parent ? `${issue.parent.repository.nameWithOwner}#${issue.parent.number}` : null;
  return pulls(ref).filter((p) => p.state === 'open' && closedIssues(p.body, repo).some((r) => r.toLowerCase() === ref.toLowerCase()) && !carriesOnward(p.body, parentRef, repo)).map((p) => `#${p.number}`);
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
// `opts.cards` false (no project token): no card is read or written; each card write that is owed instead goes to `opts.warn` and `opts.stats.owed`.
export function land(refs, gql, log, err, close = () => { throw new Error('no way to close an issue was given'); }, opts = {}) {
  const { cards = true, warn = () => {}, stats = { owed: [] }, pulls = () => [], comment = () => {}, follow = () => true, pr = '?', repo = '?' } = opts;
  const owe = (line) => { stats.owed.push(line); warn(line); };
  const changed = new Set(); // the items the Features above are read again for, once every issue of the merge is settled
  let failed = 0;
  for (const ref of refs) {
    try {
      const issue = fetchIssue(ref, gql, cards);
      const kind = kindOf(issue);
      // With no project key the switch cannot be read, so an issue is closed only when both readings close it (NXD-Solutions/.github#517).
      const found = cards ? readingOf(issue, ref) : null;
      if (found && !found.reading) { comment(ref, differsNote(found, { pr, repo })); warn(`${ref}: on projects whose switches differ (${[...found.on, ...found.off].join(', ')}): left open, its cards as they are`); continue; }
      const promises = found?.reading === PROMISES;
      if (kind === 'other') {
        if (promises && readFromIssues(issue)) changed.add(ref);
        else if (cards) setCards(issue, ref, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
        else owe(`${ref}: set ${STATUS_LANDED} is left to the hub (moveto: landed ${ref}): no project token reached this run`);
        continue;
      }
      const open = (issue.subIssuesSummary?.total ?? 0) - (issue.subIssuesSummary?.completed ?? 0);
      if (open > 0 && !promises) {
        const why = `${ref}: ${open} sub-issue(s) beneath it still open: left open and as it is`;
        if (cards) log(why); else owe(`${why}, for the hub: no project token reached this run`);
        continue;
      }
      // An item with no Feature above it has nobody to bring its landed work to `main`, so by promises it stays open until its work is there (NXD-Solutions/dna#2882);
      // its card reads Landed once its work is all merged (NXD-Solutions/.github#519), and one with work beneath it has its Status read from that work.
      if (issue.state === 'OPEN' && (promises || !cards) && !featureAbove(issue)) {
        const why = `${ref}: no Feature is above it, so it stays open until its work is on main${promises ? '' : ' where its project reads done by promises'}: left open`;
        if (!promises) { owe(`${why}, its card to be set ${STATUS_LANDED} once its work is all merged, for the hub: no project token reached this run`); continue; }
        log(why);
        if (readFromIssues(issue)) { changed.add(ref); continue; }
        const waiting = stillInWork(issue, ref, pulls);
        if (waiting.length) log(`${ref}: ${waiting.join(', ')} still open and closing it, so its work is not all merged: its card is left as it is`);
        else setCards(issue, ref, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
        continue;
      }
      // By promises a Sub-Feature with any issue beneath it, open or closed and whatever its type, closes only by `moveto: done`, which reads its reviews (NXD-Solutions/.github#521): a merge never closes it.
      // One with nothing beneath it is worked itself and closes at its own merge, as before.
      if (kind === 'sub-feature' && (issue.subIssuesSummary?.total ?? 0) > 0 && (promises || !cards)) {
        const why = `${ref}: closes on a review confirming its Guarantees${promises ? '' : ' where its project reads done by promises'}, never on a merge alone: left open`;
        if (promises) log(why); else owe(`${why}, for the hub: no project token reached this run`);
        continue;
      }
      if (issue.state === 'OPEN' && (promises || !cards)) {
        const waiting = stillInWork(issue, ref, pulls);
        if (waiting.length) {
          const why = `${ref}: ${waiting.join(', ')} still open and closing it, so its work is not all merged: left open`;
          if (promises) log(why); else owe(`${why}, for the hub: no project token reached this run`);
          continue;
        }
      }
      if (issue.state === 'OPEN') { close(ref); log(`${ref}: closed`); } else log(`${ref}: already closed`);
      if (cards) setCards(issue, ref, STATUS_DONE, new Set([STATUS_DONE]), gql, log);
      else owe(`${ref}: closed; its card is left to the project's own automation and the hub's sweep: no project token reached this run`);
      if (promises) changed.add(ref);
      rollUp(issue, ref, gql, log, cards, owe, (r, body) => comment(r, body), { pr, repo });
    } catch (e) {
      err(`${ref}: ${e.message}`);
      failed++;
    }
  }
  return failed + followAll(changed, follow, owe, log, err);
}

// followAll(refs, follow, …) — has the Status of each Feature above an item, and the item's own when it is a Feature, read from the issues beneath it on each project done by promises. The reading is the project scripts'
// (NXD-Solutions/dna#2897), held once, there: `follow(ref)` runs it and answers false where the checkout holds no copy that knows it, and then it is left to the hub's sweep. Returns the number of failures.
function followAll(refs, follow, owe, log, err) {
  let failed = 0;
  for (const ref of refs) {
    try {
      if (follow(ref)) log(`${ref}: the Features above it read from the issues beneath them`);
      else owe(`${ref}: the Status of the Features above it is left to the hub's sweep: this repository holds no project script that reads it`);
    } catch (e) {
      err(`${ref}: the Status of the Features above it was not set: ${e.message}`);
      failed++;
    }
  }
  return failed;
}

// When the issue just closed was the last open one beneath its top-level Feature (a Feature whose own parent is its Requirement, not a Feature; in this repository), that Feature is set Landed: the work of every issue beneath it sits on a branch.
// Without a project token that write is the hub's (`moveto: landed`), and is owed.
function rollUp(issue, ref, gql, log, cards, owe, comment, where) {
  const parent = issue.parent;
  const repo = ref.split('#')[0];
  if (!parent || parent.issueType?.name !== 'Feature' || kindOf(parent) !== 'other' || parent.repository?.nameWithOwner?.toLowerCase() !== repo.toLowerCase()) return;
  const stillOpen = (parent.subIssues?.nodes ?? []).filter((n) => n.state === 'OPEN' && n.number !== issue.number);
  const parentRef = `${repo}#${parent.number}`;
  if (stillOpen.length) { log(`${parentRef}: ${stillOpen.length} sub-issue(s) still open: not set ${STATUS_LANDED}`); return; }
  if (!cards) { owe(`${parentRef}: its last sub-issue is closed, so it is to be set ${STATUS_LANDED}: left to the hub (moveto: landed ${parentRef}): no project token reached this run`); return; }
  const feature = fetchIssue(parentRef, gql);
  const found = readingOf(feature, parentRef);
  if (!found.reading) { comment(parentRef, differsNote(found, where)); return; }
  if (found.reading === PROMISES && readFromIssues(feature)) return; // by promises it is read from its issues (`followAll`)
  setCards(feature, parentRef, STATUS_LANDED, new Set([STATUS_LANDED, STATUS_DONE]), gql, log);
}

// The Feature (or Sub-Feature) above a leaf, read whole: its own cards, and each issue beneath it with its state, repository and cards (`opts.cards` false reads no card: the workflow's own token may not).
const STATUS_ONLY = 'projectItems(first:50){ nodes{ project{ number } status:fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } }';
const featureQuery = (cards) => `query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ issue(number:$n){ number state issueType{ name } parent{ number repository{ nameWithOwner } issueType{ name } } subIssues(first:100){ nodes{ number state stateReason issueType{ name } labels(first:30){ nodes{ name } } repository{ nameWithOwner } ${cards ? STATUS_ONLY : ''} } } ${cards ? ISSUE_CARDS : ''} } } }`;
const fetchFeature = (ref, gql, cards) => { const [repo, num] = ref.split('#'); const [owner, name] = repo.split('/'); return gql(featureQuery(cards), { o: owner, r: name, n: Number(num) }).data.repository.issue; };

const RESTORED_FROM = ['Backlog', 'Ready', 'In review', STATUS_LANDED];
const FEATURE_TYPES = ['Feature', 'Sub-Feature'];

// decideStage(feature) — { move: false } or { move: true, from, landed, open }: an open Feature or Sub-Feature with a card reading Backlog, Ready, In review or Landed, an issue beneath it Landed or Done by a card and another beneath it
// neither (open by its state) must read In progress (NXD-Solutions/dna#2432). A Feature whose own issue is closed, or already In progress, is left as it is.
export function decideStage(feature) {
  if (!FEATURE_TYPES.includes(feature?.issueType?.name) || feature.state !== 'OPEN') return { move: false };
  const from = [...new Set((feature.projectItems?.nodes ?? []).map((c) => c.status?.name).filter((s) => RESTORED_FROM.includes(s)))];
  if (!from.length) return { move: false };
  const subs = feature.subIssues?.nodes ?? [];
  const settled = (s) => (s.projectItems?.nodes ?? []).some((c) => [STATUS_LANDED, STATUS_DONE].includes(c.status?.name));
  const at = (s) => `${s.repository?.nameWithOwner ?? ''}#${s.number}`;
  const landed = subs.filter(settled).map(at);
  const open = subs.filter((s) => !settled(s) && s.state === 'OPEN').map(at);
  return landed.length && open.length ? { move: true, from, landed, open } : { move: false };
}

// Sets one issue's cards that read one of `from` to `target`, on every project they are on; a card reading anything else is left as it is. A failure throws to the caller.
function setCardsFrom(issue, ref, target, from, gql, log) {
  for (const c of issue?.projectItems?.nodes ?? []) {
    const now = c.status?.name;
    if (!from.includes(now)) { log(`${ref}: card on project ${c.project.number} reads ${now ?? 'nothing'}: left as it is`); continue; }
    const field = gql(STATUS, { p: c.project.id }).data.node.field;
    const option = field?.options.find((o) => o.name === target);
    if (!option) { log(`${ref}: project ${c.project.number} has no Status ${target}: left as it is`); continue; }
    gql(SET, { p: c.project.id, i: c.id, f: field.id, o: option.id });
    log(`${ref}: card on project ${c.project.number} set to ${target}`);
  }
}

export const stageNote = ({ from, landed, open }, { pr, repo }) => [
  `## Move: ${STATUS_PROGRESS}`,
  `**From session:** set-landed workflow (${repo})`,
  `**Moved:** ${from.join(', ')} → ${STATUS_PROGRESS}`,
  `**Cause:** candidate pull request ${repo}#${pr} merged into \`main\`. ${open.join(', ')} beneath it ${open.length === 1 ? 'is' : 'are'} neither Landed nor Done while ${landed.join(', ')} ${landed.length === 1 ? 'is' : 'are'}.`,
].join('\n');

// A candidate's merge into `main` closes leaves; each Feature above one reads In progress when the state above holds (NXD-Solutions/dna#2432). Walks up from each leaf through Features and Sub-Features, each once.
// Without a project token no card is read, so the check is the hub's, and owed. Returns the number of failures; a Feature's failure never stops the others. `opts.comment(ref, body)` posts the note.
export function restoreStages(refs, gql, log, err, comment, opts = {}) {
  const { cards = true, warn = () => {}, stats = { owed: [] }, follow = () => true, pr = '?', repo = '?' } = opts;
  const owe = (line) => { stats.owed.push(line); warn(line); };
  const seen = new Set();
  const changed = new Set();
  let failed = 0;
  for (const leaf of refs) {
    let current = leaf;
    for (let depth = 0; depth < 4; depth++) {
      try {
        const parent = fetchFeature(current, gql, false)?.parent;
        if (!parent || !FEATURE_TYPES.includes(parent.issueType?.name)) break;
        const parentRef = `${parent.repository.nameWithOwner}#${parent.number}`;
        current = parentRef;
        if (seen.has(parentRef.toLowerCase())) continue;
        seen.add(parentRef.toLowerCase());
        if (!cards) { owe(`${parentRef}: a candidate carrying ${leaf} merged, so its stage is to be checked against its work: left to the hub: no project token reached this run`); continue; }
        const feature = fetchFeature(parentRef, gql, true);
        const found = readingOf(feature, parentRef);
        if (!found.reading) { comment(parentRef, differsNote(found, { pr, repo })); warn(`${parentRef}: on projects whose switches differ: its cards are left as they are`); continue; }
        if (found.reading === PROMISES && readFromIssues(feature)) { changed.add(parentRef); continue; }
        const decision = decideStage(feature);
        if (!decision.move) { log(`${parentRef}: left as it is`); continue; }
        setCardsFrom(feature, parentRef, STATUS_PROGRESS, RESTORED_FROM, gql, log);
        comment(parentRef, stageNote(decision, { pr, repo }));
        log(`${parentRef}: ${decision.from.join(', ')} → ${STATUS_PROGRESS}, noted`);
      } catch (e) {
        err(`${current}: ${e.message}`);
        failed++;
        break;
      }
    }
  }
  return failed + followAll(changed, follow, owe, log, err);
}

// Returns the exit code. A run that cannot work (no token of any kind) fails visibly and makes no call, never a quiet pass. With only the workflow's own token the issues are closed and the cards owed are warned and summarised, and the run is green; only an issue that could not be closed fails it.
export function run({ env, follow = (ref) => realFollow(ref, env), gql = (q, v) => realGql(q, v, env.GH_TOKEN || env.CLOSE_TOKEN), close = (ref) => realClose(ref, env.CLOSE_TOKEN), comment = (ref, body) => realComment(ref, body, env.GH_TOKEN), pulls = (ref) => realPulls(ref, env.CLOSE_TOKEN || env.GH_TOKEN), log = console.log, err = console.error, warn = (l) => console.log(`::warning title=Card left to the hub or the project::${l}`), summary = (l) => summaryLine(env, l) }) {
  const candidate = qualifiesCandidate({ merged: env.PR_MERGED, base: env.PR_BASE, head: env.PR_HEAD_REF });
  if (!candidate && !qualifies({ merged: env.PR_MERGED, base: env.PR_BASE })) { log('not a merge into a feature, bug or landing branch, nor a candidate into main: nothing to move'); return 0; }
  const refs = closedIssues(env.PR_BODY, env.PR_REPO);
  if (!refs.length) { log('no issue of this repository named by a closing keyword: nothing to move'); return 0; }
  if (!env.GH_TOKEN && !env.CLOSE_TOKEN) { err("no token was given: neither one that writes the organisation's projects nor the workflow's own"); return 1; }
  const cards = Boolean(env.GH_TOKEN);
  const stats = { owed: [] };
  const failed = candidate
    ? restoreStages(refs, gql, log, err, comment, { cards, warn, stats, follow, pr: env.PR_NUMBER, repo: env.PR_REPO })
    : land(refs, gql, log, err, close, { cards, warn, stats, pulls, comment, follow, pr: env.PR_NUMBER, repo: env.PR_REPO });
  for (const line of stats.owed) summary(line);
  return failed ? 1 : 0;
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

// The pull requests that mention an issue, as { number, state, body }, from the issue's own timeline: the workflow's own token may read issues and not pull requests, and the timeline is the one place it is shown them
// (observed 2026-12-28 on NXD-Solutions/framework: the pull request list answers 403, the timeline gives each one's state and text). A pull request linked by hand with no closing keyword in its text is not among them.
function realPulls(ref, token) {
  const [repo, num] = ref.split('#');
  const out = execFileSync('gh', ['api', '--paginate', `repos/${repo}/issues/${num}/timeline?per_page=100`, '--jq', '.[] | select(.event == "cross-referenced" and .source.issue.pull_request != null) | {number: .source.issue.number, state: .source.issue.state, body: .source.issue.body, repo: .source.issue.repository.full_name}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GH_TOKEN: token } });
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((p) => !p.repo || p.repo.toLowerCase() === repo.toLowerCase());
}

// Posts a comment on an issue, with the project token: a Feature may sit in another repository than the pull request's, which the workflow's own token cannot write.
function realComment(ref, body, token) {
  if (!token) throw new Error('no token that comments was given');
  const [repo, num] = ref.split('#');
  execFileSync('gh', ['api', '-X', 'POST', `repos/${repo}/issues/${num}/comments`, '-f', `body=${body}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, GH_TOKEN: token } });
}

// The project scripts' own reading, from the checkout of the merge's repository at its default branch (PROJECT_SCRIPTS_ROOT). False where the copy is missing, or is one from before the switch, which refuses the flag and
// writes nothing (exit 2); a read or a write that failed throws.
const FOLLOW = '.claude/scripts/rules/project-management-core/project-management.md/stage-follows-work.mjs';
export const followArgs = (ref, env) => [`${env.PROJECT_SCRIPTS_ROOT}/${FOLLOW}`, ref.split('/')[0], '--config', `${env.PROJECT_SCRIPTS_ROOT}/.claude/rules/nxd-practices/org.config.md`, '--session', `set-landed workflow (${env.PR_REPO})`,
  '--cause', `pull request ${env.PR_REPO}#${env.PR_NUMBER} merged`, '--only-promises', '--', ref];
export function realFollow(ref, env, spawn = spawnSync) {
  if (!env.PROJECT_SCRIPTS_ROOT || !existsSync(`${env.PROJECT_SCRIPTS_ROOT}/${FOLLOW}`)) return false;
  const r = spawn('node', followArgs(ref, env), { encoding: 'utf8', env: { ...process.env, GH_TOKEN: env.GH_TOKEN } });
  if (r.status === 0) { if (r.stdout?.trim()) console.log(r.stdout.trim()); return true; }
  if (r.status === 2) return false;
  throw new Error(String(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]);
}

// Closes an issue of this repository as completed, with the workflow's own token, which is scoped to this repository alone.
function realClose(ref, token) {
  if (!token) throw new Error('no token that closes issues was given');
  const [repo, num] = ref.split('#');
  execFileSync('gh', ['api', '-X', 'PATCH', `repos/${repo}/issues/${num}`, '-f', 'state=closed', '-f', 'state_reason=completed'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, GH_TOKEN: token } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(run({ env: process.env }));
