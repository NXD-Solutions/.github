// Reports whether the distribution's token can push a workflow file, read from the scopes GitHub reports for it (NXD-Solutions/dna#2390).
// A classic token answers a request with the header `x-oauth-scopes`, listing its scopes; a fine-grained token sends no such header, so its rights cannot be read this way.
// Read-only: one `GET /user` the workflow already may make, nothing written to any repository, and no part of the token printed or kept.
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRESENT = 'present';
export const MISSING = 'missing';
export const CANNOT_BE_READ = 'cannot be read';

// The header value of a response given as text (`gh api -i`): the line `X-Oauth-Scopes: a, b`, case-insensitive; null when no such line is there.
export function scopesHeader(responseText) {
  const line = String(responseText ?? '').split(/\r?\n/).find((l) => /^x-oauth-scopes:/i.test(l));
  return line === undefined ? null : line.slice(line.indexOf(':') + 1).trim();
}

// present: the scopes list holds `workflow`; missing: the header is there and does not; cannot be read: no header (a fine-grained token, or a call that failed).
export function workflowScope(responseText) {
  const header = scopesHeader(responseText);
  if (header === null) return CANNOT_BE_READ;
  return header.split(',').map((s) => s.trim()).includes('workflow') ? PRESENT : MISSING;
}

// One line a person reads without knowing the token; it never shows the token.
export const summaryLine = (value) => `workflow scope: ${value}${value === PRESENT ? '' : ' (no workflow file is copied to any repository)'}`;

export function observe(gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) {
  try { return workflowScope(gh(['api', '-i', 'user'])); } catch { return CANNOT_BE_READ; }
}

function main() {
  const value = observe();
  const line = summaryLine(value);
  console.log(line);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `workflow-scope=${value}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n**${line}**\n`);
}

// `file://${process.argv[1]}` never matches on Windows; compare as paths.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
