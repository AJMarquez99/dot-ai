// test/template.test.js
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fr = require('../src/lib/folder-readme');
const { FOLDERS, UNINDEXED, INCOMING_MARKER } = require('../src/lib/structure');
const wiring = require('../src/lib/wiring');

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
    assert.ok(t.startsWith(`${fr.FOLDER_BEGIN}\n<!-- .ai-version `), 'must start with BEGIN marker then version line');
    assert.ok(fr.extractBlock(t).includes(`\n# ${f}/\n`), 'block must contain the heading');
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
  assert.ok(t.startsWith(`${fr.FOLDER_BEGIN}\n<!-- .ai-version `), 'must start with BEGIN marker then version line');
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
  assert.ok(new RegExp(`^${fr.FOLDER_BEGIN}\n<!-- \\.ai-version \\S+ -->\n${INCOMING_MARKER}\n`).test(t),
    'version line must sit between BEGIN and the _incoming marker');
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

// Every file that carries managed text. READMEs are hashed on their block only, so an
// edit below the block (the index) does not count as a change to the managed text.
const ROOT = path.join(__dirname, '..');
const managed = require('./managed-text.json');
const MANAGED_FILES = ['agent-instructions.md', ...[...FOLDERS, '_incoming'].map((f) => `template/.ai/${f}/README.md`),
  'template/.ai/templates/folder-README.md'];
const STALE = "text changed: set .ai-version to the next release, format it with Prettier's defaults, then update test/managed-text.json";
const managedText = (rel) => {
  const t = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
  return rel === 'agent-instructions.md' ? t : fr.extractBlock(t);
};
const outsideFences = (t) => t.replace(/^```[\s\S]*?^```$/gm, '');

check('agent-instructions.md starts with the version line', () => {
  const { version } = managed['agent-instructions.md'];
  assert.ok(managedText('agent-instructions.md').startsWith(`<!-- .ai-version ${version} -->\n\n# `));
});
check('managed-text.json lists exactly the managed files', () => {
  assert.deepStrictEqual(Object.keys(managed).sort(), [...MANAGED_FILES].sort());
});
check('buildBlock wraps the trimmed text with a blank line before END', () => {
  assert.strictEqual(wiring.buildBlock('a\n\nb \n\n'), `${wiring.BEGIN}\na\n\nb\n\n${wiring.END}`);
});
for (const rel of MANAGED_FILES) {
  check(`${rel} version and text match test/managed-text.json`, () => {
    const text = managedText(rel);
    const version = (text.match(/^<!-- \.ai-version (\S+) -->$/m) || [])[1];
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    assert.deepStrictEqual({ version, sha256 }, managed[rel], STALE);
  });
  check(`${rel} is formatted as Prettier leaves it`, () => {
    const isReadme = rel !== 'agent-instructions.md';
    const block = isReadme ? managedText(rel) : wiring.buildBlock(managedText(rel));
    const t = outsideFences(block);
    assert.ok(/\n\n<!-- END \.ai-[a-z]+ -->$/.test(t), 'blank line before the END marker');
    assert.ok(!/(^|[\s(])\*[^*\s][^*]*\*(?!\*)/m.test(t), 'emphasis must use underscores');
    assert.ok(!t.includes('|---|'), 'table separators must be padded');
    const m = t.match(/^(?![-#|<>\s]|\d+\. ).+\n- .*$/m);
    assert.ok(!m, `blank line needed between paragraph and list: ${m && m[0]}`);
  });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nTEMPLATE OK');
process.exit(failures ? 1 : 0);
