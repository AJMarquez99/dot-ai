// test/version-line.test.js
'use strict';
const assert = require('assert');
const v = require('../src/lib/version-line');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
const B = '<!-- BEGIN x -->', E = '<!-- END x -->';
const line = (n) => `<!-- .ai-version ${n} -->`;
const block = (n, body = 'text') => `${B}\n${line(n)}\n\n${body}\n\n${E}\n`;
const of = (text) => v.blockVersion(text, B, E);

check('reads the version of a plain block', () => {
  assert.strictEqual(of(`pre\n${block('1.4.0')}post\n`), '1.4.0');
});
check('reads through CRLF, a BOM and indentation', () => {
  assert.strictEqual(of(block('1.4.0').replace(/\n/g, '\r\n')), '1.4.0');
  assert.strictEqual(of(`\uFEFF${B}\n  ${line('1.4.0')}\t\n${E}\n`), '1.4.0');
});
check('reads after a formatter added a blank line and padded tables', () => {
  assert.strictEqual(of(`${B}\n\n${line('1.4.0')}\n\n| a    | b    |\n| ---- | ---- |\n${E}\n`), '1.4.0');
});
check('null without a version line', () => {
  assert.strictEqual(of(`${B}\ntext\n${E}\n`), null);
  assert.strictEqual(of('# no block\n'), null);
});
check('ignores a version line outside the block', () => {
  assert.strictEqual(of(`${line('9.0.0')}\n${B}\ntext\n${E}\n${line('9.0.0')}\n`), null);
});
check('null for a malformed block', () => {
  assert.strictEqual(of(`${B}\n${line('9.0.0')}\n`), null);
  assert.strictEqual(of(`${block('9.0.0')}${E}\n`), null);
});
check('only an exact x.y.z line counts', () => {
  for (const n of ['9.0', '9.0.0-beta', 'v9.0.0', '9.0.0 extra', '9.0.0.1']) {
    assert.strictEqual(of(block(n)), null, n);
  }
  assert.strictEqual(of(`${B}\nsee ${line('9.0.0')}\n${E}\n`), null);
});
check('two blocks give the higher, whichever comes first', () => {
  assert.strictEqual(of(block('1.4.0') + block('1.10.0')), '1.10.0');
  assert.strictEqual(of(block('1.10.0') + block('1.4.0')), '1.10.0');
});
check('compares as numbers, null lowest', () => {
  assert.ok(v.compareVersions('1.10.0', '1.9.0') > 0);
  assert.ok(v.compareVersions('1.9.0', '1.10.0') < 0);
  assert.ok(v.compareVersions(null, '1.4.0') < 0);
  assert.ok(v.compareVersions('1.4.0', null) > 0);
  assert.strictEqual(v.compareVersions('1.4.0', '1.4.0'), 0);
  assert.strictEqual(v.compareVersions(null, null), 0);
});
check('newerThan returns the text version only when it beats the shipped one', () => {
  const newer = (a, b) => v.newerThan(a, b, B, E);
  assert.strictEqual(newer(block('1.10.0'), block('1.9.0')), '1.10.0');
  assert.strictEqual(newer(block('1.4.0'), block('1.4.0')), null);
  assert.strictEqual(newer(block('1.3.0'), block('1.4.0')), null);
  assert.strictEqual(newer(`${B}\ntext\n${E}\n`, block('1.4.0')), null);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nVERSION LINE OK');
process.exit(failures ? 1 : 0);
