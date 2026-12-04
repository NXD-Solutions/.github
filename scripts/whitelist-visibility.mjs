#!/usr/bin/env node
// whitelist-visibility.mjs — a team's standing permissions never reach a public repository (NXD-Solutions/.github#450).
//
// A domain's whitelist (`practitioner/<domain>/always-on/whitelist.md` in the DNA source) names what a team may do under the
// principal's account, so its record stays private. The distribution copies practitioner content to every repository that builds
// the domain; this step, run after the copy, removes every copied whitelist from a repository that is not private, and says so.
// Fail closed: a repository whose visibility cannot be read is treated as public.
// The run summary names the file withheld and the repository, never the file's content: this repository's run logs are public.
//
// Usage: node scripts/whitelist-visibility.mjs <owner/repo> <subscriber-dir>
//   Reads `gh repo view <owner/repo> --json isPrivate` (GH_TOKEN from the job). Exits 0 whether or not anything was withheld;
//   2 on a usage error. Appends its lines to $GITHUB_STEP_SUMMARY when set.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WHITELIST = 'whitelist.md';

// Where the copy steps land practitioner content, relative to the subscriber's root: always-on under .claude/rules/ (auto-loaded),
// on-demand outside it. A whitelist lands at <root>/<domain>/whitelist.md on either side.
export const LANDING_ROOTS = [
  path.join('.claude', 'rules', 'nxd-practices', 'practitioner'),
  path.join('.claude', 'nxd-practices', 'practitioner'),
];

// visibilityOf(answer) — 'private' only when GitHub's answer says isPrivate is true; 'public' when it says false; 'unknown' otherwise.
export function visibilityOf(answer) {
  try {
    const parsed = typeof answer === 'string' ? JSON.parse(answer) : answer;
    if (parsed?.isPrivate === true) return 'private';
    if (parsed?.isPrivate === false) return 'public';
  } catch { /* an unreadable answer is unknown: fail closed below */ }
  return 'unknown';
}

// whitelistsIn(dir) — the whitelist files the copy steps landed in the subscriber at `dir`, as paths relative to it.
export function whitelistsIn(dir) {
  const found = [];
  for (const root of LANDING_ROOTS) {
    const abs = path.join(dir, root);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(root, entry.name, WHITELIST);
      if (existsSync(path.join(dir, file))) found.push(file.split(path.sep).join('/'));
    }
  }
  return found.sort();
}

// decide({ repo, visibility, files }) — what to withhold and the lines that say so. Only a private repository keeps a whitelist.
export function decide({ repo, visibility, files }) {
  if (visibility === 'private' || files.length === 0) {
    return { withhold: [], lines: files.length ? [`${repo} is private: ${files.length} whitelist(s) shipped.`] : [] };
  }
  const why = visibility === 'public' ? 'is public' : 'could not be confirmed private (its visibility could not be read)';
  return { withhold: files, lines: files.map(f => `Withheld ${f} from ${repo}: the repository ${why}, and a team's standing permissions never reach a public repository.`) };
}

// main({ repo, dir, readVisibility, summary }) — reads the repository's visibility, withholds what `decide` says, and reports.
export function main({ repo, dir, readVisibility, summary = () => {} }) {
  let visibility;
  try { visibility = visibilityOf(readVisibility(repo)); } catch { visibility = 'unknown'; }
  const files = whitelistsIn(dir);
  const { withhold, lines } = decide({ repo, visibility, files });
  for (const f of withhold) rmSync(path.join(dir, f));
  for (const line of lines) summary(line);
  return { visibility, files, withheld: withhold, lines };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [repo, dir] = process.argv.slice(2);
  if (!repo || !dir) { console.error('usage: whitelist-visibility.mjs <owner/repo> <subscriber-dir>'); process.exit(2); }
  const readVisibility = r => execFileSync('gh', ['repo', 'view', r, '--json', 'isPrivate'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
  const summary = line => {
    console.log(line.startsWith('Withheld') ? `::notice title=Whitelist withheld::${line}` : line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  };
  main({ repo, dir, readVisibility, summary });
}
