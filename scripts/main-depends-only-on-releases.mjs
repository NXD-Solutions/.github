// Refuses a pull request into `main` whose manifest or lock file names an `@nxd-solutions` dependency that is no released version from the package registry
// (NXD-Solutions/.github#505; the rule: `framework-standards.md`, *Distribution*, in NXD-Solutions/dna). Recognised by source, never by the version string alone,
// which a person can edit: a built tarball, a file, a git reference or a URL is refused whatever version it carries; a registry version with a prerelease
// identifier is refused too, since a released version is one tagged from `main`. A dependency on the repository's own source (a workspace link) is not refused, unless the folder it names is a built package: a package.json carrying the `nxdAlpha` field is refused wherever it sits (#508).
// A dependency of any other scope is not this check's. The decision is a pure function of the files read; the file reading and the exit code sit at the bottom.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCOPE = '@nxd-solutions/';
// The package registry released versions are installed from (GitHub Packages, `.github` repo's `publish.yml`).
export const REGISTRY_PREFIX = 'https://npm.pkg.github.com/';
const DEPENDENCY_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const PRERELEASE = /\d-[0-9A-Za-z.-]+(?:\+.*)?$/;

const isScoped = (name) => typeof name === 'string' && name.startsWith(SCOPE);

// A manifest's specifier names a source other than the registry when it is not a version or a range of versions.
export const specifierSource = (spec) => (/^(?:[\^~<>=v\d* |.-]|x\b)/i.test(spec) && !/^(?:https?|git|file|link|github|workspace):/i.test(spec) ? 'registry' : 'other');

// The repository's own source: `workspace:`, or a `file:` / `link:` folder that resolves, against the folder of the manifest naming it, to a place inside the repository root
// (never an absolute path, never above the root). A tarball is a built package even inside the root, so a `file:` naming an archive is no own source.
export function isOwnSource(spec, manifestFile = 'package.json') {
  if (/^workspace:/i.test(spec)) return true;
  const m = /^(?:file|link):(.*)$/i.exec(spec);
  if (!m) return false;
  const target = m[1].replace(/\\/g, '/');
  if (/^(?:\/|[A-Za-z]:|~)/.test(target)) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(manifestFile), target));
  if (resolved === '..' || resolved.startsWith('../')) return false;
  return !/\.(?:tgz|tar|tar\.gz)$/i.test(resolved);
}

export function manifestRefusals(file, manifest) {
  const out = [];
  for (const key of DEPENDENCY_KEYS) {
    for (const [name, spec] of Object.entries(manifest?.[key] ?? {})) {
      if (!isScoped(name)) continue;
      if (isOwnSource(spec, file)) continue; // the repository's own source
      if (specifierSource(spec) !== 'registry') out.push(`${file}: ${key}.${name} is \`${spec}\`, a source other than the package registry`);
      else if (PRERELEASE.test(spec)) out.push(`${file}: ${key}.${name} is \`${spec}\`, a prerelease, which is no released version`);
    }
  }
  return out;
}

// `link: true` is a symlink to a folder of this repository (a workspace member); anything else must have been resolved from the registry.
export function lockRefusals(file, lock) {
  const out = [];
  for (const [key, entry] of Object.entries(lock?.packages ?? {})) {
    const name = key.includes('node_modules/') ? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length) : entry?.name;
    if (!isScoped(name) || !entry) continue;
    if (entry.link === true) continue;
    const resolved = entry.resolved;
    if (typeof resolved !== 'string') out.push(`${file}: ${name}@${entry.version ?? '?'} has no resolved source in the lock file`);
    else if (!resolved.startsWith(REGISTRY_PREFIX)) out.push(`${file}: ${name}@${entry.version ?? '?'} is resolved from \`${resolved}\`, a source other than the package registry`);
    else if (typeof entry.version === 'string' && PRERELEASE.test(entry.version)) out.push(`${file}: ${name}@${entry.version} is a prerelease from the registry, which is no released version`);
  }
  return out;
}

// A built package is recognised by its content: `build-alpha.mjs` stamps an `nxdAlpha` field into the package.json it builds. A committed package.json carrying it is refused
// wherever it sits and however it is referenced (a `file:` or `link:` folder, a `workspace:` member, a lock entry with `link: true`, or by nothing) (NXD-Solutions/.github#508).
export function builtPackageRefusals(file, manifest) {
  return manifest && typeof manifest === 'object' && Object.hasOwn(manifest, 'nxdAlpha')
    ? [`${file}: carries an \`nxdAlpha\` field, so it is a built package, which is no released version`] : [];
}

// files: { '<path>': '<text>' } of every package.json and package-lock.json at the head. An unreadable file is a refusal, never a pass.
export function refusals(files) {
  const out = [];
  for (const [file, text] of Object.entries(files)) {
    let json;
    try { json = JSON.parse(text); } catch { out.push(`${file}: is not valid JSON, so its dependencies cannot be read`); continue; }
    if (path.basename(file) === 'package-lock.json') { out.push(...lockRefusals(file, json)); continue; }
    out.push(...builtPackageRefusals(file, json), ...manifestRefusals(file, json));
  }
  return out;
}

function collect(root, dir = root, found = {}) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) collect(root, full, found);
    else if (name === 'package.json' || name === 'package-lock.json') found[path.relative(root, full).split(path.sep).join('/')] = readFileSync(full, 'utf8');
  }
  return found;
}

function main(root) {
  const failures = refusals(collect(root));
  if (failures.length === 0) { console.log('Every @nxd-solutions dependency is a released version from the package registry.'); return 0; }
  console.error('A pull request into main may depend on a released @nxd-solutions version only (framework-standards.md, Distribution):');
  for (const f of failures) console.error(`- ${f}`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv[2] ?? process.cwd()));
