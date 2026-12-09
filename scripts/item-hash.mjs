// item-hash.mjs — the hash of an item's Invariant and Guarantee lines, the one value a phase note's `Hash:` line is compared with (NXD-Solutions/dna#2504, `moving-an-item.md`, *Phase notes*, *The hash*).
// A copy of `dorHash` in NXD-Solutions/dna (`scripts/rules/project-management-core/project-management.md/moveto.mjs`), which the move script and the hub's sweep compute; this repository receives no copy of the
// DNA's scripts, so the function is held here and `verification/item-hash.test.mjs` holds the cases both must agree on, the hashes the DNA's function gave for the same bodies. A change to the form is a change in both.
//
// The first 12 hex characters of the SHA-256 of the body lines that begin, after leading whitespace and one list marker, with `**Invariant:**` or `**Guarantee`, and the `**Case:**` and `**Mutation:**` lines
// under a guarantee (never its `**Explanation:**`), in body order, each with its leading whitespace and list marker removed and its inner whitespace collapsed to single spaces, joined by `\n`.
import { createHash } from 'node:crypto';

export function itemHash(body) {
  let underGuarantee = false;
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n')
    .map((raw) => ({ raw, l: raw.replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?/, '') })) // ONE list marker: `-`, `*`, `+`, or a number then `.` or `)`, each followed by a space
    .filter(({ raw, l }) => {
      if (l.startsWith('**Invariant:**') || l.startsWith('**Guarantee')) { underGuarantee = l.startsWith('**Guarantee'); return true; }
      if (l.startsWith('**Case:**') || l.startsWith('**Mutation:**')) return underGuarantee; // a guarantee's own case and mutation, never one elsewhere
      // A guarantee's block ends at a blank line or at any other line that is not indented; an Explanation line and an indented continuation keep it.
      if (!l.startsWith('**Explanation:**') && !/^\s+\S/.test(raw)) underGuarantee = false;
      return false;
    })
    .map(({ l }) => l.replace(/\s+/g, ' ').trim());
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12);
}
