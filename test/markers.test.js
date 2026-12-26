// test/markers.test.js
'use strict';
const assert = require('assert');
const m = require('../src/lib/markers');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
const B = '<!-- BEGIN x -->', E = '<!-- END x -->';
const NEW = `${B}\nNEW\n${E}`;

check('no markers -> none', () => {
  assert.deepStrictEqual(m.scanBlocks('# hi\n', B, E), { status: 'none', blocks: 0 });
  const r = m.replaceBlocks('# hi\n', B, E, NEW);
  assert.strictEqual(r.status, 'none'); assert.strictEqual(r.text, '# hi\n');
});
check('one block is replaced, surroundings kept', () => {
  const r = m.replaceBlocks(`pre\n${B}\nOLD\n${E}\npost\n`, B, E, NEW);
  assert.strictEqual(r.status, 'ok'); assert.strictEqual(r.blocks, 1);
  assert.strictEqual(r.text, `pre\n${NEW}\npost\n`);
});
check('output always ends each record with \\n (awk semantics)', () => {
  assert.strictEqual(m.replaceBlocks(`${B}\nOLD\n${E}`, B, E, NEW).text, `${NEW}\n`);
});
check('two blocks both replaced and counted', () => {
  const r = m.replaceBlocks(`${B}\n1\n${E}\nmid\n${B}\n2\n${E}\n`, B, E, NEW);
  assert.strictEqual(r.blocks, 2); assert.strictEqual(r.text, `${NEW}\nmid\n${NEW}\n`);
});
check('markers match after CR-strip and space/tab trim', () => {
  assert.strictEqual(m.scanBlocks(`  ${B}\t\r\nx\r\n${E} \r\n`, B, E).status, 'ok');
});
check('inline marker in prose is not a marker', () => {
  assert.strictEqual(m.scanBlocks(`see ${B} here\n`, B, E).status, 'none');
});
check('END before BEGIN is malformed', () => {
  assert.strictEqual(m.scanBlocks(`${E}\n${B}\n${E}\n`, B, E).status, 'malformed');
});
check('nested BEGIN is malformed', () => {
  assert.strictEqual(m.scanBlocks(`${B}\n${B}\n${E}\n`, B, E).status, 'malformed');
});
check('unterminated BEGIN is malformed and text untouched', () => {
  const t = `${B}\nx\n`;
  const r = m.replaceBlocks(t, B, E, NEW);
  assert.strictEqual(r.status, 'malformed'); assert.strictEqual(r.text, t);
});
check('BOM before BEGIN on record 1 is tolerated and preserved', () => {
  const r = m.replaceBlocks(`\uFEFF${B}\nOLD\n${E}\n`, B, E, NEW);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.text, `\uFEFF${NEW}\n`);
});
check('BOM then spaces before BEGIN on record 1 is tolerated', () => {
  assert.strictEqual(m.scanBlocks(`\uFEFF  ${B}\nx\n${E}\n`, B, E).status, 'ok');
});
check('BOM before a marker on a later record is NOT tolerated', () => {
  assert.strictEqual(m.scanBlocks(`${B}\nx\n\uFEFF${E}\n`, B, E).status, 'malformed');
});
check('BOM before a non-marker first line survives replacement', () => {
  const r = m.replaceBlocks(`\uFEFF# t\n${B}\nOLD\n${E}\n`, B, E, NEW);
  assert.strictEqual(r.text, `\uFEFF# t\n${NEW}\n`);
});
check('$ sequences in the block are literal', () => {
  assert.ok(m.replaceBlocks(`${B}\n${E}\n`, B, E, `${B}\n$& $1\n${E}`).text.includes('$& $1'));
});
check('extractBlock returns first block with canonical markers, or null', () => {
  assert.strictEqual(m.extractBlock(`pre\n  ${B}\nx\n${E}\npost`, B, E), `${B}\nx\n${E}`);
  assert.strictEqual(m.extractBlock('none\n', B, E), null);
});

// Trimming and link matching must give what these regular expressions give, in linear time.
// The limit is far above the usual few ms, for slow machines; quadratic code takes about a minute.
const LONG = 400000;
const fast = (name, fn) => check(`${name} in linear time`, () => {
  const start = process.hrtime.bigint();
  fn();
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 10000, `${ms} ms`);
});
// Every text of up to `max` characters from `chars`.
function* texts(chars, max) {
  let level = [''];
  for (let n = 0; n <= max; n++) {
    yield* level;
    level = level.flatMap((t) => chars.map((c) => t + c));
  }
}
check('norm gives the same as the trimming expression', () => {
  const old = (r) => r.replace(/\r$/, '').replace(/^[ \t]+|[ \t]+$/g, '');
  for (const t of texts([' ', '\t', 'a', '\r', '\u00a0'], 6)) assert.strictEqual(m.norm(t, 1), old(t), JSON.stringify(t));
});
fast('norm', () => m.norm(`a${' '.repeat(LONG)}b`, 1));
fast('norm (all blank)', () => m.norm(' '.repeat(LONG), 1));

const idx = require('../src/lib/index-section');
check('link targets are the ones the expression finds', () => {
  const old = (l) => (/\]\(([^)\s]+)\)/.exec(l) || [])[1];
  for (const t of texts(['](', 'a', ')', ' '], 7)) assert.strictEqual(idx.linkTarget(t) || undefined, old(t), JSON.stringify(t));
});
check('topOf and normalizeRef give the same as their expressions', () => {
  const oldTop = (r) => r.replace(/\/+$/, '').split('/')[0];
  const oldHash = (r) => r.replace(/^\.\//, '').replace(/#.*$/, '');
  for (const t of texts(['/', 'a', '#', '\u2028', '.'], 6)) {
    assert.strictEqual(idx.topOf(t), oldTop(t), JSON.stringify(t));
    assert.strictEqual(idx.normalizeRef(t), oldHash(t), JSON.stringify(t));
  }
});
fast('linkTarget', () => idx.linkTarget(']('.repeat(LONG)));
fast('topOf', () => idx.topOf(`${'/'.repeat(LONG)}a`));
fast('normalizeRef', () => idx.normalizeRef(`${'#'.repeat(LONG)}\u2028`));
fast('addEntries', () => idx.addEntries(`a${' '.repeat(LONG)}b`, ['x.md']));

console.log(failures ? `\n${failures} FAILURE(S)` : '\nMARKERS OK');
process.exit(failures ? 1 : 0);
