import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as real from '../scripts/whitelist-visibility.mjs';

// The promise (NXD-Solutions/.github#450): no public repository receives a domain whitelist.
// Guarantee: the distribution must not copy `practitioner/<domain>/always-on/whitelist.md` into a repository `gh repo view <repo>
// --json isPrivate` reports as public, and must say so in its run summary. Built in, on the accepting note: a repository whose
// visibility cannot be read is treated as public (fail closed), and the summary names the file and the repository, never its content.
// Each case runs against the script's module; each mutation is a copy of the script with one change, and the case must fail on it.

const SECRET = 'Framework — make its own clone of a repository; never another session\'s checkout';
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// subscriber() — a subscriber tree as the copy steps leave it: framework's always-on whitelist beside another always-on file, and
// an on-demand file of another domain.
function subscriber() {
  const dir = mkdtempSync(join(tmpdir(), 'whitelist-visibility-'));
  dirs.push(dir);
  const alwaysOn = join(dir, '.claude', 'rules', 'nxd-practices', 'practitioner', 'framework');
  mkdirSync(alwaysOn, { recursive: true });
  writeFileSync(join(alwaysOn, 'whitelist.md'), `# Framework — whitelist\n\n- **Whitelisted:** ${SECRET}\n`);
  writeFileSync(join(alwaysOn, 'reviews.md'), '# Framework — reviews\n');
  const onDemand = join(dir, '.claude', 'nxd-practices', 'practitioner', 'project-planning');
  mkdirSync(onDemand, { recursive: true });
  writeFileSync(join(onDemand, 'steering.md'), '# steering\n');
  return dir;
}
const WL = '.claude/rules/nxd-practices/practitioner/framework/whitelist.md';
const run = (mod, answer) => {
  const dir = subscriber();
  const lines = [];
  const readVisibility = () => { if (answer instanceof Error) throw answer; return answer; };
  const result = mod.main({ repo: 'NXD-Solutions/example', dir, readVisibility, summary: l => lines.push(l) });
  return { dir, lines, result, has: rel => existsSync(join(dir, rel)) };
};

async function mutant(from, to) {
  // Read as LF whatever the checkout wrote, so a mutation's multi-line text is found on a CRLF checkout too.
  const src = readFileSync(new URL('../scripts/whitelist-visibility.mjs', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  assert.equal(src.split(from).length, 2, `the mutation's text occurs once: ${from.slice(0, 60)}`);
  const dir = mkdtempSync(join(tmpdir(), 'whitelist-visibility-mutant-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'whitelist-visibility.mjs'), src.replace(from, () => to));
  return import(pathToFileURL(join(dir, 'whitelist-visibility.mjs')).href);
}
const holds = (the, mod) => assert.doesNotThrow(() => the(mod));
const fails = (the, mod, what) => assert.throws(() => the(mod), Error, `the case does not catch: ${what}`);

// ---- the guarantee: a public repository receives no whitelist, and the summary says so -------------------------------------------

const publicCase = mod => {
  const r = run(mod, '{"isPrivate":false}');
  assert.equal(r.has(WL), false, 'the whitelist is not in the public repository');
  assert.equal(r.has('.claude/rules/nxd-practices/practitioner/framework/reviews.md'), true, 'every other practitioner file ships');
  assert.equal(r.has('.claude/nxd-practices/practitioner/project-planning/steering.md'), true, 'on-demand content ships');
  assert.equal(r.lines.length, 1, 'one summary line for the one file');
  assert.match(r.lines[0], /^Withheld \.claude\/rules\/nxd-practices\/practitioner\/framework\/whitelist\.md from NXD-Solutions\/example: the repository is public/);
};

test('guarantee: a public repository receives no whitelist, every other practitioner file ships, and the summary names the file (NXD-Solutions/.github#450)', async () => {
  holds(publicCase, real);
  // Mutation: the check removed, every whitelist kept.
  fails(publicCase, await mutant("if (visibility === 'private' || files.length === 0) {", 'if (true) {'), 'the check removed');
  // Mutation: the summary stays silent.
  fails(publicCase, await mutant('for (const line of lines) summary(line);', ''), 'no summary');
});

// ---- fail closed: visibility that cannot be read withholds, as public does ---------------------------------------------------------

const unknownCase = mod => {
  for (const answer of [new Error('gh: HTTP 404'), 'not json', '{}', '{"isPrivate":"yes"}', '']) {
    const r = run(mod, answer);
    assert.equal(r.has(WL), false, `withheld when the answer is ${String(answer).slice(0, 20) || 'empty'}`);
    assert.match(r.lines[0], /could not be confirmed private/);
  }
};

test('fail closed: a repository whose visibility cannot be read, or reads as anything but isPrivate true, receives no whitelist', async () => {
  holds(unknownCase, real);
  // Mutation: an unreadable answer read as private.
  fails(unknownCase, await mutant("  return 'unknown';\n}", "  return 'private';\n}"), 'unknown read as private');
});

// ---- a private repository keeps its whitelist ----------------------------------------------------------------------------------

test('a private repository keeps its whitelist, and the summary says it shipped', () => {
  const r = run(real, '{"isPrivate":true}');
  assert.equal(r.has(WL), true);
  assert.deepEqual(r.result.withheld, []);
  assert.deepEqual(r.lines, ['NXD-Solutions/example is private: 1 whitelist(s) shipped.']);
});

// ---- nothing to withhold: no whitelist landed, nothing said --------------------------------------------------------------------

test('a repository that received no whitelist is left alone and nothing is said, whatever its visibility', () => {
  for (const answer of ['{"isPrivate":false}', '{"isPrivate":true}', new Error('down')]) {
    const dir = mkdtempSync(join(tmpdir(), 'whitelist-visibility-none-'));
    dirs.push(dir);
    const lines = [];
    const result = real.main({ repo: 'NXD-Solutions/example', dir, readVisibility: () => { if (answer instanceof Error) throw answer; return answer; }, summary: l => lines.push(l) });
    assert.deepEqual(result.withheld, []);
    assert.deepEqual(lines, []);
  }
});

// ---- the summary never carries the whitelist's content -------------------------------------------------------------------------

test('the run summary names the file and the repository, never the whitelist\'s content', () => {
  for (const answer of ['{"isPrivate":false}', new Error('down'), '{"isPrivate":true}']) {
    const r = run(real, answer);
    const said = r.lines.join('\n');
    assert.ok(!said.includes(SECRET) && !said.includes('Whitelisted'), `nothing of the file's text is said: ${said}`);
  }
});

// ---- a whitelist on the on-demand side is withheld too -------------------------------------------------------------------------

test('a whitelist landed on the on-demand side is withheld from a public repository too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whitelist-visibility-od-'));
  dirs.push(dir);
  const od = join(dir, '.claude', 'nxd-practices', 'practitioner', 'framework');
  mkdirSync(od, { recursive: true });
  writeFileSync(join(od, 'whitelist.md'), 'x');
  const result = real.main({ repo: 'NXD-Solutions/example', dir, readVisibility: () => '{"isPrivate":false}' });
  assert.deepEqual(result.withheld, ['.claude/nxd-practices/practitioner/framework/whitelist.md']);
  assert.equal(existsSync(join(od, 'whitelist.md')), false);
});
