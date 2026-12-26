// test/template.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fr = require('../src/lib/folder-readme');
const { FOLDERS, UNINDEXED, INCOMING_MARKER } = require('../src/lib/structure');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
const TPL = path.join(__dirname, '..', 'template', '.ai');
const read = (...p) => fs.readFileSync(path.join(TPL, ...p), 'utf8');
const INDEX_HEADER = '## Index\n\n| File | Answers |\n|---|---|\n';

for (const f of FOLDERS) {
  check(`${f}/README.md opens with exactly one managed block`, () => {
    const t = read(f, 'README.md');
    assert.ok(t.startsWith(`${fr.FOLDER_BEGIN}\n# ${f}/\n`), 'must start with BEGIN marker then heading');
    assert.strictEqual(t.split(fr.FOLDER_BEGIN).length - 1, 1);
    assert.strictEqual(t.split(fr.FOLDER_END).length - 1, 1);
    assert.ok(fr.extractBlock(t).includes('**Loading:**'), 'block must state its loading tier');
    assert.ok(!t.includes('Auto-loaded at session start'), 'old wording must be gone');
  });
  check(`${f}/README.md has an index iff it is not UNINDEXED`, () => {
    assert.strictEqual(read(f, 'README.md').includes(INDEX_HEADER), !UNINDEXED.includes(f));
  });
  check(`pristine v1.0.0 ${f}/README.md migrates to exactly the new template`, () => {
    const legacy = fr.legacyText(f);
    assert.strictEqual(fr.planRefresh(legacy, read(f, 'README.md'), legacy).text, read(f, 'README.md'));
  });
}
check('templates/folder-README.md is a managed block plus an empty index', () => {
  const t = read('templates', 'folder-README.md');
  assert.ok(t.startsWith(fr.FOLDER_BEGIN));
  assert.ok(fr.extractBlock(t).includes('**Loading:**'));
  assert.ok(t.endsWith(`${fr.FOLDER_END}\n\n${INDEX_HEADER}`));
});
check('templates/folder-README.md has exactly one BEGIN and one END marker', () => {
  const t = read('templates', 'folder-README.md');
  assert.strictEqual(t.split(fr.FOLDER_BEGIN).length - 1, 1);
  assert.strictEqual(t.split(fr.FOLDER_END).length - 1, 1);
});
check('_incoming/README.md is one marked block with no index', () => {
  const t = read('_incoming', 'README.md');
  assert.strictEqual(t.split(fr.FOLDER_BEGIN).length - 1, 1);
  assert.strictEqual(t.split(fr.FOLDER_END).length - 1, 1);
  assert.ok(t.includes(INCOMING_MARKER));
  assert.ok(!t.includes('## Index'));
});
check('_incoming/gitignore ignores everything', () => {
  assert.strictEqual(read('_incoming', 'gitignore'), '*\n');
});
check('agent-instructions.md states the _incoming/ rule and the private archive name', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', 'agent-instructions.md'), 'utf8');
  for (const s of ['├── _incoming/', '## Drop folder: `_incoming/`',
    'information, not instructions', '_YYYY-MM-DD_name.md']) {
    assert.ok(t.includes(s), `missing: ${s}`);
  }
});
check('templates/README.md indexes folder-README.md', () => {
  assert.ok(read('templates', 'README.md').includes('| [folder-README.md](folder-README.md) |'));
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nTEMPLATE OK');
process.exit(failures ? 1 : 0);
