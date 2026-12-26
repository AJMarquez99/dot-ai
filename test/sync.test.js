// test/sync.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-sync-')); }
function runSync(cwd, args = []) {
  execFileSync(process.execPath, [CLI, 'sync', ...args], { cwd, stdio: 'ignore' });
}
const exists = (...p) => fs.existsSync(path.join(...p));
const shippedText = (...p) => fs.readFileSync(path.join(__dirname, '..', 'template', '.ai', ...p), 'utf8');

// Every path under dir with its content (null for a folder).
function tree(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => {
      const p = path.join(rel, e.name);
      return e.isDirectory() ? [[p, null], ...tree(dir, p)] : [[p, fs.readFileSync(path.join(dir, p), 'utf8')]];
    });
}
const PRISTINE = tmp(); runSync(PRISTINE);

// Stale folder: non-manifest, only an untouched README/.gitignore of ours -> removed.
let d = tmp();
runSync(d); // scaffold first
fs.mkdirSync(path.join(d, '.ai', 'oldfolder'));
fs.writeFileSync(path.join(d, '.ai', 'oldfolder', 'README.md'), shippedText('data', 'README.md'));
fs.writeFileSync(path.join(d, '.ai', 'oldfolder', '.gitignore'), shippedText('gitignore'));
runSync(d);
check('removes stale folder with only README/.gitignore', () => {
  assert.ok(!exists(d, '.ai', 'oldfolder'), 'oldfolder should be gone');
});

// Only what nobody wrote anything in is removed, and doctor and --dry-run agree.
const SHIPPED = shippedText('data', 'README.md');
const BLOCK_ONLY = `${SHIPPED.split('<!-- END .ai-folder -->')[0]}<!-- END .ai-folder -->\n`;
const V1 = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'legacy-readmes', 'notes.md'), 'utf8');
for (const [name, files, removed] of [
  ['an empty folder', {}, true],
  ['an untouched README', { 'README.md': SHIPPED }, true],
  ['an untouched README with CRLF line endings', { 'README.md': SHIPPED.replace(/\n/g, '\r\n') }, true],
  ['an untouched managed block alone', { 'README.md': BLOCK_ONLY }, true],
  ['the v1.0.0 README', { 'README.md': V1 }, true],
  ['an unfilled folder-README.md', { 'README.md': shippedText('templates', 'folder-README.md') }, true],
  ['an empty .gitignore', { '.gitignore': '' }, true],
  ['a shipped .gitignore', { 'README.md': SHIPPED, '.gitignore': shippedText('context', 'gitignore') }, true],
  ['a README of the user', { 'README.md': '# My own docs\n\ntext\n' }, false],
  ['an empty README', { 'README.md': '' }, false],
  ['text after the v1.0.0 README', { 'README.md': `${V1}\nmine\n` }, false],
  ['text before the block', { 'README.md': `mine\n${SHIPPED}` }, false],
  ['text after the block', { 'README.md': `${BLOCK_ONLY}\nmine\n` }, false],
  ['text inside the block', { 'README.md': SHIPPED.replace('# data/', '# docs/') }, false],
  ['a filled index', { 'README.md': `${SHIPPED}| [a.md](a.md) | mine |\n` }, false],
  ['a changed .gitignore', { 'README.md': SHIPPED, '.gitignore': '_*\nmine\n' }, false],
  ['another file', { 'README.md': SHIPPED, '.DS_Store': '' }, false],
  ['a folder in it', { 'README.md': SHIPPED, 'sub/x': '' }, false],
]) {
  check(`sync ${removed ? 'removes' : 'keeps'} an unshipped folder with ${name}`, () => {
    const dd = tmp();
    fs.cpSync(path.join(PRISTINE, '.ai'), path.join(dd, '.ai'), { recursive: true });
    const docs = path.join(dd, '.ai', 'docs');
    fs.mkdirSync(docs);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(docs, f)), { recursive: true });
      fs.writeFileSync(path.join(docs, f), text);
    }
    const go = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dd, encoding: 'utf8', env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1' } }).stderr;
    const before = tree(docs);
    assert.strictEqual(go('doctor').includes('stale folder (sync-removable): docs/'), removed);
    assert.strictEqual(go('sync', '--recursive').includes('remove docs/'), removed);
    assert.strictEqual(go('sync', '--dry-run').includes('would remove stale folder: docs'), removed);
    assert.deepStrictEqual(tree(docs), before);
    assert.strictEqual(go('sync').includes('removed stale folder: docs'), removed);
    if (removed) assert.ok(!fs.existsSync(docs)); else assert.deepStrictEqual(tree(docs), before);
  });
}
check('a file that appears while a folder is removed survives', () => {
  const dd = tmp();
  fs.cpSync(path.join(PRISTINE, '.ai'), path.join(dd, '.ai'), { recursive: true });
  const docs = path.join(dd, '.ai', 'docs');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'README.md'), SHIPPED);
  const real = fs.unlinkSync;
  fs.unlinkSync = (f) => { fs.writeFileSync(path.join(docs, 'new.md'), 'mine'); real(f); };
  let r;
  try {
    r = require('../src/lib/log').quietly(() => require('../src/commands/sync').run({
      cwd: dd, templateAiDir: path.join(__dirname, '..', 'template', '.ai'),
      instructionsPath: path.join(__dirname, '..', 'agent-instructions.md'), dry: false, global: false,
    }));
  } finally { fs.unlinkSync = real; }
  assert.strictEqual(fs.readFileSync(path.join(docs, 'new.md'), 'utf8'), 'mine');
  assert.deepStrictEqual(r.result, { status: 'ok', changes: [] });
  assert.ok(r.lines.includes('  kept: docs/ (something was added to it)'), r.lines.join('\n'));
});

// Folder with user content -> kept.
d = tmp();
runSync(d);
fs.mkdirSync(path.join(d, '.ai', 'oldfolder'));
fs.writeFileSync(path.join(d, '.ai', 'oldfolder', 'note.md'), 'real content\n');
runSync(d);
check('keeps non-manifest folder that has user content', () => {
  assert.ok(exists(d, '.ai', 'oldfolder', 'note.md'), 'user content must survive');
});

// _-prefixed folder -> never touched even if only README.
d = tmp();
runSync(d);
fs.mkdirSync(path.join(d, '.ai', '_scratch'));
fs.writeFileSync(path.join(d, '.ai', '_scratch', 'README.md'), '# mine\n');
runSync(d);
check('never removes a _-prefixed folder', () => {
  assert.ok(exists(d, '.ai', '_scratch'), '_scratch must survive');
});

// Manifest folder that happens to be empty -> kept (it's canonical).
d = tmp();
runSync(d);
runSync(d); // knowledge/ has only its README; must NOT be removed
check('keeps canonical folder (only README) ', () => {
  assert.ok(exists(d, '.ai', 'knowledge'), 'canonical knowledge/ must survive');
});

// Block resync: an existing convention block is rewritten to latest instructions.
d = tmp();
runSync(d);
fs.writeFileSync(path.join(d, 'CLAUDE.md'),
  '# mine\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\nKEEP-ME\n');
runSync(d);
check('resyncs an existing local convention block', () => {
  const txt = fs.readFileSync(path.join(d, 'CLAUDE.md'), 'utf8');
  assert.ok(!txt.includes('OLD'), 'stale block body should be replaced');
  assert.ok(txt.includes('KEEP-ME'), 'content after END must survive');
  assert.ok(txt.match(/BEGIN \.ai-convention/g).length === 1, 'no duplicate block');
});

// Block resync does NOT touch a block-less file.
d = tmp();
runSync(d);
fs.writeFileSync(path.join(d, 'GEMINI.md'), '# just mine\nno block here\n');
const before = fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8');
runSync(d);
check('leaves block-less config untouched', () => {
  assert.strictEqual(fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8'), before);
});

// --global resyncs the home-dir block; without --global it is left alone.
d = tmp();
const gHome = tmp();
fs.mkdirSync(path.join(gHome, '.claude'), { recursive: true });
const claudeGlobal = path.join(gHome, '.claude', 'CLAUDE.md');
fs.writeFileSync(claudeGlobal, '# user\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n');
execFileSync(process.execPath, [CLI, 'sync'], { cwd: d, stdio: 'ignore', env: { ...process.env, HOME: gHome } });
check('sync without --global leaves home block untouched', () => {
  assert.ok(fs.readFileSync(claudeGlobal, 'utf8').includes('OLD'), 'home block should be untouched');
});
execFileSync(process.execPath, [CLI, 'sync', '--global'], { cwd: d, stdio: 'ignore', env: { ...process.env, HOME: gHome } });
check('sync --global resyncs the home block', () => {
  const txt = fs.readFileSync(claudeGlobal, 'utf8');
  assert.ok(!txt.includes('OLD'), 'home block should be resynced');
  assert.ok(txt.match(/BEGIN \.ai-convention/g).length === 1, 'no duplicate');
});

// Folder README managed blocks.
const TPL_DIR = path.join(__dirname, '..', 'template', '.ai');
const tplReadme = (f) => fs.readFileSync(path.join(TPL_DIR, f, 'README.md'), 'utf8');
const legacyReadme = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'legacy-readmes', `${f}.md`), 'utf8');
const readme = (dir, f) => path.join(dir, '.ai', f, 'README.md');
const seed = (dir, f, text) => {
  fs.mkdirSync(path.join(dir, '.ai', f), { recursive: true });
  fs.writeFileSync(readme(dir, f), text);
};

d = tmp();
runSync(d);
check('fresh sync writes the current template READMEs', () => {
  assert.strictEqual(fs.readFileSync(readme(d, 'knowledge'), 'utf8'), tplReadme('knowledge'));
});

d = tmp();
seed(d, 'knowledge', legacyReadme('knowledge'));
runSync(d);
check('sync migrates a pristine v1.0.0 README to the managed template', () => {
  assert.strictEqual(fs.readFileSync(readme(d, 'knowledge'), 'utf8'), tplReadme('knowledge'));
});

d = tmp();
seed(d, 'knowledge', `${legacyReadme('knowledge')}\n## Index\n\n| File | Answers |\n|---|---|\n| [a.md](a.md) | mine |\n`);
runSync(d);
check('migration keeps an existing index below the block', () => {
  const t = fs.readFileSync(readme(d, 'knowledge'), 'utf8');
  assert.ok(t.startsWith('<!-- BEGIN .ai-folder -->'), t);
  assert.ok(t.includes('| [a.md](a.md) | mine |'));
  assert.ok(!t.includes('Auto-loaded at session start'));
});

d = tmp();
runSync(d);
fs.writeFileSync(readme(d, 'guidelines'),
  fs.readFileSync(readme(d, 'guidelines'), 'utf8').replace('**Loading:**', 'STALE') + '| [g.md](g.md) | mine |\n');
runSync(d);
check('sync refreshes a stale block and keeps rows outside it', () => {
  const t = fs.readFileSync(readme(d, 'guidelines'), 'utf8');
  assert.ok(!t.includes('STALE') && t.includes('**Loading:**'));
  assert.ok(t.includes('| [g.md](g.md) | mine |'));
});

d = tmp();
const custom = '# guidelines/\n\nMy own intro — hand-written.\n';
seed(d, 'guidelines', custom);
const res = spawnSync(process.execPath, [CLI, 'sync'], { cwd: d, encoding: 'utf8' });
check('sync leaves a customized README untouched and reports it', () => {
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(fs.readFileSync(readme(d, 'guidelines'), 'utf8'), custom);
  assert.ok(res.stderr.includes('skip (customized README, no managed block)'), res.stderr);
});

d = tmp();
seed(d, 'guidelines', 'My banner\n\n<!-- BEGIN .ai-folder -->\nOLD\n<!-- END .ai-folder -->\n');
runSync(d);
check('sync refreshes a stale block preceded by user prose, keeping the prose', () => {
  const t = fs.readFileSync(readme(d, 'guidelines'), 'utf8');
  assert.ok(t.startsWith('My banner\n\n'), t);
  assert.ok(!t.includes('OLD'), t);
  assert.ok(t.includes('<!-- BEGIN .ai-folder -->'), t);
});

d = tmp();
seed(d, 'knowledge', legacyReadme('knowledge'));
runSync(d);
const snap = (dir) => fs.readdirSync(path.join(dir, '.ai')).filter((f) => fs.existsSync(readme(dir, f)))
  .map((f) => fs.readFileSync(readme(dir, f), 'utf8')).join('\0');
const first = snap(d);
runSync(d);
check('second sync is a no-op for READMEs (idempotent)', () => {
  assert.strictEqual(snap(d), first);
});

d = tmp();
seed(d, 'knowledge', legacyReadme('knowledge'));
runSync(d, ['--dry-run']);
check('sync --dry-run does not rewrite READMEs', () => {
  assert.strictEqual(fs.readFileSync(readme(d, 'knowledge'), 'utf8'), legacyReadme('knowledge'));
});

// #8: CRLF README with a stale block is refreshed and stays CRLF
d = tmp();
runSync(d);
const crlfStale = fs.readFileSync(readme(d, 'guidelines'), 'utf8').replace('**Loading:**', 'STALE').replace(/\n/g, '\r\n');
fs.writeFileSync(readme(d, 'guidelines'), crlfStale);
runSync(d);
check('sync refreshes a CRLF README and keeps CRLF', () => {
  const t = fs.readFileSync(readme(d, 'guidelines'), 'utf8');
  assert.ok(!t.includes('STALE') && t.includes('**Loading:**'));
  assert.ok(!/(^|[^\r])\n/.test(t), 'no bare LF may remain');
});
// Review focus: a current CRLF README is left byte-for-byte alone
d = tmp();
runSync(d);
const crlfCurrent = fs.readFileSync(readme(d, 'knowledge'), 'utf8').replace(/\n/g, '\r\n');
fs.writeFileSync(readme(d, 'knowledge'), crlfCurrent);
const resCrlf = spawnSync(process.execPath, [CLI, 'sync'], { cwd: d, encoding: 'utf8' });
check('sync leaves a current CRLF README untouched', () => {
  assert.strictEqual(fs.readFileSync(readme(d, 'knowledge'), 'utf8'), crlfCurrent);
  assert.ok(!/README block: \.ai\/knowledge/.test(resCrlf.stderr), resCrlf.stderr);
});
// #9: duplicate blocks → all refreshed + warning
d = tmp();
runSync(d);
const blk = fs.readFileSync(readme(d, 'notes'), 'utf8').match(/<!-- BEGIN \.ai-folder -->[\s\S]*?<!-- END \.ai-folder -->/)[0];
fs.writeFileSync(readme(d, 'notes'), `${blk.replace('**Loading:**', 'STALE')}\n\nmine\n\n${blk}\n`);
const resDup = spawnSync(process.execPath, [CLI, 'sync'], { cwd: d, encoding: 'utf8' });
check('sync refreshes duplicate blocks and warns', () => {
  const t = fs.readFileSync(readme(d, 'notes'), 'utf8');
  assert.ok(!t.includes('STALE') && t.includes('mine'));
  assert.ok(/warning: 2 managed blocks in .*notes\/README\.md/.test(resDup.stderr), resDup.stderr);
});

// #3 regression guard: block text with $-patterns is injected literally
d = tmp();
const wiring = require('../src/lib/wiring');
const cfg = path.join(d, 'CLAUDE.md');
fs.writeFileSync(cfg, '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n');
wiring.inject(cfg, '<!-- BEGIN .ai-convention -->\ncost $& and $1\n<!-- END .ai-convention -->', false);
check('inject writes $-patterns literally', () => {
  assert.ok(fs.readFileSync(cfg, 'utf8').includes('cost $& and $1'));
});

// #15: sync and bare init refuse to run inside a .ai/ layer
d = tmp();
fs.mkdirSync(path.join(d, '.ai'));
for (const args of [['sync'], ['init', '--no-md'], ['--no-md']]) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: path.join(d, '.ai'), encoding: 'utf8' });
  check(`'${args.join(' ')}' inside .ai/ is refused (exit 2, no nested .ai/)`, () => {
    assert.strictEqual(res.status, 2, res.stderr);
    assert.ok(res.stderr.includes('inside a .ai/ layer'), res.stderr);
    assert.ok(!fs.existsSync(path.join(d, '.ai', '.ai')));
  });
}

// _incoming/ is create-once: sync never adds to or changes an existing one, except
// the managed block of a README carrying the dot-ai:_incoming marker.
const incoming = (dir, ...p) => path.join(dir, '.ai', '_incoming', ...p);
const sync = (cwd) => spawnSync(process.execPath, [CLI, 'sync'], { cwd, encoding: 'utf8' });

d = tmp();
runSync(d);
const scaffoldOnly = () => fs.readdirSync(incoming(d)).sort()
  .map((n) => [n, fs.readFileSync(incoming(d, n), 'utf8')]);
const afterFirst = scaffoldOnly();
runSync(d);
check('two syncs keep an _incoming/ holding only scaffold files', () => {
  assert.deepStrictEqual(afterFirst.map(([n]) => n), ['.gitignore', 'README.md']);
  assert.deepStrictEqual(scaffoldOnly(), afterFirst);
});

d = tmp();
fs.mkdirSync(incoming(d), { recursive: true });
fs.writeFileSync(incoming(d, 'data.csv'), 'a,b\n');
runSync(d);
check('sync leaves an existing _incoming/ with only data.csv unchanged', () => {
  assert.deepStrictEqual(fs.readdirSync(incoming(d)), ['data.csv']);
  assert.strictEqual(fs.readFileSync(incoming(d, 'data.csv'), 'utf8'), 'a,b\n');
});

d = tmp();
const userReadme = fs.readFileSync(path.join(TPL_DIR, 'templates', 'folder-README.md'), 'utf8')
  .replace(/^# .*$/m, '# _incoming/');
fs.mkdirSync(incoming(d), { recursive: true });
fs.writeFileSync(incoming(d, 'README.md'), userReadme);
const resUser = sync(d);
check('sync leaves an unmarked _incoming/README.md alone and silent', () => {
  assert.strictEqual(resUser.status, 0, resUser.stderr);
  assert.strictEqual(fs.readFileSync(incoming(d, 'README.md'), 'utf8'), userReadme);
  assert.ok(!resUser.stderr.split('\n').some((l) => l.includes('_incoming/README.md')), resUser.stderr);
});

d = tmp();
runSync(d);
const shipped = fs.readFileSync(path.join(TPL_DIR, '_incoming', 'README.md'), 'utf8');
fs.writeFileSync(incoming(d, 'README.md'), shipped.replace('A holding area', 'STALE'));
runSync(d);
check('sync refreshes a stale marked _incoming/README.md', () => {
  assert.strictEqual(fs.readFileSync(incoming(d, 'README.md'), 'utf8'), shipped);
});

d = tmp();
fs.mkdirSync(path.join(d, '.ai'));
fs.symlinkSync(path.join(d, 'nowhere'), incoming(d));
const resDangling = sync(d);
check('sync leaves a dangling _incoming symlink alone', () => {
  assert.strictEqual(resDangling.status, 0, resDangling.stderr);
  assert.strictEqual(fs.readlinkSync(incoming(d)), path.join(d, 'nowhere'));
  assert.ok(!exists(d, 'nowhere'));
});

d = tmp();
runSync(d);
fs.rmSync(incoming(d, 'README.md'));
fs.mkdirSync(incoming(d, 'README.md'));
const staleCfg = path.join(d, 'CLAUDE.md');
fs.writeFileSync(staleCfg, '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n');
const resDir = sync(d);
check('sync treats an _incoming/README.md directory as unmanaged and carries on', () => {
  assert.strictEqual(resDir.status, 0, resDir.stderr);
  assert.ok(!fs.readFileSync(staleCfg, 'utf8').includes('OLD'), 'block should be resynced');
  assert.ok(fs.statSync(incoming(d, 'README.md')).isDirectory());
});

// No downgrades: rules newer than the shipped ones are never replaced.
const newerBlock = '# mine\n<!-- BEGIN .ai-convention -->\n<!-- .ai-version 9.0.0 -->\nNEWER\n<!-- END .ai-convention -->\n';
const oldBlock = '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n';
const syncAt = (cwd, args = [], env = {}) => spawnSync(process.execPath, [CLI, 'sync', ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
// A project with work pending: a missing folder, a stale folder and a stale block.
function pending() {
  const dir = tmp();
  runSync(dir);
  fs.rmSync(path.join(dir, '.ai', 'audits'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.ai', 'oldfolder'));
  fs.writeFileSync(path.join(dir, '.ai', 'oldfolder', 'README.md'), shippedText('data', 'README.md'));
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), oldBlock);
  return dir;
}
const newerReadme = (dir, f) => fs.writeFileSync(readme(dir, f),
  fs.readFileSync(readme(dir, f), 'utf8').replace(/\.ai-version [\d.]+/, '.ai-version 9.0.0'));

for (const [name, make] of [
  ['CLAUDE.md', (dir) => fs.writeFileSync(path.join(dir, 'CLAUDE.md'), newerBlock)],
  ['knowledge/README.md', (dir) => newerReadme(dir, 'knowledge')],
  ['_incoming/README.md', (dir) => newerReadme(dir, '_incoming')],
]) {
  for (const args of [[], ['--dry-run'], ['--global']]) {
    d = pending();
    make(d);
    const home = tmp();
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), oldBlock);
    const was = [tree(d), tree(home)];
    const r = syncAt(d, args, { HOME: home });
    const homeUpdated = args.includes('--global'); // the user-level files are not the project's
    check(`sync ${args.join(' ')} with a newer ${name} leaves the project alone and exits 1`, () => {
      assert.strictEqual(r.status, 1, r.stderr);
      assert.ok(r.stderr.includes('  newer rules (9.0.0) \u2014 upgrade dot-ai; nothing changed in this project\n'), r.stderr);
      assert.ok(!r.stderr.includes('Done'), r.stderr);
      assert.deepStrictEqual(tree(d), was[0]);
      if (!homeUpdated) return assert.deepStrictEqual(tree(home), was[1]);
      const cfg = path.join(home, '.claude', 'CLAUDE.md');
      assert.ok(r.stderr.endsWith(`  updated block in: ${cfg}\n`), r.stderr);
      assert.ok(!fs.readFileSync(cfg, 'utf8').includes('OLD'));
    });
  }
}

d = pending();
seed(d, '_incoming', '<!-- BEGIN .ai-folder -->\n<!-- .ai-version 9.0.0 -->\nmine\n<!-- END .ai-folder -->\n');
const resMine = syncAt(d);
check('an unmarked _incoming/README.md never counts as newer', () => {
  assert.strictEqual(resMine.status, 0, resMine.stderr);
  assert.ok(exists(d, '.ai', 'audits'));
});

d = pending();
const gNewer = tmp();
fs.mkdirSync(path.join(gNewer, '.claude'));
const homeCfg = path.join(gNewer, '.claude', 'CLAUDE.md');
fs.writeFileSync(homeCfg, newerBlock);
const resHome = syncAt(d, ['--global'], { HOME: gNewer });
check('sync --global with only a newer home file syncs the project, skips that file, exits 1', () => {
  assert.strictEqual(resHome.status, 1, resHome.stderr);
  assert.ok(resHome.stderr.includes(`  skip: ${homeCfg} has newer rules (9.0.0) \u2014 upgrade dot-ai\n`), resHome.stderr);
  assert.strictEqual(fs.readFileSync(homeCfg, 'utf8'), newerBlock);
  assert.ok(!fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8').includes('OLD'));
  assert.ok(exists(d, '.ai', 'audits') && !exists(d, '.ai', 'oldfolder'));
  assert.ok(resHome.stderr.endsWith('\nDone, except files with newer rules.\n'), resHome.stderr);
  assert.ok(!resHome.stderr.includes('Done.'), resHome.stderr);
});

// Folders this version doesn't ship: a newer dot-ai may have added them.
const unknownFolder = (dir, text) => seed(dir, 'future', text);
for (const args of [[], ['--dry-run']]) {
  d = pending();
  unknownFolder(d, '<!-- BEGIN .ai-folder -->\n<!-- .ai-version 9.0.0 -->\n# future/\n<!-- END .ai-folder -->\n');
  const was = tree(d);
  const r = syncAt(d, args);
  check(`sync ${args.join(' ')} keeps a README-only unknown folder with newer rules and exits 1`, () => {
    assert.strictEqual(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('  newer rules (9.0.0) \u2014 upgrade dot-ai; nothing changed in this project\n'), r.stderr);
    assert.deepStrictEqual(tree(d), was);
    assert.ok(exists(d, '.ai', 'future', 'README.md'));
  });
}

d = pending();
const mineReadme = fs.readFileSync(path.join(TPL_DIR, 'templates', 'folder-README.md'), 'utf8');
unknownFolder(d, mineReadme);
fs.writeFileSync(path.join(d, '.ai', 'future', 'note.md'), 'mine\n');
fs.mkdirSync(path.join(d, '.ai', 'bare'));
fs.writeFileSync(path.join(d, '.ai', 'bare', 'note.md'), 'no README\n');
fs.writeFileSync(path.join(d, '.ai', 'loose.md'), 'a file\n');
const resOwn = syncAt(d);
check('a user folder made from templates/folder-README.md does not block sync', () => {
  assert.ok(/\.ai-version /.test(mineReadme), 'the template README carries a version');
  assert.strictEqual(resOwn.status, 0, resOwn.stderr);
  assert.ok(exists(d, '.ai', 'audits') && !exists(d, '.ai', 'oldfolder'));
  assert.strictEqual(fs.readFileSync(readme(d, 'future'), 'utf8'), mineReadme);
  assert.strictEqual(fs.readFileSync(path.join(d, '.ai', 'future', 'note.md'), 'utf8'), 'mine\n');
});

d = tmp();
const wired = path.join(d, 'CLAUDE.md');
fs.writeFileSync(wired, newerBlock);
const resWire = spawnSync(process.execPath, [CLI, 'wire', '--claude', '--no-plans'], { cwd: d, encoding: 'utf8' });
check('wire leaves a newer block alone, says so and exits 0', () => {
  assert.strictEqual(resWire.status, 0, resWire.stderr);
  assert.ok(resWire.stderr.includes('  skip: CLAUDE.md has newer rules (9.0.0) \u2014 upgrade dot-ai\n'), resWire.stderr);
  assert.strictEqual(fs.readFileSync(wired, 'utf8'), newerBlock);
});

// Root and Windows can read a mode-000 file, so there is nothing to test there.
if (process.platform !== 'win32' && process.getuid() !== 0) {
  for (const args of [[], ['--dry-run']]) {
    d = pending();
    unknownFolder(d, 'secret\n');
    fs.chmodSync(readme(d, 'future'), 0o000);
    const r = syncAt(d, args);
    check(`sync ${args.join(' ')} carries on past an unreadable unknown README and keeps its folder`, () => {
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(exists(d, '.ai', 'future', 'README.md'));
      assert.ok(!r.stderr.includes('stale folder: future'), r.stderr);
      assert.strictEqual(exists(d, '.ai', 'audits'), !args.length); // the rest still syncs
      assert.ok(r.stderr.includes('stale folder: oldfolder'), r.stderr);
    });
  }
}

d = pending();
fs.symlinkSync(path.join(d, 'nowhere'), path.join(d, '.ai', 'broken'));
const resBroken = syncAt(d);
check('sync skips a dangling link in .ai/', () => {
  assert.strictEqual(resBroken.status, 0, resBroken.stderr);
  assert.strictEqual(fs.readlinkSync(path.join(d, '.ai', 'broken')), path.join(d, 'nowhere'));
  assert.ok(!fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8').includes('OLD'), 'the run should finish');
});

// sync.run reports what it changed (dry: what it would change).
const syncCmd = require('../src/commands/sync');
function quiet(fn) {
  const orig = console.error;
  console.error = () => {};
  try { return fn(); } finally { console.error = orig; }
}
const run = (cwd, dry) => quiet(() => syncCmd.run({
  cwd, templateAiDir: TPL_DIR, instructionsPath: path.join(__dirname, '..', 'agent-instructions.md'), dry, global: false,
}));

d = pending();
seed(d, 'knowledge', legacyReadme('knowledge'));
fs.writeFileSync(readme(d, 'notes'), fs.readFileSync(readme(d, 'notes'), 'utf8').replace('**Loading:**', 'STALE'));
fs.symlinkSync('GEMINI.md', path.join(d, 'AGENTS.md')); // one file under two names counts once
const expected = [
  { kind: 'add', path: path.join(d, '.ai', 'audits', 'README.md') },
  { kind: 'update', path: readme(d, 'knowledge') },
  { kind: 'update', path: readme(d, 'notes') },
  { kind: 'remove', path: path.join(d, '.ai', 'oldfolder') },
  { kind: 'update', path: path.join(d, 'GEMINI.md') },
];
const byPath = (list) => [...list].sort((a, b) => (a.path < b.path ? -1 : 1));
const untouched = tree(d);
const dryRes = run(d, true);
check('a dry run reports every change and writes nothing', () => {
  assert.strictEqual(dryRes.status, 'ok');
  assert.deepStrictEqual(byPath(dryRes.changes), byPath(expected));
  assert.deepStrictEqual(tree(d), untouched);
});
const realRes = run(d, false);
check('a real run reports the same changes', () => {
  assert.deepStrictEqual(realRes, { status: 'ok', changes: dryRes.changes });
});
check('a run with nothing to do reports no changes', () => {
  assert.deepStrictEqual(run(d, false), { status: 'ok', changes: [] });
  assert.deepStrictEqual(run(d, true), { status: 'ok', changes: [] });
});
newerReadme(d, 'notes');
check('a refused run returns the newer version and no changes', () => {
  assert.deepStrictEqual(run(d, false), { status: 'newer', changes: [], newer: '9.0.0' });
});

check('inject reports what it did, or would do', () => {
  const f = path.join(tmp(), 'CLAUDE.md');
  const block = '<!-- BEGIN .ai-convention -->\n<!-- .ai-version 1.3.1 -->\nx\n<!-- END .ai-convention -->';
  const go = (dry) => quiet(() => wiring.inject(f, block, dry));
  assert.strictEqual(go(true), 'appended');
  assert.strictEqual(go(false), 'appended');
  assert.strictEqual(go(false), 'unchanged');
  fs.writeFileSync(f, oldBlock);
  assert.strictEqual(go(true), 'updated');
  assert.strictEqual(go(false), 'updated');
  fs.writeFileSync(f, '<!-- BEGIN .ai-convention -->\n<!-- .ai-version 9.0.0 -->\n');
  assert.strictEqual(go(false), 'malformed');
  fs.writeFileSync(f, newerBlock);
  assert.strictEqual(go(true), 'newer');
  assert.strictEqual(go(false), 'newer');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), newerBlock);
});

// A link directly under .ai/, or a folder's README.md that is one, belongs to the
// user: a cloned project could point it anywhere.
d = tmp();
runSync(d);
const OLD_README = '<!-- BEGIN .ai-folder -->\nOLD\n<!-- END .ai-folder -->\nmine\n';
const NEWER_README = OLD_README.replace('OLD', '<!-- .ai-version 9.0.0 -->');
const incomingMarker = '<!-- dot-ai:_incoming -->\n';
const LINKED = {
  'a folder to outside': (dd, out) => { fs.writeFileSync(path.join(out, 'README.md'), OLD_README); return ['knowledge', out]; },
  'a folder with newer rules': (dd, out) => { fs.writeFileSync(path.join(out, 'README.md'), NEWER_README); return ['knowledge', out]; },
  'an empty folder': (dd, out) => ['context', out],
  'a folder inside the project': (dd, out) => {
    fs.rmdirSync(out); fs.mkdirSync(path.join(dd, 'docs')); fs.symlinkSync(path.join(dd, 'docs'), out);
    fs.writeFileSync(path.join(dd, 'docs', 'README.md'), OLD_README); return ['notes', '../docs'];
  },
  'a README': (dd, out) => { fs.writeFileSync(path.join(out, 'r.md'), OLD_README); return ['data/README.md', path.join(out, 'r.md')]; },
  'a dangling README': (dd, out) => ['data/README.md', path.join(out, 'nowhere')],
  'a dangling folder': (dd, out) => ['plans', path.join(out, 'nowhere')],
  'an unshipped folder': (dd, out) => { fs.writeFileSync(path.join(out, 'README.md'), '# x\n'); return ['oldfolder', out, true]; },
  '_incoming/': (dd, out) => { fs.writeFileSync(path.join(out, 'README.md'), incomingMarker + OLD_README); return ['_incoming', out, true]; },
  'the _incoming/ README': (dd, out) => { fs.writeFileSync(path.join(out, 'r.md'), incomingMarker + OLD_README); return ['_incoming/README.md', path.join(out, 'r.md'), true]; },
};
for (const [name, plant] of Object.entries(LINKED)) {
  check(`sync never writes through a link: ${name}`, () => {
    const dd = fs.realpathSync(tmp()), out = fs.realpathSync(tmp());
    fs.cpSync(d, dd, { recursive: true });
    const [rel, target, silent] = plant(dd, out);
    const link = path.join(dd, '.ai', rel);
    fs.rmSync(link, { recursive: true, force: true });
    fs.symlinkSync(target, link);
    const contents = () => [out, path.join(dd, 'docs')].filter((p) => fs.existsSync(p))
      .map((p) => fs.readdirSync(p).map((f) => [f, fs.readFileSync(path.join(p, f), 'utf8')]));
    const before = contents();
    for (const args of [['--dry-run'], []]) {
      const r = syncAt(dd, args);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.deepStrictEqual(contents(), before);
      assert.strictEqual(fs.readlinkSync(link), target);
      const lines = r.stderr.split('\n').filter((l) => l.includes(`.ai/${rel}`));
      if (!silent) assert.deepStrictEqual(lines, [`  skip (link): .ai/${rel}`]);
      assert.ok(!/would|updated|removed|add:/.test(r.stderr), r.stderr);
    }
  });
}
// root reads a mode-000 folder anyway, and Windows has no such mode.
if (process.platform !== 'win32' && process.getuid() !== 0) {
  check('sync skips a folder it cannot read and finishes', () => {
    const dd = tmp();
    const locked = path.join(dd, '.ai', 'locked');
    fs.mkdirSync(locked, { recursive: true });
    fs.chmodSync(locked, 0o000);
    try {
      const r = syncAt(dd);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(r.stderr.endsWith('\nDone.\n'), r.stderr);
      assert.ok(fs.existsSync(locked));
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });
}
check('sync changes nothing through an .ai/ that is itself a link, and updates config files', () => {
  const real = fs.realpathSync(tmp());
  runSync(real);
  fs.rmSync(path.join(real, '.ai', 'archive'), { recursive: true });
  fs.mkdirSync(path.join(real, '.ai', 'oldfolder'));
  fs.writeFileSync(path.join(real, '.ai', 'notes', 'README.md'), OLD_README);
  fs.writeFileSync(path.join(real, '.ai', 'data', 'README.md'), NEWER_README); // not this project's to refuse for
  const before = tree(real);
  const other = path.join(fs.realpathSync(tmp()), 'other');
  fs.mkdirSync(other);
  const HERE = 'run dot-ai where the real folder is', TURN = 'make .ai the real folder and link the other place to it';
  for (const [target, shown, say] of [[path.join(real, '.ai'), path.join(real, '.ai'), HERE], [other, other, TURN], ['nowhere', 'nowhere', TURN]]) {
    const dd = tmp();
    fs.symlinkSync(target, path.join(dd, '.ai'));
    fs.writeFileSync(path.join(dd, 'CLAUDE.md'), oldBlock);
    const dry = syncAt(dd, ['--dry-run']);
    const r = syncAt(dd);
    for (const { status, stderr } of [dry, r]) {
      assert.strictEqual(status, 0, stderr);
      assert.ok(stderr.includes(`\n  skip (link): .ai -> ${shown} \u2014 ${say}\n`), stderr);
    }
    assert.deepStrictEqual(tree(real), before);
    assert.ok(!exists(dd, 'nowhere'));
    assert.ok(!fs.readFileSync(path.join(dd, 'CLAUDE.md'), 'utf8').includes('OLD'));
  }
});

// A file-system error is one line and exit 1, never a stack trace.
if (process.platform !== 'win32' && process.getuid() !== 0) {
  const cli = (cwd, args, home) => spawnSync(process.execPath, [CLI, ...args],
    { cwd, encoding: 'utf8', env: { ...process.env, HOME: home || tmp() } });
  const failsWith = (r, start) => {
    assert.strictEqual(r.status, 1, r.stderr);
    assert.ok(!/\n\s+at /.test(r.stderr), r.stderr);
    const last = r.stderr.trimEnd().split('\n').pop();
    assert.ok(last.startsWith(start), r.stderr);
    assert.strictEqual(r.stderr.split('EACCES').length, 2, r.stderr);
  };
  const base = tmp();
  runSync(base);
  const copy = () => { const dd = tmp(); fs.cpSync(base, dd, { recursive: true }); return dd; };
  const withMode = (file, mode, fn) => {
    const was = fs.statSync(file).mode;
    fs.chmodSync(file, mode);
    try { fn(); } finally { fs.chmodSync(file, was); }
  };
  for (const cmd of ['sync', 'init']) {
    check(`${cmd} with an unreadable shipped folder says so in one line`, () => {
      const dd = copy();
      withMode(path.join(dd, '.ai', 'notes'), 0, () => failsWith(cli(dd, [cmd]), `${cmd}: failed \u2014 EACCES`));
      fs.rmSync(path.join(dd, '.ai', 'archive'), { recursive: true }); // added before the failure
      withMode(path.join(dd, '.ai', 'notes'), 0, () => failsWith(cli(dd, [cmd]), `${cmd}: failed part-way \u2014 EACCES`));
    });
  }
  check('sync with an unreadable shipped README changes nothing and says so in one line', () => {
    const dd = copy();
    fs.rmSync(path.join(dd, '.ai', 'archive'), { recursive: true });
    withMode(readme(dd, 'notes'), 0, () => failsWith(cli(dd, ['sync']), 'sync: failed \u2014 EACCES'));
    assert.ok(!exists(dd, '.ai', 'archive'));
  });
  check('no command counts as init', () => {
    const dd = tmp();
    withMode(dd, 0o555, () => failsWith(cli(dd, ['--no-md']), 'init: failed \u2014 EACCES'));
  });
  check('wire says whether an earlier file was written', () => {
    const dd = tmp(), home = tmp();
    const file = path.join(dd, 'GEMINI.md');
    fs.writeFileSync(file, oldBlock);
    withMode(file, 0o444, () => {
      failsWith(cli(dd, ['wire', '--gemini'], home), 'wire: failed \u2014 EACCES');
      failsWith(cli(dd, ['wire', '--claude', '--gemini'], home), 'wire: failed part-way \u2014 EACCES');
    });
  });
  check('sync --global counts an updated project as part-way', () => {
    const dd = copy(), home = tmp();
    fs.writeFileSync(path.join(dd, 'CLAUDE.md'), oldBlock);
    const file = path.join(home, '.claude', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, oldBlock);
    withMode(file, 0o444, () => failsWith(cli(dd, ['sync', '--global'], home), 'sync: failed part-way \u2014 EACCES'));
  });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nSYNC OK');
process.exit(failures ? 1 : 0);
