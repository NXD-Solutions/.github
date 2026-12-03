// Reports each org repo that holds code but does not receive the dev standards (NXD-Solutions/dna#1387).
// The decisions are pure functions; the gh edges sit at the bottom and are injected, so the tests touch nothing.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPrincipalLogin } from './org-config.mjs';

export const STANDARDS_DOMAIN = 'enterprise-architecture';
export const EXEMPTION_KEY = 'standards-exemption';

// Code is a file a machine executes, or builds into something it executes: a program, a script, a CI workflow,
// or what builds or provisions something that runs (a Dockerfile, a Makefile, Bicep, Terraform).
// Markup, prose, data and configuration values are not, and neither is anything the distribution copies in.
// This is the one list; the requirement's own words are in dna#1387.
const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts',
  'py', 'sh', 'bash', 'ps1', 'rb', 'go', 'java', 'kt', 'cs', 'php', 'rs', 'swift',
  // What builds or provisions something that runs.
  'bicep', 'tf',
]);
const CODE_FILE_NAMES = /^(Dockerfile(\.(?!(md|txt|json|ya?ml|html)$)[^.]+)?|Makefile|GNUmakefile)$/;
const NOT_CODE_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'vendor', '.claude', '.claude-test']);

export function isCode(path) {
  const parts = path.split('/');
  if (parts.some((part) => NOT_CODE_DIRECTORIES.has(part))) return false;
  const name = parts[parts.length - 1];
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return true;
  if (name.endsWith('.d.ts')) return false;
  if (CODE_FILE_NAMES.test(name)) return true;
  const dot = name.lastIndexOf('.');
  return dot > 0 && CODE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export function firstCode(paths) {
  return paths.find(isCode) ?? null;
}

// The standards are Enterprise Architecture's contract, so a repo receives them when it builds or consumes the domain
// (dna#1398, dna#1391). `domains:` is the older name for `builds:`. An excluded repo receives nothing.
export function isSubscribed(override) {
  if (override?.exclude) return false;
  return [...(override?.builds ?? []), ...(override?.consumes ?? []), ...(override?.domains ?? [])].includes(STANDARDS_DOMAIN);
}

// An exemption is a granted deviation and carries its reason; one without a reason exempts nothing.
export function exemptionReason(override) {
  const reason = override?.[EXEMPTION_KEY];
  return typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null;
}

/** One verdict per repo. `truncated` means GitHub cut the file list, so no-code can't be shown: the repo counts as holding code. */
export function decide({ repo, paths, truncated = false, override }) {
  const example = firstCode(paths);
  if (example === null && !truncated) return { repo, status: 'no-code' };
  if (isSubscribed(override)) return { repo, status: 'subscribed' };
  const reason = exemptionReason(override);
  if (reason !== null) return { repo, status: 'exempt', reason };
  return { repo, status: 'named', example, truncated };
}

export const reportTitle = (repo) => `${repo} holds code without the dev standards`;

export function reportBody({ repo, example, truncated }) {
  const evidence = truncated
    ? 'Its file list was too large for GitHub to return in full, so it is counted as holding code.'
    : `For example: \`${example}\`.`;
  return [
    '**From session:** the distribution workflow, `NXD-Solutions/.github`',
    `**The need:** \`${repo}\` holds code and does not receive Enterprise Architecture's dev standards, and the standing coordination hub should know.`,
    '',
    '## Context',
    evidence,
    '',
    `It leaves this list when the repo builds or consumes \`${STANDARDS_DOMAIN}\` in \`.github/claude-rules-overrides.yml\`, holds no code, or the principal grants an exemption: a \`${EXEMPTION_KEY}\` entry beside its subscription, with the reason. The report informs. It withholds nothing from the repo.`,
    '',
    '## What must hold',
    '**No invariant yet:** this reports a state; it is not work to build.',
    `**Ruling domains:** ${STANDARDS_DOMAIN}, framework`,
    '',
    '## Metadata',
    '- **Source:** NXD-Solutions/dna#1387',
  ].join('\n');
}

/**
 * What to do about the open reports. `openReports` maps a repo to its open issue number.
 * A named repo with no open report gets one; a repo that is no longer named has its report closed, with the reason.
 * A repo that could not be read keeps whatever report it has: nothing is known about it (dna#2352).
 */
export function plan({ decisions, openReports }) {
  const actions = [];
  for (const d of decisions) {
    const open = openReports[d.repo];
    if (d.status === 'named') {
      if (open === undefined) actions.push({ type: 'open', repo: d.repo, title: reportTitle(d.repo), body: reportBody(d) });
    } else if (open !== undefined && d.status !== 'unreadable') {
      actions.push({ type: 'close', repo: d.repo, number: open, comment: closeComment(d) });
    }
  }
  return actions;
}

function closeComment(d) {
  if (d.status === 'subscribed') return 'Closed: the repo now receives the dev standards.';
  if (d.status === 'no-code') return 'Closed: the repo holds no code.';
  return `Closed: the principal granted an exemption. Reason: ${d.reason}`;
}

export const REPORT_TYPE = 'Task';
// Every issue but an Area has a parent: each report is a sub-issue of the requirement it reports for.
export const REPORT_PARENT = { repo: 'NXD-Solutions/dna', number: 1387 };

/**
 * Carries the actions out. `gh(args)` returns stdout and throws on failure, so a failure is loud, never skipped.
 * A report is on no project: it is not picked work, and the old work board is retired (NXD-Solutions/.github#413).
 * It is assigned to `assignee`, the principal, whose decision it waits on.
 */
export function apply(actions, { gh, issuesRepo, assignee }) {
  const done = [];
  for (const a of actions) {
    if (a.type === 'open') {
      const url = gh(['issue', 'create', '--repo', issuesRepo, '--title', a.title, '--body', a.body, '--assignee', assignee]).trim();
      const number = url.split('/').pop();
      try {
        gh(['api', `repos/${issuesRepo}/issues/${number}`, '-X', 'PATCH', '-f', `type=${REPORT_TYPE}`]);
        const id = gh(['api', `repos/${issuesRepo}/issues/${number}`, '--jq', '.id']).trim();
        gh(['api', `repos/${REPORT_PARENT.repo}/issues/${REPORT_PARENT.number}/sub_issues`, '-X', 'POST', '-F', `sub_issue_id=${id}`]);
      } catch (e) {
        // A report that is not a Task, or has no parent, would stay open, and the next run would leave it so.
        gh(['issue', 'close', number, '--repo', issuesRepo, '--reason', 'not planned',
          '--comment', `Closed: it could not be set up as a Task under ${REPORT_PARENT.repo}#${REPORT_PARENT.number} (${e.message}). The next run opens it again.`]);
        throw e;
      }
      done.push(`opened ${url}`);
    } else {
      gh(['issue', 'close', String(a.number), '--repo', issuesRepo, '--comment', a.comment]);
      done.push(`closed #${a.number} (${a.repo})`);
    }
  }
  return done;
}


// ---- the gh edges ----------------------------------------------------------------------------------------------

const MAX_GH_OUTPUT = 256 * 1024 * 1024;

export function ghRunner(env = process.env) {
  return (args) => {
    // Node's default output limit is 1 MiB; a large repo's tree is bigger, and the call then fails with no stderr (dna#2352).
    const r = spawnSync('gh', args, { encoding: 'utf8', env, maxBuffer: MAX_GH_OUTPUT });
    if (r.error) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${(r.stderr ?? '').trim() || `exit ${r.status}`}`);
    return r.stdout;
  };
}

export function listRepos(gh, owner) {
  const out = gh(['api', `orgs/${owner}/repos`, '--paginate', '--jq', '.[] | select(.archived | not) | .full_name']);
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

export function readTree(gh, repo) {
  try {
    const t = JSON.parse(gh(['api', `repos/${repo}/git/trees/HEAD?recursive=1`]));
    return { paths: (t.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path), truncated: Boolean(t.truncated) };
  } catch (e) {
    if (/empty/i.test(String(e.message))) return { paths: [], truncated: false };
    throw e;
  }
}

const OPEN_ISSUE_LIMIT = 200;

export function listOpenReports(gh, issuesRepo) {
  const out = gh(['issue', 'list', '--repo', issuesRepo, '--state', 'open', '--limit', String(OPEN_ISSUE_LIMIT), '--json', 'number,title']);
  const issues = JSON.parse(out);
  // A list cut at the limit could hide an open report, and a hidden one would be opened a second time.
  if (issues.length >= OPEN_ISSUE_LIMIT) throw new Error(`${issuesRepo} has ${OPEN_ISSUE_LIMIT} or more open issues; the reports cannot all be read`);
  const map = {};
  for (const issue of issues) {
    const m = /^(.+) holds code without the dev standards$/.exec(issue.title);
    if (m) map[m[1]] = issue.number;
  }
  return map;
}

export function run({ gh, owner, issuesRepo, assignee, registry, dryRun }) {
  const overrides = registry.overrides ?? {};
  const decisions = listRepos(gh, owner).map((repo) => {
    // One repo that cannot be read is named with its reason, and the next is still decided (dna#2352).
    let tree;
    try { tree = readTree(gh, repo); } catch (e) { return { repo, status: 'unreadable', reason: e.message }; }
    return decide({ repo, paths: tree.paths, truncated: tree.truncated, override: overrides[repo] });
  });
  const actions = plan({ decisions, openReports: listOpenReports(gh, issuesRepo) });
  const done = dryRun
    ? actions.map((a) => `would ${a.type} ${a.repo}`)
    : apply(actions, { gh, issuesRepo, assignee });
  return { decisions, actions, done };
}

// What a reader of the run needs beside a verdict: why a repo could not be decided, or why it counts as holding code.
export function statusNote(d) {
  if (d.status === 'unreadable') return ` (${d.reason})`;
  if (d.status === 'named' && d.truncated) return ' (file list cut by GitHub, counted as holding code)';
  return '';
}

function main(argv) {
  const arg = (name) => argv[argv.indexOf(name) + 1];
  const registry = JSON.parse(readFileSync(arg('--registry'), 'utf8'));
  // The principal decides each report: subscribe the repo, or grant an exemption.
  const assignee = readPrincipalLogin(readFileSync(arg('--config'), 'utf8'));
  if (!assignee) throw new Error('the principal has no **Hub:** line with a login in the role configuration: no one to assign reports to');
  const result = run({
    gh: ghRunner(),
    owner: arg('--owner'),
    issuesRepo: arg('--issues-repo'),
    assignee,
    registry,
    dryRun: argv.includes('--dry-run'),
  });
  for (const d of result.decisions) console.log(`${d.repo}: ${d.status}${statusNote(d)}`);
  for (const line of result.done) console.log(line);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
