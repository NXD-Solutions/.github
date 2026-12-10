// Admits or returns a pull request into a landing branch (NXD-Solutions/.github#419): it checks the delivery rule's conditions and sets one commit status, `landing-admission`, on the
// pull request's head, keeps one comment listing each condition that fails, and does it again whenever a condition changes. The merge itself stays a person's or the merge script's act.
// The decision is a pure function of reads; the gh edge sits at the bottom, and a run is a function of injected readers and gh, so the suite holds no GitHub call.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLinked, scanLinkedBranch } from './pr-names-issue.mjs';
import { affectedClusters, testedOf } from './clusters.mjs';
import { missingPasses } from './cluster-record.mjs';
import { graphAt, historyOf, recordsOn } from './cluster-read.mjs';
import { standsFailure, parseChecked, parseFindings, headingTargets, sectionDiff } from './review-stands.mjs';

// The one status context; NXD-Solutions/dna#1983's landing script reads exactly this name on the pull request's head. A change to it is a change to that script.
export const CONTEXT = 'landing-admission';

// The comment the job keeps opens with this, so it finds its own again and never touches a person's.
export const MARKER = '<!-- landing-admission -->';

// GitHub keeps 140 characters of a status description.
export const DESCRIPTION_MAX = 140;

export const CONDITIONS = Object.freeze({
  issue: 'it names its issue',
  checks: 'the required checks pass',
  approval: 'it has an approval from another session, at its head or at an earlier head it still stands across',
  clean: 'it is clean and not draft',
  // NXD-Solutions/.github#467: every cluster the move affects (into the default branch, every cluster) has a pass at its input key, recorded by the landing test among the pull request's commits.
  test: 'each cluster it affects has a pass at its input key',
  // A candidate's pull request into the default branch (`candidate/**` head): the tested commit, and main contained in it. The gate is read only in a repository that has not adopted the landing test.
  gate: 'its head carries the full test\'s landing-gate success',
  ahead: 'main is an ancestor of its head',
  // NXD-Solutions/dna#2378: a file the default branch removed after the landing branch was created stays removed.
  removed: 'it brings back no file the default branch removed after its landing branch was created',
});

// Which sort of pull request this is: one into a landing branch, a candidate's into the default branch, or neither (then this job does nothing and sets nothing).
export function kindOf({ baseRef, headRef, defaultBranch = 'main' }) {
  if (String(baseRef ?? '').startsWith('landed/')) return 'landing';
  if (baseRef === defaultBranch && String(headRef ?? '').startsWith('candidate/')) return 'candidate';
  return null;
}

const APPROVED = '## Review: approved';

// `**From session:** <name>`, a literal line of a pull request's body and of a review note.
export const sessionOf = (body) => /^\*\*From session:\*\*[ \t]*(.+?)[ \t]*$/m.exec(String(body ?? '').replace(/\r\n/g, '\n'))?.[1] ?? null;

export const isReviewNote = (comment) => String(comment?.body ?? '').trimStart().startsWith('## Review:');

// The latest review note of any answer: a comment that opens `## Review:`, the highest id. A later `changes requested` therefore decides over an earlier approval.
export function latestReviewNote(comments) {
  const notes = (comments ?? []).filter(isReviewNote);
  return notes.length === 0 ? null : notes.reduce((a, b) => (b.id > a.id ? b : a));
}

export const answerOf = (note) => /^## Review:[ \t]*(.*?)[ \t]*$/m.exec(String(note.body).trimStart().replace(/\r\n/g, '\n'))?.[1] ?? '';
export const headReviewedOf = (note) => /^\*\*Head reviewed:\*\*[ \t]*([0-9a-fA-F]+)[ \t]*$/m.exec(String(note.body).replace(/\r\n/g, '\n'))?.[1]?.toLowerCase() ?? null;

function approvalFailure({ notes, prBody, headSha, since }) {
  const note = latestReviewNote(notes);
  if (!note) return 'no review note on it yet';
  const answer = answerOf(note);
  if (answer.toLowerCase() !== 'approved') {
    return `its latest review note says "${answer || 'nothing'}", not the literal "${APPROVED}" (a note that says "approve" is returned until the reviewer adopts the literal)`;
  }
  const reviewed = headReviewedOf(note);
  if (reviewed === null) return `its latest review note has no "**Head reviewed:**" line: it must equal the head ${headSha}, in full`;
  const mine = sessionOf(prBody);
  if (mine === null) return 'the pull request names no "**From session:**", so the reviewer\'s independence cannot be read';
  const theirs = sessionOf(note.body);
  if (theirs === null || theirs === mine) return `its approval is from ${theirs === null ? 'no named session' : `the pull request's own session (${mine})`}: it must come from another session`;
  // An approval at an earlier head stands only by its note's own "**Checked:**" line (NXD-Solutions/.github#470); one at the head needs no read of what changed.
  if (reviewed !== String(headSha).toLowerCase()) {
    const failure = standsFailure({ note, notes, session: mine, sessionOf, since });
    return failure === null ? null : `its latest review note approves another commit (${reviewed.slice(0, 7)}), and it does not stand across the later changes: ${failure}`;
  }
  return null;
}

function checksFailure({ requiredChecks, checkRuns }) {
  if (!requiredChecks || requiredChecks.length === 0) return 'no required check is set for this repository (the variable LANDING_REQUIRED_CHECKS), and none set is never a pass';
  const notPassing = requiredChecks.filter((name) => {
    const runs = (checkRuns ?? []).filter((r) => r.name === name);
    return runs.length === 0 || !runs.every((r) => r.status === 'completed' && r.conclusion === 'success');
  });
  return notPassing.length === 0 ? null : `not passing on the head: ${notPassing.join(', ')}`;
}

// Clean is GitHub's own word (`clean`), with one exception this job's own doing: a pull request this job has returned carries this job's failed status and failed check, which
// GitHub reads as `unstable`, so a returned pull request could never read clean again, whatever was fixed (observed on the scratch repository). `unstable` therefore stays clean when
// nothing but this job's own context and check is not passing, and never when another check or status is.
const isOwn = (name) => String(name ?? '').startsWith(CONTEXT);
function cleanFailure({ draft, mergeState, mergeable, checkRuns, statuses }) {
  if (draft) return 'it is a draft';
  if (mergeable === false) return 'it has conflicts with its base';
  if (mergeState === 'clean') return null;
  if (mergeState === 'unstable') {
    const others = [
      ...(checkRuns ?? []).filter((r) => !isOwn(r.name)).filter((r) => !(r.status === 'completed' && ['success', 'skipped', 'neutral'].includes(r.conclusion))).map((r) => r.name),
      ...(statuses ?? []).filter((s) => !isOwn(s.context)).filter((s) => s.state !== 'success').map((s) => s.context),
    ];
    return others.length === 0 ? null : `its merge state is unstable: not passing besides this job's own: ${others.join(', ')}`;
  }
  return `its merge state is ${mergeState ?? 'unknown'}, not clean`;
}

// evaluate(read) → { admitted, failures: [{ condition, detail }] }, in the order the conditions are listed.
export function evaluate({ linkedIssues, requiredChecks, checkRuns, statuses = [], notes, prBody, headSha, draft, mergeState, mergeable = true, since, testFailure = null }) {
  const failures = [];
  const fail = (condition, detail) => detail && failures.push({ condition, detail });
  fail(CONDITIONS.issue, (linkedIssues ?? []).length === 0 ? 'no issue in its Development field' : null);
  fail(CONDITIONS.checks, checksFailure({ requiredChecks, checkRuns }));
  fail(CONDITIONS.approval, approvalFailure({ notes, prBody, headSha, since }));
  fail(CONDITIONS.test, testFailure);
  fail(CONDITIONS.clean, cleanFailure({ draft, mergeState, mergeable, checkRuns, statuses }));
  return { admitted: failures.length === 0, failures };
}

// `landing-gate` is trusted by its name: any writer with `statuses: write` can post it, so the check is only as strong as who may write statuses (the DNA's "trust the sessions" stands).
// A candidate is admitted when its head carries the full test's `landing-gate` success (the tested commit), the default branch is an ancestor of it (the compare says `ahead` or
// `identical`), and it is not a draft and is clean. It needs no approval at its head (it is reviewed through the reviews of what it carries) and is asked for no issue and no required
// checks: the first is the existing check every pull request has, the second reaches it through `clean`.
export function evaluateCandidate({ adopted = true, testFailure = null, statuses = [], comparison, checkRuns, draft, mergeState, mergeable = true, defaultBranch = 'main', kept = [], keptError = null }) {
  const failures = [];
  const fail = (condition, detail) => detail && failures.push({ condition, detail });
  // A repository that has not adopted the landing test (no `landing-test.yml` on its default branch) keeps the full test's `landing-gate` success as the candidate's condition; one that has, the clusters' passes.
  if (adopted) fail(CONDITIONS.test, testFailure);
  else {
    const gate = (statuses ?? []).find((s) => s.context === 'landing-gate');
    fail(CONDITIONS.gate, gate?.state === 'success' ? null : gate ? `landing-gate is ${gate.state} on its head, not success` : 'no landing-gate status on its head: the full test was not run on this commit');
  }
  fail(CONDITIONS.ahead, ['ahead', 'identical'].includes(comparison) ? null : `its head does not contain ${defaultBranch} (the compare says ${comparison ?? 'nothing'})`);
  fail(CONDITIONS.removed, keptError !== null ? `which files ${defaultBranch} removed could not be read (${keptError}), and a candidate is never admitted on a read that failed`
    : kept.length === 0 ? null : `it holds ${kept.join(', ')}, which ${defaultBranch} removed after its landing branch was created: restore ${kept.length === 1 ? 'it' : 'each'} on ${defaultBranch} first, by a pull request into ${defaultBranch} that adds ${kept.length === 1 ? 'it' : 'each'} (a file brought back on purpose goes through ${defaultBranch}), or take ${kept.length === 1 ? 'it' : 'each'} out of the landing branch`);
  fail(CONDITIONS.clean, cleanFailure({ draft, mergeState, mergeable, checkRuns, statuses }));
  return { admitted: failures.length === 0, failures };
}

// The files a candidate holds that the default branch removed since its landing branch was created: the paths `main` removed (or renamed away) between the commit the landing branch started from
// and the default branch's head, which the candidate's tree adds back against the default branch. A pure set intersection, sorted; the two lists are the reads below.
// GitHub's documented cap on the files a compare lists, with pagination.
export const FILES_CAP = 3000;

export const keptRemoved = ({ removed = [], added = [] }) => {
  const addedSet = new Set(added);
  return [...new Set(removed)].filter((path) => addedSet.has(path)).sort();
};

const cut = (text) => (text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`);

export function statusFor(result, { sha }) {
  const short = sha.slice(0, 7);
  if (result.admitted) return { state: 'success', description: cut(`Admitted at ${short}: every condition holds`) };
  const n = result.failures.length;
  return { state: 'failure', description: cut(`Returned at ${short}: ${n} condition${n === 1 ? '' : 's'}: ${result.failures.map((f) => f.condition).join('; ')}`) };
}

export function commentFor(result, { headSha }) {
  const short = headSha.slice(0, 7);
  const body = result.admitted
    ? `Admitted at \`${short}\`: every condition of the delivery rule holds.`
    : `Returned at \`${short}\`. ${result.failures.length} condition${result.failures.length === 1 ? '' : 's'} to fix:\n\n${result.failures.map((f) => `- **${f.condition}:** ${f.detail}`).join('\n')}`;
  return `${MARKER}\n## Landing admission\n\n${body}\n\n_Evaluated again when a condition changes: a review note, a finished check, a push, a change of state._`;
}

// The one comment: none yet is created, a marked one is updated by its id (or left, when unchanged), a person's comment is never touched.
export function planComment(comments, body) {
  const mine = (comments ?? []).find((c) => String(c.body ?? '').startsWith(MARKER));
  if (!mine) return { action: 'create' };
  return mine.body === body ? { action: 'none' } : { action: 'update', id: mine.id };
}

const ghJson = (gh, args) => JSON.parse(gh(args) || 'null');
const lines = (text) => String(text).split('\n').filter(Boolean).map((l) => JSON.parse(l));

// The reads the production run makes, over gh; a test injects its own. The merge state is computed by GitHub lazily, so `unknown` is read again a few times.
export function ghReaders({ repo, number, gh = ghExec, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return {
    async pull() {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const p = ghJson(gh, ['api', `repos/${repo}/pulls/${number}`]);
        if (p.mergeable_state !== 'unknown' || attempt === 5) return { headSha: p.head.sha, baseRef: p.base.ref, headRef: p.head.ref, draft: p.draft, mergeState: p.mergeable_state, mergeable: p.mergeable, body: p.body ?? '', mergeSha: p.merge_commit_sha ?? null };
        await sleep(3000);
      }
      return undefined;
    },
    notes: () => lines(gh(['api', '--paginate', `repos/${repo}/issues/${number}/comments`, '--jq', '.[]|{id,body}|tojson'])),
    comments: () => lines(gh(['api', '--paginate', `repos/${repo}/issues/${number}/comments`, '--jq', '.[]|{id,body}|tojson'])),
    checkRuns: (sha) => lines(gh(['api', '--paginate', `repos/${repo}/commits/${sha}/check-runs`, '--jq', '.check_runs[]|{name,status,conclusion}|tojson'])),
    statuses: (sha) => lines(gh(['api', '--paginate', `repos/${repo}/commits/${sha}/status`, '--jq', '.statuses[]|{context,state}|tojson'])),
    // The commit of the default branch the landing branch started from is the first parent of the oldest commit the candidate carries that the default branch lacks, read from the compare, which
    // lists them oldest first and still does after a take-in of the default branch (the merge-base then is its head, which is why it is not used). A candidate carrying nothing has nothing to bring back.
    async keptRemoved({ baseRef, headSha }) {
      const base = encodeURIComponent(baseRef);
      const start = gh(['api', `repos/${repo}/compare/${base}...${headSha}?per_page=1`, '--jq', '.commits[0].parents[0].sha // ""']);
      if (!start) return [];
      const files = (url) => lines(gh(['api', '--paginate', url, '--jq', '.files[] | {s: .status, f: .filename, p: .previous_filename} | tojson']));
      const sinceStart = files(`repos/${repo}/compare/${start}...${base}?per_page=100`);
      const againstBase = files(`repos/${repo}/compare/${base}...${headSha}?per_page=100`);
      // GitHub lists at most FILES_CAP files of a compare; a list at the cap may be cut, and "no file came back" is then not observed: the read fails, and the candidate is returned.
      if (sinceStart.length >= FILES_CAP || againstBase.length >= FILES_CAP) throw new Error(`a compare lists ${FILES_CAP} files, GitHub's cap, so it may be cut`);
      const removed = sinceStart.filter((f) => f.s === 'removed' || f.s === 'renamed').map((f) => (f.s === 'removed' ? f.f : f.p));
      const added = againstBase.filter((f) => f.s === 'added').map((f) => f.f);
      return keptRemoved({ removed, added });
    },
    // What changed since an earlier reviewed head (NXD-Solutions/.github#470): the pull request's OWN commits after it, and the paths they changed. A commit's changed paths are those that differ from
    // every one of its parents, so a clean take-in of the base adds none (the base's changes differ from the pull request's side only), and a merge that resolved a conflict, or combined edits in
    // one file, counts in that file. A compare or a list at its cap may be cut, and "nothing else changed" is then not observed: the read throws.
    async since({ earlierHead, headSha, targets = [] }) {
      let status;
      try { status = gh(['api', `repos/${repo}/compare/${earlierHead}...${headSha}?per_page=1`, '--jq', '.status']); } catch (e) {
        if (/Not Found|404/.test(String(e?.message ?? e))) return { ancestor: false, commits: [], files: [], sections: {} };
        throw e;
      }
      if (!['ahead', 'identical'].includes(status)) return { ancestor: false, commits: [], files: [], sections: {} };
      const sinceShas = lines(gh(['api', '--paginate', `repos/${repo}/compare/${earlierHead}...${headSha}?per_page=100`, '--jq', '.commits[]|{sha}|tojson'])).map((c) => c.sha);
      const ownShas = lines(gh(['api', '--paginate', `repos/${repo}/pulls/${number}/commits?per_page=100`, '--jq', '.[]|{sha}|tojson'])).map((c) => c.sha);
      if (ownShas.length >= 250 || sinceShas.length >= 250) throw new Error('a list of commits is at GitHub\'s cap of 250, so it may be cut');
      const own = new Set(ownShas);
      const commits = sinceShas.filter((sha) => own.has(sha));
      const changed = new Set();
      for (const sha of commits) {
        const parents = ghJson(gh, ['api', `repos/${repo}/commits/${sha}`, '--jq', '[.parents[].sha]']);
        let common = null;
        for (const parent of parents) {
          const paths = lines(gh(['api', '--paginate', `repos/${repo}/compare/${parent}...${sha}?per_page=100`, '--jq', '.files[]|{f:.filename,p:.previous_filename}|tojson']));
          if (paths.length >= FILES_CAP) throw new Error(`a compare lists ${FILES_CAP} files, GitHub's cap, so it may be cut`);
          const names = new Set(paths.flatMap((x) => [x.f, x.p].filter(Boolean)));
          common = common === null ? names : new Set([...common].filter((n) => names.has(n)));
        }
        for (const n of common ?? []) changed.add(n);
      }
      const files = [...changed].sort();
      const text = (ref, file) => { try { return gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${file.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`]); } catch (e) { if (/Not Found|404/.test(String(e?.message ?? e))) return null; throw e; } };
      const sections = {};
      for (const { path: file, headings } of targets) if (changed.has(file)) sections[file] = sectionDiff(text(earlierHead, file), text(headSha, file), headings);
      return { ancestor: true, commits, files, sections };
    },
    // Whether the repository has adopted the landing test (NXD-Solutions/.github#480): it names the accounts whose passes are read (the variable LANDING_TEST_ACCOUNT, which a run on a session's own machine
    // needs, so no workflow runs on GitHub's machines), or its caller is on the default branch. A read that fails throws, and the run refuses on it.
    async adopted({ defaultBranch }) {
      if ((process.env.LANDING_TEST_ACCOUNT ?? '').trim() !== '') return true;
      try { gh(['api', `repos/${repo}/contents/.github/workflows/landing-test.yml?ref=${encodeURIComponent(defaultBranch)}`, '--jq', '.path']); return true; } catch (e) {
        if (/Not Found|404/.test(String(e?.message ?? e))) return false;
        throw e;
      }
    },
    // Each affected cluster's pass at its key on the merge result (a candidate's head, which already contains the default branch), among the commits the head carries beyond the base.
    async testFailure({ kind, baseRef, headSha, mergeSha }) {
      const runtime = `node${process.env.LANDING_TEST_NODE || '24'}`;
      const fallbackTest = process.env.LANDING_GATE_COMMAND || null;
      const distributedTested = testedOf(process.env.LANDING_DISTRIBUTED_TESTED);
      // One account, or several separated by commas: the workflow's bot, and the login the sessions' own machines record as (a repository variable names them).
      const account = process.env.LANDING_TEST_ACCOUNT || 'github-actions[bot]';
      const ref = kind === 'candidate' ? headSha : mergeSha;
      if (!ref) return 'it has no merge result to read: it does not merge cleanly';
      const graph = graphAt({ gh, repo, ref, runtime, fallbackTest, distributedTested });
      const baseGraph = kind === 'candidate' ? null : graphAt({ gh, repo, ref: baseRef, runtime, fallbackTest, distributedTested });
      const affected = affectedClusters({ graph, baseGraph, all: kind === 'candidate' });
      const statuses = recordsOn({ gh, repo, shas: historyOf({ gh, repo, base: baseRef, head: headSha }) });
      const missing = missingPasses({ graph, affected, statuses, account });
      return missing.length === 0 ? null : `no pass at its key for ${missing.join(', ')}: run \`node .claude/scripts/landing-test/landing-test-local.mjs ${repo} ${number}\` on this pull request, which records each on its commits`;
    },
    compare: (baseRef, headSha) => gh(['api', `repos/${repo}/compare/${encodeURIComponent(baseRef)}...${headSha}`, '--jq', '.status']),
    async linked({ headRef }) {
      const direct = readLinked({ repo, number }, gh);
      if (direct.length > 0) return direct;
      return scanLinkedBranch({ repo, headRef }, gh).linked;
    },
  };
}

export async function run({ repo, number, requiredChecks, defaultBranch = 'main', readers = ghReaders({ repo, number }), gh = ghExec }) {
  const pull = await readers.pull();
  const kind = kindOf({ baseRef: pull.baseRef, headRef: pull.headRef, defaultBranch });
  // A pull request that is neither into a landing branch nor a candidate's into the default branch is not this job's: nothing is set, nothing is said.
  if (kind === null) return { skipped: true, admitted: null, failures: [] };
  const [notes, comments, checkRuns, statuses, linkedIssues] = await Promise.all([
    readers.notes(), readers.comments(), readers.checkRuns(pull.headSha), readers.statuses(pull.headSha), kind === 'landing' ? readers.linked({ headRef: pull.headRef }) : [],
  ]);
  let kept = []; let keptError = null;
  if (kind === 'candidate') {
    // A read that fails is a refusal, never an admission: "no file came back" was not observed.
    try { kept = await readers.keptRemoved({ baseRef: pull.baseRef, headSha: pull.headSha }); } catch (e) { keptError = e instanceof Error ? e.message : String(e); }
  }
  // An approval at an earlier head than the pull request's: what changed since is read only then, and only when its note says what it checked.
  let since;
  if (kind === 'landing') {
    const note = latestReviewNote(notes);
    const reviewed = note ? headReviewedOf(note) : null;
    if (note && answerOf(note).toLowerCase() === 'approved' && reviewed !== null && reviewed !== String(pull.headSha).toLowerCase() && parseChecked(note.body) !== null) {
      const checked = parseChecked(note.body);
      const entries = [...(checked.entries ?? []), ...parseFindings(note.body).flatMap((f) => f.where)];
      try { since = await readers.since({ earlierHead: reviewed, headSha: pull.headSha, targets: headingTargets(entries) }); } catch (e) { since = { error: e instanceof Error ? e.message : String(e) }; }
    }
  }
  // The clusters' passes (NXD-Solutions/.github#467): a read that fails is a refusal naming the failure, never an admission.
  let testFailure = null;
  let adopted = true;
  try { adopted = await readers.adopted({ defaultBranch }); } catch (e) { testFailure = `whether the repository has adopted the landing test could not be read (${e instanceof Error ? e.message : String(e)})`; }
  if (adopted && testFailure === null) try { testFailure = await readers.testFailure({ kind, baseRef: pull.baseRef, headSha: pull.headSha, mergeSha: pull.mergeSha }); } catch (e) { testFailure = `the clusters' records could not be read (${e instanceof Error ? e.message : String(e)})`; }
  const result = kind === 'candidate'
    ? evaluateCandidate({ adopted, testFailure, statuses, comparison: await readers.compare(pull.baseRef, pull.headSha), checkRuns, draft: pull.draft, mergeState: pull.mergeState, mergeable: pull.mergeable, defaultBranch, kept, keptError })
    : evaluate({ linkedIssues, requiredChecks, checkRuns, statuses, notes, prBody: pull.body, headSha: pull.headSha, draft: pull.draft, mergeState: pull.mergeState, mergeable: pull.mergeable, since, testFailure });
  const { state, description } = statusFor(result, { sha: pull.headSha });
  gh(['api', '-X', 'POST', `repos/${repo}/statuses/${pull.headSha}`, '-f', `state=${state}`, '-f', `context=${CONTEXT}`, '-f', `description=${description}`, '-f', `target_url=https://github.com/${repo}/pull/${number}`]);
  const body = commentFor(result, { headSha: pull.headSha });
  const plan = planComment(comments, body);
  if (plan.action === 'create') gh(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]);
  else if (plan.action === 'update') gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${plan.id}`, '-f', `body=${body}`]);
  return { state, description, admitted: result.admitted, failures: result.failures };
}

const ghExec = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }).trim();

// When the default branch moves, every open candidate's pull request is evaluated again: "main is an ancestor of its head" changes with no event on the pull request.
export function candidatePulls(pulls, defaultBranch = 'main') {
  return (pulls ?? []).filter((p) => kindOf({ baseRef: p.base, headRef: p.head, defaultBranch }) === 'candidate').map((p) => p.number);
}

export async function runCandidates({ repo, defaultBranch = 'main', requiredChecks = [], gh = ghExec, list = () => lines(gh(['api', '--paginate', `repos/${repo}/pulls?state=open&base=${encodeURIComponent(defaultBranch)}&per_page=100`, '--jq', '.[]|{number,head:.head.ref,base:.base.ref}|tojson'])), runOne = (number) => run({ repo, number, requiredChecks, defaultBranch, gh }) }) {
  const numbers = candidatePulls(await list(), defaultBranch);
  const results = [];
  // One candidate whose evaluation throws (an API error) never stops the others: each would otherwise keep an `admitted` status on a head that no longer contains the default branch.
  for (const number of numbers) {
    try { results.push({ number, ...(await runOne(number)) }); } catch (e) { results.push({ number, error: e instanceof Error ? e.message : String(e) }); }
  }
  return results;
}

async function main() {
  const { REPO, PR_NUMBER, LANDING_REQUIRED_CHECKS, DEFAULT_BRANCH } = process.env;
  const requiredChecks = String(LANDING_REQUIRED_CHECKS ?? '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  const defaultBranch = DEFAULT_BRANCH || 'main';
  if (!PR_NUMBER) {
    const all = await runCandidates({ repo: REPO, defaultBranch, requiredChecks });
    console.log(`the default branch moved: ${all.length} open candidate pull request${all.length === 1 ? '' : 's'} evaluated again`);
    // An evaluation that failed is reported by number and makes the job red, after every other candidate was evaluated.
    for (const r of all.filter((x) => x.error !== undefined)) { console.log(`#${r.number} could not be evaluated: ${r.error}`); process.exitCode = 1; }
    return;
  }
  const r = await run({ repo: REPO, number: Number(PR_NUMBER), requiredChecks, defaultBranch });
  if (r.skipped) { console.log('not a pull request into a landing branch or a candidate\'s into the default branch: nothing set'); return; }
  console.log(`${r.state}: ${r.description}`);
  // A returned pull request makes the job red, so the pull request's checks show it; the job's own check is excluded from the events that start it (the caller).
  if (!r.admitted) process.exitCode = 1;
}

// `file://${process.argv[1]}` never matches on Windows; compare as paths.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
