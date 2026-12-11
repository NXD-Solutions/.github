// Does a review's approval still stand at a later head (NXD-Solutions/.github#470, the review Guarantees of NXD-Solutions/dna#2513)? The landing admission asks this when its latest review
// note approves an earlier head than the pull request's. Pure functions of reads: the note's lines (`**Checked:**`, findings with `**Where:**`), the author's `**Answers:**` comments, and what
// changed since the reviewed head (read by landing-admission.mjs over gh and handed in as `since`). A read that failed is a refusal, never a standing approval.

const lf = (text) => String(text ?? '').replace(/\r\n/g, '\n');

// An entry names what a reviewer checked, or where a finding applies: a path or glob (`*` within a folder, `**` across folders, `?` one character, a trailing `/` a folder), or a markdown
// file's section, `path#Heading`.
export function parseEntry(raw) {
  const text = String(raw).trim().replace(/^`+|`+$/g, '').trim();
  if (text === '') return null;
  const hash = text.indexOf('#');
  if (hash > 0) {
    const heading = text.slice(hash + 1).replace(/^#+/, '').trim();
    return heading === '' ? { path: text.slice(0, hash).trim() } : { path: text.slice(0, hash).trim(), heading };
  }
  return { path: text };
}

const parseEntries = (line) => line.split(',').map(parseEntry).filter(Boolean);

// null: no `**Checked:**` line (the exact-head rule stands). { whole: true }, or { entries }.
export function parseChecked(body) {
  const line = /^\*\*Checked:\*\*[ \t]*(.+?)[ \t]*$/m.exec(lf(body))?.[1];
  if (!line) return null;
  if (line.replace(/^`+|`+$/g, '').trim().toLowerCase() === 'whole') return { whole: true };
  const entries = parseEntries(line);
  return entries.length === 0 ? null : { entries };
}

// Each finding of a note: a line opening `**F<n>` (`**F1 — read, not run:**`), and the `**Where:**` line before the next finding. A finding with no Where names nothing.
export function parseFindings(body) {
  const findings = [];
  for (const line of lf(body).split('\n')) {
    const head = /^[ \t>*-]*\*\*(F\d+)\b/.exec(line);
    if (head) { findings.push({ id: head[1], where: [] }); continue; }
    const where = /^[ \t>*-]*\*\*Where:\*\*[ \t]*(.+?)[ \t]*$/.exec(line);
    if (where && findings.length > 0) findings[findings.length - 1].where.push(...parseEntries(where[1]));
  }
  return findings;
}

// The author's answers: comments of the pull request's own session, posted after the note, each with a literal `**Answers:** F<n>, <commit>` line.
export function parseAnswers(comments, { afterId, session, sessionOf }) {
  const answers = [];
  for (const c of comments ?? []) {
    if (!(c.id > afterId) || session === null || sessionOf(c.body) !== session) continue;
    for (const m of lf(c.body).matchAll(/^\*\*Answers:\*\*[ \t]*(F\d+)[ \t]*,[ \t]*([0-9a-fA-F]{7,40})\b/gm)) answers.push({ id: m[1], commit: m[2].toLowerCase() });
  }
  return answers;
}

const escapeRe = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
export function matchesPath(entryPath, file) {
  if (entryPath.endsWith('/')) return file.startsWith(entryPath);
  const re = entryPath.split('**').map((part) => escapeRe(part).replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*');
  return new RegExp(`^${re}$`).test(file);
}

// The headings named per file, for the reader to compare a file's sections at the two heads.
export function headingTargets(entries) {
  const byPath = new Map();
  for (const e of entries) if (e.heading) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e.heading]);
  return [...byPath].map(([path, headings]) => ({ path, headings }));
}

// A markdown section is its heading line down to the line before the next heading of the same or a shallower level; a deeper heading is inside it. Fenced code is not scanned for headings.
function sectionLines(text, heading) {
  const lines = lf(text).split('\n');
  const want = heading.trim().toLowerCase();
  const inside = new Set();
  let fenced = false; let found = false; let level = null;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; if (level !== null) inside.add(i); return; }
    const h = fenced ? null : /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (h) {
      if (level !== null && h[1].length <= level) level = null;
      if (level === null && h[2].trim().toLowerCase() === want) { level = h[1].length; found = true; }
    }
    if (level !== null) inside.add(i);
  });
  return { lines, inside, found };
}

// before / after: the file's text at the reviewed head and at the present one (null: absent there). found: every named heading exists at the reviewed head, so a mistyped heading names
// nothing and the caller treats the file as whole. sectionChanged: a named section differs. outsideChanged: the file differs anywhere outside the named sections.
export function sectionDiff(before, after, headings) {
  if (before === null || after === null) return { found: false, sectionChanged: true, outsideChanged: true };
  const split = (text) => {
    const parts = headings.map((h) => sectionLines(text, h));
    const inside = new Set(parts.flatMap((p) => [...p.inside]));
    const lines = lf(text).split('\n');
    return { found: parts.every((p) => p.found), inside: lines.filter((_, i) => inside.has(i)).join('\n'), outside: lines.filter((_, i) => !inside.has(i)).join('\n') };
  };
  const b = split(before); const a = split(after);
  return { found: b.found, sectionChanged: b.inside !== a.inside, outsideChanged: b.outside !== a.outside };
}

const sectionsOf = (since, file) => since.sections?.[file] ?? { found: false, sectionChanged: true, outsideChanged: true };

// The files a change since the reviewed head touched, among those the entries name (`whole` names every file).
function touched(checked, since) {
  if (checked.whole) return [...since.files];
  return since.files.filter((file) => checked.entries.some((e) => {
    if (!matchesPath(e.path, file)) return false;
    if (!e.heading) return true;
    const s = sectionsOf(since, file);
    return !s.found || s.sectionChanged;
  }));
}

// A changed file lies in what the findings name: a path or glob entry covers it; a section entry covers it only while nothing outside the named sections of that file changed.
function covered(entries, since, file) {
  const named = entries.filter((e) => matchesPath(e.path, file));
  if (named.some((e) => !e.heading)) return true;
  if (named.length === 0) return false;
  const s = sectionsOf(since, file);
  return s.found && !s.outsideChanged;
}

// null: the approval stands at the present head. Otherwise the reason it does not, for the comment.
// since: { error } when the read failed, else { ancestor, commits (the pull request's own commits after the reviewed head), files (the paths those commits changed), sections }.
export function standsFailure({ note, notes, session, sessionOf, since }) {
  const checked = parseChecked(note.body);
  if (checked === null) return 'its approval is at an earlier head and its note has no "**Checked:**" line, so only an approval at the head counts';
  if (!since) return 'what changed since the reviewed head was not read, and an approval is never taken to stand on a read that was not made';
  if (since.error) return `what changed since the reviewed head could not be read (${since.error}), and an approval is never taken to stand on a read that failed`;
  if (!since.ancestor) return 'the reviewed head is not an ancestor of the pull request\'s head (a rewritten history is read as new work), so it needs a new review';
  const findings = parseFindings(note.body);
  const answers = parseAnswers(notes, { afterId: note.id, session, sessionOf });
  const answered = (f) => answers.some((a) => a.id === f.id && since.commits.some((sha) => sha.toLowerCase().startsWith(a.commit)));
  // The first path: every change lies outside what the reviewer checked, whatever the findings (NXD-Solutions/.github#492).
  const within = touched(checked, since);
  if (within.length === 0) return null;
  // The second path: every change lies in what an answered finding's **Where:** names.
  const answeredFindings = findings.filter(answered);
  const named = answeredFindings.flatMap((f) => f.where);
  if (answeredFindings.length > 0 && since.files.every((file) => covered(named, since, file))) return null;
  const open = findings.filter((f) => !answered(f)).map((f) => f.id);
  const unanswered = open.length === 0 ? '' : `; ${open.join(', ')} of its note ${open.length === 1 ? 'is' : 'are'} not answered on the pull request: a literal "**Answers:** F<n>, <commit>" line from the author's session, naming a commit made after the review`;
  return `a change since the reviewed head lies within what the reviewer checked: ${within.join(', ')}; it needs a new review${unanswered}`;
}
