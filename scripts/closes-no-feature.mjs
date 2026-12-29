// Refuses a pull request into the default branch that would close a Feature or Sub-Feature with an issue beneath it, open or closed, where a project its card is on reads done by promises
// (NXD-Solutions/.github#521, under NXD-Solutions/dna#2882; the rule: `tools/github/github-workflow.md`, *Issue linkage and closure*, and `pr-body.md`, *PR into `main`*, in NXD-Solutions/dna).
// GitHub closes what a pull request closes the moment it merges, reading neither the promises nor the issues beneath, so such a Feature is never named: `moveto: done` closes it once it is done.
// What counts is what GitHub will close, read from GitHub (`closingIssuesReferences`: a closing keyword, a linked branch, a sidebar link), never the body's text. A candidate is checked like any other.
// A Feature or Sub-Feature with nothing beneath it is worked itself and is still closed by its own pull request (NXD-Solutions/.github#408). Done itself is never read here: it is the move script's.
// The decision is a pure function of those reads; the gh edge sits at the bottom.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readingOf } from './set-landed.mjs';
import { closingRefs } from './feature-closes-delivered.mjs';

// Head branches whose pull requests close no Feature by nature: the distribution's own, and a release.
export const EXEMPT_HEAD_PREFIXES = ['automated/', 'release/'];
export const FEATURE_TYPES = ['Feature', 'Sub-Feature'];
// GitHub reads at most this many closing references per pull request in one call; a pull request that names more is not read to the end, and the check fails and says so.
export const MAX_REFS = 100;

// container(issue) — a Feature or Sub-Feature with an issue beneath it, open or closed: closed by `moveto: done`, never by a merge.
export const container = (issue) => FEATURE_TYPES.includes(issue?.issueType?.name) && (issue?.subIssuesSummary?.total ?? 0) > 0;

// decide({ headRef, baseRef, defaultBranch, issues, truncated, unreadable, cards }) → { status: 'pass' | 'fail' | 'skip', message, refused }.
// `issues`: what the pull request closes, as GitHub lists it: { number, repository: { nameWithOwner }, issueType, subIssuesSummary, projectItems? }, in this repository or another: GitHub closes an issue
// of another repository too (observed: NXD-Solutions/.github#442 closed NXD-Solutions/dna#2346 at its merge). `unreadable` counts the references GitHub counted and did not show, an issue the token cannot see:
// never a pass. `cards` is false when no project token was given, so no switch could be read.
// `named`: the issues the pull request's text names after a closing keyword (`closingRefs`). One GitHub does not list fails the check: an issue the token cannot see may be left out of both list and count,
// and the text is the one place it still shows. A linked branch or sidebar link to such an issue shows nowhere: that residual is stated on NXD-Solutions/.github#521.
export function decide({ headRef, baseRef, defaultBranch, issues = [], truncated = false, unreadable = 0, cards = true, named = [] }) {
  const exempt = EXEMPT_HEAD_PREFIXES.find((p) => (headRef ?? '').startsWith(p));
  if (exempt) return { status: 'skip', message: `Skipped: a pull request from \`${exempt}*\` closes no Feature.`, refused: [] };
  if (baseRef !== defaultBranch) return { status: 'skip', message: `Skipped: a pull request into \`${baseRef}\` closes nothing; GitHub closes only on a merge into \`${defaultBranch}\`.`, refused: [] };
  if (truncated) return { status: 'fail', message: `GitHub lists more than ${MAX_REFS} issues this pull request closes, and they were not read to the end, so a Feature among them could be missed.`, refused: [] };
  if (unreadable) return { status: 'fail', message: `GitHub counts ${unreadable} more ${unreadable > 1 ? 'issues' : 'issue'} this pull request closes than the check's token can read, most likely in a private repository it cannot see, so a Feature among them could be missed. Give the repository the secret PROJECTS_PAT, which reads every repository of the organisation, or take the reference out.`, refused: [] };
  const listed = new Set(issues.map((i) => `${i.repository?.nameWithOwner}#${i.number}`.toLowerCase()));
  const unlisted = named.filter((ref) => !listed.has(ref.toLowerCase()));
  if (unlisted.length) return { status: 'fail', message: `This pull request names ${unlisted.join(', ')} after a closing keyword, and GitHub does not list ${unlisted.length > 1 ? 'them' : 'it'} among the issues it will close, most likely because the check's token cannot see ${unlisted.length > 1 ? 'them' : 'it'}, so whether ${unlisted.length > 1 ? 'they are Features' : 'it is a Feature'} with issues beneath could not be read. Give the repository the secret PROJECTS_PAT, or take the line out.`, refused: unlisted };
  const refused = [];
  const unread = [];
  for (const issue of issues) {
    const ref = `${issue.repository?.nameWithOwner}#${issue.number}`;
    if (!container(issue)) continue;
    if (!cards) { unread.push(ref); continue; }
    const { on } = readingOf(issue, ref);
    if (on.length) refused.push({ ref, type: issue.issueType.name, projects: on });
  }
  const parts = [];
  if (refused.length) {
    parts.push(`This pull request would close ${refused.map((r) => `${r.ref} (a ${r.type} with issues beneath it, on project ${r.projects.join(', ')}, which ${r.projects.length > 1 ? 'read' : 'reads'} done by promises)`).join('; ')}.`
      + ' GitHub closes it at the merge without asking whether it is done, so it is never closed by a merge: `moveto: done` closes it once its promises are confirmed and nothing beneath it is open.'
      + ' Take it out of the closing lines and close its Tasks and Bugs instead; if its branch is linked to it in the Development field, remove that link too (`tools/github/github-workflow.md`, *Issue linkage and closure*).');
  }
  if (unread.length) {
    parts.push(`This pull request would close ${unread.join(', ')}, each a Feature or Sub-Feature with issues beneath it, and no project token reached this run, so whether its project reads done by promises could not be read.`
      + ' Take it out of the closing lines and close its Tasks and Bugs instead, or give the repository the secret PROJECTS_PAT.');
  }
  if (parts.length) return { status: 'fail', message: parts.join(' '), refused: [...refused.map((r) => r.ref), ...unread] };
  return { status: 'pass', message: 'This pull request closes no Feature or Sub-Feature with an issue beneath it on a project that reads done by promises.', refused: [] };
}

const CARDS = ' projectItems(first:50){ nodes{ project{ number closed readme } } }';
export const closingQuery = (cards) => 'query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){ closingIssuesReferences(first:'
  + MAX_REFS + '){ totalCount nodes{ number repository{ nameWithOwner } issueType{ name } subIssuesSummary{ total }' + (cards ? CARDS : '') + ' } } } } }';

// A refused call names what GitHub said, never only that the command failed.
const gh = (args, token) => {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GH_TOKEN: token } });
  } catch (e) {
    throw new Error(`gh api failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
};

// readClosing({ repo, number, cards }) → { issues, truncated }: what GitHub will close when the pull request merges, with each issue's project switches where a project token was given.
export function readClosing({ repo, number, cards, token }, run = gh) {
  const [owner, name] = repo.split('/');
  const out = JSON.parse(run(['api', 'graphql', '-f', `query=${closingQuery(cards)}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`], token));
  const refs = out?.data?.repository?.pullRequest?.closingIssuesReferences;
  if (!refs) throw new Error(`the issues ${repo}#${number} closes could not be read`);
  // An issue the token cannot see comes back as a null node, or is left out of the nodes while the count keeps it: either is counted as unreadable. One GitHub leaves out of the count too cannot be seen here.
  const issues = refs.nodes.filter(Boolean);
  const truncated = refs.nodes.length >= MAX_REFS && refs.totalCount > refs.nodes.length;
  return { issues, truncated, unreadable: truncated ? 0 : refs.totalCount - issues.length };
}

// check({ ...pr, read }) → decide's answer. A pull request that is not checked reads nothing; a failed read throws, so a missing read is never taken for "closes nothing".
export function check({ read, ...pr }) {
  const skipped = decide({ ...pr, issues: [] });
  if (skipped.status === 'skip') return skipped;
  const { issues, truncated, unreadable = 0 } = read();
  return decide({ ...pr, issues, truncated, unreadable, named: closingRefs(pr.body ?? '', pr.repo) });
}

export const failureAnnotation = (error) =>
  `::error title=Could not read what this pull request closes::${String(error?.message ?? error).split('\n')[0]}. The check did not run to an answer; re-run it once the cause is fixed.`;

function main() {
  const { REPO, HEAD_REF, BASE_REF, DEFAULT_BRANCH, PR_NUMBER, PR_BODY, PROJECT_TOKEN, GH_TOKEN } = process.env;
  const cards = Boolean(PROJECT_TOKEN);
  let result;
  try {
    result = check({
      headRef: HEAD_REF, baseRef: BASE_REF, defaultBranch: DEFAULT_BRANCH, repo: REPO, body: PR_BODY, cards,
      read: () => readClosing({ repo: REPO, number: Number(PR_NUMBER), cards, token: cards ? PROJECT_TOKEN : GH_TOKEN }),
    });
  } catch (e) {
    console.log(failureAnnotation(e));
    process.exit(1);
  }
  if (result.status === 'fail') {
    console.log(`::error title=Closes a Feature that only moveto: done closes::${result.message}`);
    process.exit(1);
  }
  console.log(result.message);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
