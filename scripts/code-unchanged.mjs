// Whether a pull request leaves a cluster's code unchanged (NXD-Solutions/.github#494): a pull request into a landing branch is admitted without a pass for such a cluster, on the approval
// admission already requires. Unchanged means each changed file, read with its language's own tokenizer, has the same tokens before and after, comments and whitespace aside. A comment a tool
// reads counts as code; a file the tokenizer cannot read, one on one side only (added, removed, renamed) or with a changed mode, and a promise file count as changed.
// Pure functions of the two trees and the files' text; the tokenizer is TypeScript's own parser, loaded once and passed in, so a missing install makes every file read as changed.

// The file types read: TypeScript and JavaScript, by TypeScript's parser. Every other type counts as changed until a tokenizer is added for it.
const SCRIPT_KINDS = { '.ts': 'TS', '.mts': 'TS', '.cts': 'TS', '.tsx': 'TSX', '.js': 'JS', '.mjs': 'JS', '.cjs': 'JS', '.jsx': 'JSX' };
const extOf = (path) => { const m = /\.[^./]+$/.exec(path); return m ? m[0].toLowerCase() : ''; };
export const readable = (path) => SCRIPT_KINDS[extOf(path)] !== undefined;
const isJavaScript = (path) => ['JS', 'JSX'].includes(SCRIPT_KINDS[extOf(path)]);

// A promise file still takes the test. Admission finds one by a `promises/` folder in its path; a promise a rule names elsewhere is not seen here.
export const isPromiseFile = (path) => /(^|\/)promises\//.test(path);

// The comments a tool reads, kept as code. The list grows when a tool is found; a directive missing from it lands untested, and the candidate's full test still runs the cluster before `main`.
export const DIRECTIVES = [
  /@ts-/, /eslint/i, /tslint/i, /jshint/i, /prettier-ignore/, /biome-ignore/, /deno-/, /stylelint/i, /istanbul/, /\b(c8|v8) ignore/,
  /^\/\/\/\s*<(reference|amd)/, /@jsx/, /@flow/, /__PURE__/, /__NO_SIDE_EFFECTS__/, /webpack/i, /@vite-ignore/, /@license/, /@preserve/, /^\/\*!/,
  /-environment/, /@vitest/, /@jest/, /\bglobals?\s/, /\bexported\s/, /sourceMappingURL/, /sourceURL/, /@refresh/,
];

// Whether a comment is one a tool reads. In a JavaScript file any comment carrying `@` counts: `// @ts-check` makes the type-checker read JSDoc types.
export function isDirective(comment, path) {
  if (isJavaScript(path) && comment.includes('@')) return true;
  return DIRECTIVES.some((pattern) => pattern.test(comment));
}

// The tokens of a file, comments and whitespace aside, directive comments kept; null when the file cannot be read: an unknown type, no tokenizer, or a parse error.
export function tokensOf(ts, path, text) {
  if (!ts || !readable(path) || typeof text !== 'string') return null;
  const kind = ts.ScriptKind[SCRIPT_KINDS[extOf(path)]];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  if ((source.parseDiagnostics ?? []).length > 0) return null;
  const tokens = [];
  // The trivia between two tokens holds only whitespace and comments (a shebang at the start of the file); each comment a tool reads, and the shebang, is kept in place.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, source.languageVariant);
  const trivia = (from, to) => {
    if (to <= from) return;
    scanner.setText(text, from, to - from);
    for (let t = scanner.scan(); t !== ts.SyntaxKind.EndOfFileToken; t = scanner.scan()) {
      const piece = scanner.getTokenText();
      if (t === ts.SyntaxKind.ShebangTrivia) tokens.push(`shebang:${piece}`);
      else if (t === ts.SyntaxKind.SingleLineCommentTrivia || t === ts.SyntaxKind.MultiLineCommentTrivia) { if (isDirective(piece, path)) tokens.push(`directive:${piece}`); }
      else if (t !== ts.SyntaxKind.WhitespaceTrivia && t !== ts.SyntaxKind.NewLineTrivia) throw new Error(`unexpected ${ts.SyntaxKind[t]} between tokens`);
    }
  };
  let end = 0;
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(source);
    if (children.length === 0) {
      const start = node.getStart(source);
      trivia(end, start);
      tokens.push(`${ts.SyntaxKind[node.kind]}:${text.slice(start, node.end)}`);
      end = node.end;
      return;
    }
    for (const child of children) visit(child);
  };
  try { visit(source); } catch { return null; }
  return tokens;
}

// The paths that differ between two trees: entries [{ path, blob, mode }]. A path on one side only is a file added or removed (a rename is both); a changed mode or blob differs too.
export function differing(baseEntries, headEntries) {
  const base = new Map(baseEntries.map((e) => [e.path, e]));
  const head = new Map(headEntries.map((e) => [e.path, e]));
  const out = [];
  for (const path of new Set([...base.keys(), ...head.keys()])) {
    const b = base.get(path); const h = head.get(path);
    if (!b || !h) out.push({ path, kind: b ? 'removed' : 'added' });
    else if (b.mode !== h.mode) out.push({ path, kind: 'mode' });
    else if (b.blob !== h.blob) out.push({ path, kind: 'content', before: b.blob, after: h.blob });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

// Whether one differing path leaves the code unchanged: only a content change to a readable, non-promise file whose tokens are equal. `text(blob)` returns a file's text.
export async function codeUnchanged({ ts, change, text }) {
  if (change.kind !== 'content' || isPromiseFile(change.path) || !readable(change.path) || !ts) return false;
  const before = tokensOf(ts, change.path, await text(change.before));
  const after = tokensOf(ts, change.path, await text(change.after));
  if (before === null || after === null || before.length !== after.length) return false;
  return before.every((token, i) => token === after[i]);
}

// The affected clusters whose code is unchanged: every input of the cluster that differs leaves the code unchanged. `graph[c].inputs` lists the paths the cluster's key reads; a cluster
// whose key changed with no differing input (its test command or the runtime) is changed.
export async function unchangedClusters({ ts, graph, affected, changes, text }) {
  const verdicts = new Map();
  const same = async (change) => { if (!verdicts.has(change.path)) verdicts.set(change.path, await codeUnchanged({ ts, change, text })); return verdicts.get(change.path); };
  const out = [];
  for (const cluster of affected) {
    const inputs = new Set(graph[cluster]?.inputs ?? []);
    const mine = changes.filter((c) => inputs.has(c.path));
    if (mine.length === 0) continue;
    let all = true;
    for (const change of mine) if (!(await same(change))) { all = false; break; }
    if (all) out.push(cluster);
  }
  return out.sort();
}

// TypeScript's parser, or null when it is not installed: then nothing reads as unchanged, and every affected cluster needs its pass.
export async function loadTokenizer() {
  try { const m = await import('typescript'); return m.default ?? m; } catch { return null; }
}
