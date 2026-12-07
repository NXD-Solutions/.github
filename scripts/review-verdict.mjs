// Holds a pull request into the default branch from reading as passing while a review's request for changes is the latest word on it (NXD-Solutions/dna#2475): it sets one commit
// status, `review-verdict`, on the pull request's head, and does it again whenever a condition changes (a push, a posted or edited review note). It reads the review notes
// `/dna:review` posts (`## Review: changes requested`, `## Review: approved`) and nothing else; the merge stays a person's act.
// The decision is a pure function of reads; the gh edge sits at the bottom, and a run is a function of injected readers and gh, so the suite holds no GitHub call.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { answerOf, isReviewNote, sessionOf } from './landing-admission.mjs';

export const CONTEXT = 'review-verdict';

// GitHub keeps 140 characters of a status description.
export const DESCRIPTION_MAX = 140;

const CHANGES = 'changes requested';
const APPROVED = 'approved';

// A session's name as the lines write it, without the id or the aside after it, lower-cased: `DNA [06bbe6]` and `DNA` are one name (the move script reads it the same way).
export const nameOf = (text) => String(text ?? '').split(/\s+[[(—]/)[0].trim().toLowerCase();

// The author is read from the pull request's own `**From session:**` line, as the landing admission reads it. A pull request that names none has no author to exclude, so no approval
// can be read as independent of it: an approval clears nothing there, never the other way (whitelisting-only: found among what is granted, else no).
function independent(note, prBody) {
  const author = nameOf(sessionOf(prBody));
  const reviewer = nameOf(sessionOf(note.body));
  return author !== '' && reviewer !== '' && reviewer !== author;
}

// evaluate({ notes, prBody }) → { blocked, note }: `note` is the request for changes still standing, else null.
// The notes are read in the order they were posted (the id): a request for changes stands until a later `## Review: approved` from a session other than the pull request's author. A new
// commit is no input here, so a push never clears it; an approval from the author's own session, or an answer that is not the literal `approved`, clears nothing.
export function evaluate({ notes, prBody }) {
  let standing = null;
  for (const note of [...(notes ?? [])].filter(isReviewNote).sort((a, b) => a.id - b.id)) {
    const answer = answerOf(note).toLowerCase();
    if (answer === CHANGES) standing = note;
    else if (answer === APPROVED && standing !== null && independent(note, prBody)) standing = null;
  }
  return { blocked: standing !== null, note: standing };
}

const cut = (text) => (text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`);

export function statusFor(result, { prBody }) {
  if (!result.blocked) return { state: 'success', description: 'No review is asking for changes' };
  const who = sessionOf(result.note.body) ?? 'a reviewer';
  const how = sessionOf(prBody) === null
    ? 'name the pull request\'s session in "**From session:**" so an approval can be read as independent'
    : 'answer it, then a reviewer other than its author posts "## Review: approved"';
  return { state: 'failure', description: cut(`${who} asks for changes: ${how}`), targetUrl: result.note.html_url ?? null };
}

const ghJson = (gh, args) => JSON.parse(gh(args) || 'null');
const lines = (text) => String(text).split('\n').filter(Boolean).map((l) => JSON.parse(l));

export function ghReaders({ repo, number, gh = ghExec }) {
  return {
    pull() {
      const p = ghJson(gh, ['api', `repos/${repo}/pulls/${number}`]);
      return { headSha: p.head.sha, baseRef: p.base.ref, draft: p.draft, body: p.body ?? '' };
    },
    notes: () => lines(gh(['api', '--paginate', `repos/${repo}/issues/${number}/comments`, '--jq', '.[]|{id,body,html_url}|tojson'])),
  };
}

export async function run({ repo, number, defaultBranch = 'main', readers = ghReaders({ repo, number }), gh = ghExec }) {
  const pull = await readers.pull();
  // A pull request into another branch, or a draft (it cannot be merged; the run when it is marked ready sets the status), is not this job's: nothing is set.
  if (pull.baseRef !== defaultBranch || pull.draft) return { skipped: true };
  const result = evaluate({ notes: await readers.notes(), prBody: pull.body });
  const { state, description, targetUrl } = statusFor(result, { prBody: pull.body });
  gh(['api', '-X', 'POST', `repos/${repo}/statuses/${pull.headSha}`, '-f', `state=${state}`, '-f', `context=${CONTEXT}`, '-f', `description=${description}`, '-f', `target_url=${targetUrl ?? `https://github.com/${repo}/pull/${number}`}`]);
  return { state, description, blocked: result.blocked };
}

const ghExec = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }).trim();

async function main() {
  const { REPO, PR_NUMBER, DEFAULT_BRANCH } = process.env;
  if (!PR_NUMBER) throw new Error('PR_NUMBER is not set: the caller passes the pull request this run evaluates');
  const r = await run({ repo: REPO, number: Number(PR_NUMBER), defaultBranch: DEFAULT_BRANCH || 'main' });
  console.log(r.skipped ? 'not a ready pull request into the default branch: nothing set' : `${r.state}: ${r.description}`);
}

// `file://${process.argv[1]}` never matches on Windows; compare as paths.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
