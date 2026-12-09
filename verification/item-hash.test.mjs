import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemHash } from '../scripts/item-hash.mjs';

// `itemHash` is a copy of `dorHash` in NXD-Solutions/dna (NXD-Solutions/.github#468, finding F7 of NXD-Solutions/dna#2504): the one value a phase note's `Hash:` line is compared with. This repository receives no copy of the
// DNA's scripts, so the cases below are the hashes the DNA's function gave for the same bodies, taken from it on 2026-12-09; a change to the form is a change in both, and one of them failing is the drift showing.

const CASES = {
  plain: [['**The need:** x', '**Invariant:** it holds', '- **Guarantee:** one', '- **Guarantee (b):** two', 'prose'].join('\n'), '8b5c8803500c'],
  nested: [['**The need:** x', '**Invariant:** it holds', '- **Guarantee:** one', '  - **Explanation:** why', '  - **Case:** a case', '  - **Mutation:** a mutation', '**Ruling domains:** dna'].join('\n'), '9dfa7bac1006'],
  markers: [['**Invariant:** it holds', '+ **Guarantee:** one', '\t- **Guarantee (b):** two'].join('\n'), '8b5c8803500c'],
  numbered: ['**Invariant:** it holds\n1. **Guarantee:** one\n  2) **Guarantee (b):** two', '8b5c8803500c'],
  crlf: [['**Invariant:** i', '- **Guarantee:** g', '  - **Case:** c'].join('\r\n'), '5c3ab99514e0'],
  strayCase: [['**Invariant:** i', '- **Guarantee:** g', '', '**Case:** stray'].join('\n'), 'cf29779d258f'],
};

test('the hash is the one the DNA\'s function gives, for each body: list markers, spacing, line endings, a nested Explanation and a stray Case', () => {
  for (const [name, [body, expected]] of Object.entries(CASES)) assert.equal(itemHash(body), expected, name);
});

test('Mutation: a reworded Guarantee, Case or Mutation line changes it; a reworded Explanation or a line elsewhere does not', () => {
  const [nested] = CASES.nested;
  assert.notEqual(itemHash(nested.replace('a mutation', 'a weaker mutation')), CASES.nested[1]);
  assert.notEqual(itemHash(nested.replace('a case', 'another case')), CASES.nested[1]);
  assert.equal(itemHash(nested.replace('why', 'a different why')), CASES.nested[1]);
  assert.equal(itemHash(nested.replace('**The need:** x', '**The need:** y')), CASES.nested[1]);
  assert.match(itemHash(null), /^[0-9a-f]{12}$/, 'an empty body hashes, to the hash of no lines');
});
