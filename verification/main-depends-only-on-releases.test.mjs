import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusals } from '../scripts/main-depends-only-on-releases.mjs';

// The promise (NXD-Solutions/.github#505), one test per guarantee. The Cases are fixture files; each Mutation is a case that passes only if the check were wrong.
const REG = 'https://npm.pkg.github.com/download/@nxd-solutions/platform/55.0.0/abc.tgz';
const lock = (packages) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
const manifest = (deps) => JSON.stringify({ name: 'app', dependencies: deps });

test('Guarantee 1: a lock file naming a built alpha tarball is refused, naming the dependency; registry releases pass', () => {
  const built = lock({ 'node_modules/@nxd-solutions/platform': { version: '55.0.1-alpha.g0a1b2c3', resolved: 'file:../tarballs/nxd-solutions-platform-55.0.1-alpha.g0a1b2c3.tgz' } });
  const out = refusals({ 'package-lock.json': built });
  assert.equal(out.length, 1);
  assert.match(out[0], /@nxd-solutions\/platform/);
  assert.deepEqual(refusals({ 'package-lock.json': lock({ 'node_modules/@nxd-solutions/platform': { version: '55.0.0', resolved: REG } }) }), []);
});

test('Guarantee 1 (mutation): an alpha renamed to a release version is still refused, since the check reads the source', () => {
  const renamed = lock({ 'node_modules/@nxd-solutions/platform': { version: '55.0.0', resolved: 'file:../tarballs/x.tgz' } });
  assert.equal(refusals({ 'package-lock.json': renamed }).length, 1);
});

test('Guarantee 1: a git reference or a URL in a manifest is refused; a third-party package from a git reference is not this check\'s', () => {
  assert.equal(refusals({ 'package.json': manifest({ '@nxd-solutions/platform': 'github:NXD-Solutions/framework#main' }) }).length, 1);
  assert.equal(refusals({ 'package.json': manifest({ '@nxd-solutions/platform': 'file:../x.tgz' }) }).length, 1);
  assert.deepEqual(refusals({ 'package.json': manifest({ left: 'github:someone/left#main' }) }), []);
  assert.deepEqual(refusals({ 'package-lock.json': lock({ 'node_modules/left': { version: '1.0.0', resolved: 'git+https://x/left.git#abc' } }) }), []);
});

test('Guarantee 1: the repository\'s own source (a workspace link) is not refused', () => {
  assert.deepEqual(refusals({ 'package-lock.json': lock({ 'node_modules/@nxd-solutions/own': { resolved: 'packages/own', link: true } }) }), []);
  assert.deepEqual(refusals({ 'package.json': manifest({ '@nxd-solutions/own': 'workspace:*' }) }), []);
});

test('Guarantee 1: a file, link or workspace specifier passes when it stays inside the repository and is refused when it leaves it, is absolute, or names an archive', () => {
  const dep = (spec) => refusals({ 'package.json': manifest({ '@nxd-solutions/foo': spec }) }).length;
  assert.equal(dep('file:./packages/foo'), 0);
  assert.equal(dep('link:./packages/foo'), 0);
  assert.equal(dep('workspace:*'), 0);
  assert.equal(dep('file:../other-repo/foo'), 1);
  assert.equal(dep('file:/abs/foo'), 1);
  assert.equal(dep('file:./tarballs/foo-1.0.0-alpha.g0a1b2c3.tgz'), 1);
});

test('Guarantee 1: a nested manifest\'s file specifier is resolved against its own folder: a sibling inside the repository passes, one climbing above the root is refused', () => {
  const dep = (file, spec) => refusals({ [file]: manifest({ '@nxd-solutions/foo': spec }) }).length;
  assert.equal(dep('packages/a/package.json', 'file:../b'), 0);
  assert.equal(dep('packages/a/package.json', 'file:../../../outside'), 1);
  assert.equal(dep('packages/a/package.json', 'file:../../..'), 1);
  assert.equal(dep('package.json', 'file:../b'), 1);
});

test('Guarantee 2: a prerelease from the registry is refused, in a manifest and in a lock file; the release passes', () => {
  assert.equal(refusals({ 'package.json': manifest({ '@nxd-solutions/platform': '55.0.0-alpha.1' }) }).length, 1);
  assert.equal(refusals({ 'package-lock.json': lock({ 'node_modules/@nxd-solutions/platform': { version: '55.0.0-alpha.1', resolved: REG } }) }).length, 1);
  assert.deepEqual(refusals({ 'package.json': manifest({ '@nxd-solutions/platform': '55.0.0' }) }), []);
});

test('an unreadable file is a refusal, never a pass', () => {
  assert.equal(refusals({ 'package-lock.json': '{not json' }).length, 1);
});

test('the command line exits 1 naming the dependency and 0 when every dependency is a release', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'main-depends-only-on-releases.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'mdor-'));
  mkdirSync(path.join(dir, 'app'));
  writeFileSync(path.join(dir, 'app', 'package.json'), manifest({ '@nxd-solutions/platform': '55.0.0' }));
  assert.match(execFileSync('node', [script, dir], { encoding: 'utf8' }), /released version/);
  writeFileSync(path.join(dir, 'app', 'package.json'), manifest({ '@nxd-solutions/platform': 'file:../x.tgz' }));
  assert.throws(() => execFileSync('node', [script, dir], { encoding: 'utf8', stdio: 'pipe' }), (e) => e.status === 1 && /@nxd-solutions\/platform/.test(e.stderr));
});

// The promise (NXD-Solutions/.github#508): a built package is recognised by its content, never by how it is referenced.
const ALPHA = { lastRelease: '55.0.0', commit: '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567', branch: 'landed/alpha' };
const builtPkg = JSON.stringify({ name: '@nxd-solutions/foo', version: '55.0.1-alpha.g0a1b2c3', nxdAlpha: ALPHA });
const ownPkg = JSON.stringify({ name: '@nxd-solutions/foo', version: '1.0.0' });

test('#508 Guarantee: a `file:` folder whose package.json carries nxdAlpha is refused, naming that file; the same folder without it passes', () => {
  const app = manifest({ '@nxd-solutions/foo': 'file:./packages/foo' });
  const out = refusals({ 'package.json': app, 'packages/foo/package.json': builtPkg });
  assert.equal(out.length, 1);
  assert.match(out[0], /packages\/foo\/package\.json/);
  assert.match(out[0], /nxdAlpha/);
  assert.deepEqual(refusals({ 'package.json': app, 'packages/foo/package.json': ownPkg }), []);
});

test('#508 Guarantee: a `workspace:` member carrying nxdAlpha is refused; the same member without it passes', () => {
  const app = manifest({ '@nxd-solutions/foo': 'workspace:*' });
  assert.equal(refusals({ 'package.json': app, 'packages/foo/package.json': builtPkg }).length, 1);
  assert.deepEqual(refusals({ 'package.json': app, 'packages/foo/package.json': ownPkg }), []);
});

test('#508 Guarantee: a lock entry with link: true for a folder carrying nxdAlpha is refused; without it, it passes', () => {
  const lk = lock({ 'node_modules/@nxd-solutions/foo': { resolved: 'packages/foo', link: true } });
  assert.equal(refusals({ 'package-lock.json': lk, 'packages/foo/package.json': builtPkg }).length, 1);
  assert.deepEqual(refusals({ 'package-lock.json': lk, 'packages/foo/package.json': ownPkg }), []);
});

test('#508 Mutation: a check that reads only the location or only `file:` specifiers would pass these; a folder nothing references is refused too', () => {
  assert.equal(refusals({ 'packages/foo/package.json': builtPkg }).length, 1);
});
