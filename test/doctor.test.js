// test/doctor.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { CLI, tmp, scaffold, gitInit, doctorErr, addRow, incomingDir, incomingFile } = require('./doctor-fixtures');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
function doctor(cwd) {
  try {
    const buf = execFileSync(process.execPath, [CLI, 'doctor'],
      { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    return { ok: true, stderr: buf ? buf.toString() : '' };
  } catch (e) { return { ok: false, stderr: (e.stderr || '').toString() }; }
}

let d = tmp(); scaffold(d);
check('doctor passes on a fresh scaffold (exit 0)', () => {
  const r = doctor(d);
  assert.ok(r.ok, `expected exit 0, got stderr:\n${r.stderr}`);
});

d = tmp(); scaffold(d);
fs.rmSync(path.join(d, '.ai', 'lessons'), { recursive: true, force: true });
check('doctor flags a missing folder (exit 1)', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/lessons/.test(r.stderr), 'should name the missing folder');
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', '.gitignore'), '# no rule here\n');
check('doctor flags a .gitignore missing the _* rule', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/_\*/.test(r.stderr), 'should mention the _* rule');
});

d = tmp(); scaffold(d);
fs.mkdirSync(path.join(d, '.ai', 'bogus'));
fs.writeFileSync(path.join(d, '.ai', 'bogus', 'README.md'), fs.readFileSync(path.join(d, '.ai', 'data', 'README.md')));
check('doctor reports a stale non-canonical folder', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/bogus/.test(r.stderr), 'should name the stale folder');
});

d = tmp();
check('doctor errors when no .ai/ exists', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
});

// Cascade-aware: doctor mentions an ancestor .ai/ when one exists.
const home2 = tmp();
fs.mkdirSync(path.join(home2, '.ai'));
const proj2 = path.join(home2, 'proj');
fs.mkdirSync(proj2, { recursive: true });
execFileSync(process.execPath, [CLI, 'sync'], { cwd: proj2, stdio: 'ignore' });
check('doctor reports an ancestor .ai/ in the cascade', () => {
  const res = spawnSync(process.execPath, [CLI, 'doctor'],
    { cwd: proj2, encoding: 'utf8', env: { ...process.env, HOME: home2 } });
  const out = (res.stdout || '') + (res.stderr || '');
  assert.ok(out.includes(path.join(home2, '.ai')), 'should mention the ancestor ~/.ai in the cascade');
});

// --- _* rule: verified against git, not read from a file ---------------------
d = tmp(); scaffold(d);
check('doctor reports a non-repo as a state, not a failure (exit 0)', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, `expected exit 0 outside a repo, got:\n${r.stderr}`);
  assert.ok(/not a git repository/.test(r.stderr), 'should say the _* rule is inert here');
});

d = tmp(); gitInit(d); scaffold(d);
check('doctor verifies the _* rule is actually in force inside a repo', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, `expected exit 0, got:\n${r.stderr}`);
  assert.ok(/verified in force/.test(r.stderr), 'should confirm git ignores _-prefixed paths');
});

d = tmp(); gitInit(d); scaffold(d);
fs.rmSync(path.join(d, '.ai', '.gitignore'));
check('doctor flags a _* rule that is not in force', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/NOT in force/.test(r.stderr), 'should report the rule as not in force, not merely missing');
});

d = tmp(); gitInit(d); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', '_secret.md'), 'token\n');
execFileSync('git', ['add', '-f', '.ai/knowledge/_secret.md'], { cwd: d, stdio: 'ignore' });
check('doctor flags a force-added _-prefixed path that git already tracks', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/tracked by git, so the _\* rule does not apply to it/.test(r.stderr), 'should name the tracked _-prefixed path');
  assert.ok(/_secret\.md/.test(r.stderr), 'should name the file');
  assert.ok(/git rm --cached/.test(r.stderr), 'should hint the git-side fix');
});

// A git error is not "no repository": reporting it as one repeats the false
// all-clear this check exists to remove.
d = tmp(); gitInit(d); scaffold(d);
check('doctor reports a git error as unverifiable, not as a non-repo', () => {
  const r = doctorErr(d, { GIT_DIR: path.join(d, 'nonexistent', '.git') });
  assert.ok(!/not a git repository —/.test(r.stderr), `must not claim a non-repo:\n${r.stderr}`);
  assert.ok(/\u2717 could not check the _\* rule/.test(r.stderr), `should say it could not check:\n${r.stderr}`);
  assert.ok(!r.ok, 'should exit non-zero');
});

d = tmp(); gitInit(d); scaffold(d);
fs.appendFileSync(path.join(d, '.ai', '.gitignore'), '!_*\n');
check('doctor names a later negating line in .ai/.gitignore as the cause', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/NOT in force/.test(r.stderr), r.stderr);
  assert.ok(/later negating line in \.ai\/\.gitignore/.test(r.stderr), `should point at .ai/.gitignore:\n${r.stderr}`);
  assert.ok(!/parent \.gitignore/.test(r.stderr), 'a parent .gitignore cannot override .ai/.gitignore');
});

d = tmp(); scaffold(d);
fs.mkdirSync(path.join(d, '.ai', '.ai', 'knowledge'), { recursive: true });
check('doctor flags a nested .ai/.ai/', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/nested \.ai\/\.ai\/ found/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
fs.mkdirSync(path.join(d, '.ai', '.ai'), { recursive: true });
check('doctor reports an empty nested .ai/.ai/ once, not also as a stale folder', () => {
  const r = doctor(d);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(/nested \.ai\/\.ai\/ found/.test(r.stderr), r.stderr);
  assert.ok(!/stale folder \(sync-removable\): \.ai\//.test(r.stderr), r.stderr);
});

// --- 1.2.0: index checks
d = tmp(); scaffold(d);
check('fresh scaffold: no index warnings at all', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  assert.ok(!/TODO: describe|unlisted|index entry/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', 'new.md'), 'x\n');
check('unlisted file is a to-do, exit 0, naming the index command', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, `unlisted must not fail:\n${r.stderr}`);
  assert.ok(r.stderr.includes("  · 1 unlisted file(s) in knowledge/ — run 'dot-ai index'\n"), r.stderr);
  assert.ok(!r.stderr.includes('new.md'), r.stderr);
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', 'new.md'), 'x\n');
execFileSync(process.execPath, [CLI, 'index'], { cwd: d, stdio: 'ignore' });
check('TODO: describe rows are a counted warning, exit 0', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  assert.ok(/· 1 TODO: describe row\(s\) in knowledge\/README\.md/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
addRow(d, 'knowledge', '| [gone.md](gone.md) | x |');
check('stale entry fails', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok); assert.ok(/✗ stale index entry: gone\.md \(knowledge\/README\.md\)/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', '_s.md'), 'x\n');
addRow(d, 'knowledge', '| [_s.md](_s.md) | x |');
check('_ entry in README.md fails', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok); assert.ok(/✗ private entry in public index: _s\.md \(knowledge\/README\.md\)/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
addRow(d, 'knowledge', '| `gone.md` (local) | x |');
check('(local) row for an absent file is not stale', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
});

d = tmp(); gitInit(d); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', '.gitignore'), 'loc.md\n');
fs.writeFileSync(path.join(d, '.ai', 'knowledge', 'loc.md'), 'x\n');
addRow(d, 'knowledge', '| [loc.md](loc.md) | x |');
check('linked row to a gitignored file fails', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok); assert.ok(/✗ linked entry is gitignored: loc\.md \(knowledge\/README\.md\)/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
{
  const f = path.join(d, '.ai', 'knowledge', 'README.md');
  const t = fs.readFileSync(f, 'utf8');
  const blk = t.slice(t.indexOf('<!-- BEGIN .ai-folder -->'), t.indexOf('<!-- END .ai-folder -->') + '<!-- END .ai-folder -->'.length);
  fs.writeFileSync(f, `${t}\n${blk}\n`);
}
check('duplicate managed blocks fail', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok); assert.ok(/✗ 2 managed blocks in knowledge\/README\.md — remove the extras by hand/.test(r.stderr), r.stderr);
});

d = tmp(); gitInit(d); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'knowledge', 'z.md'), 'x\n');
check('doctor with a broken GIT_DIR still runs index checks without crashing', () => {
  const r = doctorErr(d, { GIT_DIR: path.join(d, 'nonexistent', '.git') });
  assert.ok(/1 unlisted file\(s\) in knowledge\//.test(r.stderr), r.stderr);
});

// --- 1.2.0: plans-only layers, .ai/.ai file
d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
check('nearest plans-only layer: only that problem is reported', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  assert.ok(/✗ plans-only \.ai\/ layer: .*\.ai — likely created by a relative plansDirectory/.test(r.stderr), r.stderr);
  assert.ok(!/missing folder/.test(r.stderr), `structural noise should be suppressed:\n${r.stderr}`);
  assert.ok(!/has \d+ file/.test(r.stderr), r.stderr);
});

d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
fs.writeFileSync(path.join(d, '.ai', 'plans', 'p.md'), 'x\n');
fs.writeFileSync(path.join(d, '.ai', '.DS_Store'), '');
check('plans-only with files says to keep them; .DS_Store ignored', () => {
  const r = doctorErr(d);
  assert.ok(/plans\/ has 1 file\(s\) — keep them before removing/.test(r.stderr), r.stderr);
});

d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
fs.mkdirSync(path.join(d, 'proj')); scaffold(path.join(d, 'proj'));
check('ancestor plans-only layer is flagged from a real project', () => {
  const r = doctorErr(path.join(d, 'proj'));
  assert.ok(!r.ok);
  assert.ok(r.stderr.includes(`plans-only .ai/ layer: ${path.join(d, '.ai')}`), r.stderr);
});

d = tmp(); scaffold(d);
check('a scaffolded layer is not plans-only', () => {
  assert.ok(!/plans-only/.test(doctorErr(d).stderr));
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', '.ai'), 'oops\n');
check('a FILE named .ai/.ai gets its own wording', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  assert.ok(/stray file \.ai\/\.ai inside the layer — remove it/.test(r.stderr), r.stderr);
  assert.ok(!/nested \.ai\/\.ai\/ found/.test(r.stderr), r.stderr);
});

// --- final fix wave: footer for plans-only problems, malformed folder block
d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
check('nearest stray only: no sync hint', () => {
  const r = doctorErr(d);
  assert.ok(/1 problem\(s\) found\./.test(r.stderr), r.stderr);
  assert.ok(!r.stderr.includes("Run 'dot-ai sync'"), r.stderr);
});

d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
fs.mkdirSync(path.join(d, 'proj')); scaffold(path.join(d, 'proj'));
check('ancestor stray only: no sync hint', () => {
  const r = doctorErr(path.join(d, 'proj'));
  assert.ok(/plans-only/.test(r.stderr), r.stderr);
  assert.ok(!r.stderr.includes("Run 'dot-ai sync'"), r.stderr);
});

d = tmp(); fs.mkdirSync(path.join(d, '.ai', 'plans'), { recursive: true });
fs.mkdirSync(path.join(d, 'proj')); scaffold(path.join(d, 'proj'));
fs.rmSync(path.join(d, 'proj', '.ai', 'lessons'), { recursive: true });
check('ancestor stray + nearest problem: sync hint, nearest check and stray line all shown', () => {
  const r = doctorErr(path.join(d, 'proj'));
  assert.ok(r.stderr.includes("Run 'dot-ai sync'"), r.stderr);
  assert.ok(r.stderr.includes('missing folder: lessons/'), r.stderr);
  assert.ok(r.stderr.includes('plans-only .ai/ layer'), r.stderr);
});

d = tmp(); scaffold(d);
fs.appendFileSync(path.join(d, '.ai', 'knowledge', 'README.md'), '\n<!-- BEGIN .ai-folder -->\n');
check('malformed .ai-folder block is reported', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  assert.ok(r.stderr.includes('knowledge/README.md has an incomplete or malformed .ai-folder block — fix it by hand'), r.stderr);
});

d = tmp();
fs.mkdirSync(path.join(d, '.ai'));
fs.symlinkSync(path.join(d, 'nowhere'), path.join(d, '.ai', 'plans'));
check('dangling plans symlink does not crash doctor', () => {
  const r = doctorErr(d);
  assert.ok(!/TypeError|ENOENT/.test(r.stderr), r.stderr);
  assert.ok(!/at .*doctor\.js/.test(r.stderr), r.stderr);
  assert.ok(!r.stderr.includes('plans-only'), r.stderr);
});

// --- 1.3.0: files waiting in _incoming/
const WAITING = /waiting in _incoming\//;
const quiet = (dd) => {
  const r = doctorErr(dd);
  assert.ok(r.ok, `expected exit 0, got:\n${r.stderr}`);
  assert.ok(!WAITING.test(r.stderr), r.stderr);
};

d = tmp(); scaffold(d);
incomingFile(d, 'a.csv');
incomingFile(d, '_b.txt');
fs.mkdirSync(path.join(incomingDir(d), 'set'));
incomingFile(d, path.join('set', 'one.txt'));
incomingFile(d, path.join('set', 'two.txt'));
check('doctor counts top-level entries waiting in _incoming/ (exit 0)', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  assert.ok(r.stderr.includes('  \u00b7 3 item(s) waiting in _incoming/\n'), r.stderr);
  assert.ok(r.stderr.indexOf('waiting in _incoming/') < r.stderr.indexOf('✓ structure is fine — 1 thing(s) to tidy up'), r.stderr);
});

fs.rmSync(path.join(d, '.ai', 'lessons'), { recursive: true });
check('the waiting note also prints beside problems, without counting as one', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  assert.ok(r.stderr.includes('3 item(s) waiting in _incoming/'), r.stderr);
  assert.ok(r.stderr.includes('\n1 problem(s) found.'), r.stderr);
});

d = tmp(); scaffold(d);
incomingFile(d, 'a.csv');
const nested = path.join(d, 'proj');
fs.mkdirSync(nested);
scaffold(nested);
check('only the nearest layer is counted', () => quiet(nested));

d = tmp(); scaffold(d);
check('fresh scaffold: nothing waiting', () => quiet(d));

d = tmp(); scaffold(d);
for (const n of ['.DS_Store', 'README.md', 'CLAUDE.md', 'GEMINI.md', 'AGENTS.md']) incomingFile(d, n);
check('dotfiles, README and instruction files are not counted', () => quiet(d));

d = tmp(); scaffold(d);
fs.rmSync(incomingDir(d), { recursive: true, force: true });
check('missing _incoming/ is silent', () => quiet(d));

d = tmp(); scaffold(d);
fs.rmSync(incomingDir(d), { recursive: true, force: true });
fs.writeFileSync(incomingDir(d), 'x\n');
check('_incoming as a plain file is silent', () => quiet(d));

d = tmp(); scaffold(d);
fs.rmSync(incomingDir(d), { recursive: true, force: true });
fs.symlinkSync(path.join(d, 'nowhere'), incomingDir(d));
check('_incoming as a dangling symlink is silent', () => quiet(d));

// sync adds nothing through a link, so doctor must not ask for it.
const linkTo = (dd, rel, target) => {
  fs.rmSync(path.join(dd, '.ai', rel), { recursive: true, force: true });
  fs.symlinkSync(target, path.join(dd, '.ai', rel));
};
d = tmp(); scaffold(d);
linkTo(d, 'context', tmp());
linkTo(d, 'notes', tmp());
const oldRules = tmp();
fs.writeFileSync(path.join(oldRules, 'README.md'), '<!-- BEGIN .ai-folder -->\nOLD\n<!-- END .ai-folder -->\n\n## Index\n');
linkTo(d, 'data', oldRules);
const staleTarget = tmp();
fs.writeFileSync(path.join(staleTarget, 'README.md'), '# x\n');
fs.symlinkSync(staleTarget, path.join(d, '.ai', 'oldfolder'));
check('linked folders: no missing files, old rules or stale folder reported', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  assert.ok(!/missing|out of date|stale/.test(r.stderr), r.stderr);
});

d = tmp(); scaffold(d);
for (const rel of ['plans', 'data/README.md', '.gitignore', 'context/.gitignore']) linkTo(d, rel, 'nowhere');
check('dangling links are to be fixed by hand, not by sync', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  for (const rel of ['plans', 'data/README.md', '.gitignore', 'context/.gitignore']) {
    assert.ok(r.stderr.includes(`broken link: .ai/${rel} — fix or remove it by hand`), `${rel}\n${r.stderr}`);
  }
  assert.ok(!/missing|dot-ai sync/.test(r.stderr), r.stderr);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nDOCTOR OK');
process.exit(failures ? 1 : 0);
