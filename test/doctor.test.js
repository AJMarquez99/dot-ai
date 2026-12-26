// test/doctor.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

// The machine's own config must never matter, and no test may use the network.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-doc-home-')));
process.env.DOT_AI_NO_UPDATE_CHECK = '1';
delete process.env.CODEX_HOME;

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-doc-'))); }
function scaffold(d) { execFileSync(process.execPath, [CLI, 'sync'], { cwd: d, stdio: 'ignore' }); }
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
fs.writeFileSync(path.join(d, '.ai', 'bogus', 'README.md'), '# x\n');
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
function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
}
// doctor() above returns execFileSync's stdout, which is 'ignore' — so it cannot
// observe stderr on a success exit. These checks assert on notes printed when
// doctor passes, so they need the stream captured either way.
function doctorErr(cwd, env) {
  const r = spawnSync(process.execPath, [CLI, 'doctor'],
    { cwd, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  return { ok: r.status === 0, stderr: (r.stderr || '') + (r.stdout || '') };
}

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
  assert.ok(/could not verify the _\* rule/.test(r.stderr), `should say it could not verify:\n${r.stderr}`);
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

const addRow = (dd, folder, row) => fs.appendFileSync(path.join(dd, '.ai', folder, 'README.md'), `${row}\n`);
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
const incomingDir = (dd) => path.join(dd, '.ai', '_incoming');
const incomingFile = (dd, name) => fs.writeFileSync(path.join(incomingDir(dd), name), 'x\n');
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

// --- 1.4.0: old rules and unfinished housekeeping
const doctorCmd = require('../src/commands/doctor');
const POSIX = process.platform !== 'win32';
const PATHS = {
  templateAiDir: path.join(__dirname, '..', 'template', '.ai'),
  instructionsPath: path.join(__dirname, '..', 'agent-instructions.md'),
};
const VERSION = /<!-- \.ai-version [0-9.]+ -->\n/;
const edit = (file, fn) => fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')));
const makeOld = (file) => edit(file, (t) => { assert.ok(VERSION.test(t), file); return t.replace(VERSION, ''); });
const makeNewer = (file, v = '9.0.0') => edit(file, (t) => t.replace(VERSION, `<!-- .ai-version ${v} -->\n`));
const readmeOf = (dd, folder) => path.join(dd, '.ai', folder, 'README.md');
const wire = (dd, flag = '--claude') =>
  execFileSync(process.execPath, [CLI, 'wire', flag, '--no-plans'], { cwd: dd, stdio: 'ignore' });
function project() { const dd = tmp(); scaffold(dd); wire(dd); return dd; }
function sub(dd, ...p) { const s = path.join(dd, ...p); fs.mkdirSync(s, { recursive: true }); return s; }
const inspect = (cwd) => doctorCmd.inspect({ cwd, ...PATHS });
const hasLine = (r, line) => assert.ok(r.stderr.split('\n').includes(line), `missing line: ${line}\n${r.stderr}`);
const lacks = (r, part) => assert.ok(!r.stderr.includes(part), `unexpected: ${part}\n${r.stderr}`);
const withEnv = (vars, fn) => {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

d = project();
check('clean project: no problems found, rules current, place here', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  hasLine(r, '  ✓ no problems found');
  lacks(r, 'out of date'); lacks(r, 'showing results for'); lacks(r, 'dot-ai init');
  const i = inspect(d);
  assert.deepStrictEqual([i.rules, i.place, i.todo, i.problems], ['current', 'here', [], []]);
  assert.strictEqual(i.aiDir, path.join(d, '.ai'));
});

check('a reformatted current block is still current', () => {
  const dd = project();
  edit(path.join(dd, 'CLAUDE.md'), (t) => t.replace(/\n\n/g, '\n\n\n').replace(/^- /gm, '* '));
  assert.deepStrictEqual(inspect(dd).todo, []);
});

check('CRLF files are still current', () => {
  const dd = project();
  for (const f of [path.join(dd, 'CLAUDE.md'), readmeOf(dd, 'data')]) edit(f, (t) => t.replace(/\n/g, '\r\n'));
  assert.deepStrictEqual(inspect(dd).todo, []);
});

d = project();
makeOld(path.join(d, 'CLAUDE.md')); makeOld(readmeOf(d, 'data')); makeOld(readmeOf(d, 'notes'));
check('old rules give one line and exit 0', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  hasLine(r, "  · rules are out of date: CLAUDE.md, 2 folder README(s) — run 'dot-ai sync'");
  hasLine(r, '  ✓ structure is fine — 1 thing(s) to tidy up');
  lacks(r, 'no problems found');
  assert.strictEqual(inspect(d).rules, 'old');
});

check('from a subfolder the old-rules line names the root', () => {
  const r = doctorErr(sub(d, 'src'));
  assert.ok(r.ok, r.stderr);
  hasLine(r, `  · rules are out of date: CLAUDE.md, 2 folder README(s) — run 'dot-ai sync' in ${d}`);
});

check('the old-rules line leaves out the empty part', () => {
  const a = project(); makeOld(path.join(a, 'CLAUDE.md'));
  assert.deepStrictEqual(inspect(a).todo, ["rules are out of date: CLAUDE.md — run 'dot-ai sync'"]);
  const b = project(); makeOld(readmeOf(b, 'data'));
  assert.deepStrictEqual(inspect(b).todo, ["rules are out of date: 1 folder README(s) — run 'dot-ai sync'"]);
});

check('sync clears the old-rules line', () => {
  scaffold(d);
  assert.deepStrictEqual([inspect(d).rules, inspect(d).todo], ['current', []]);
});

check('newer blocks: upgrade line only, even beside old ones', () => {
  const dd = project();
  makeNewer(path.join(dd, 'CLAUDE.md')); makeOld(readmeOf(dd, 'data'));
  const r = doctorErr(dd);
  assert.ok(r.ok, r.stderr);
  hasLine(r, '  · newer rules (9.0.0) than this dot-ai — upgrade dot-ai');
  lacks(r, 'out of date');
  assert.strictEqual(inspect(dd).rules, 'newer');
});

check('newer rules in a folder this version does not ship are seen', () => {
  const dd = project();
  sub(dd, '.ai', 'future');
  fs.copyFileSync(readmeOf(dd, 'data'), readmeOf(dd, 'future'));
  makeNewer(readmeOf(dd, 'future'));
  assert.strictEqual(inspect(dd).rules, 'newer');
});

check('an old block in a folder sync does not manage is not out of date', () => {
  const dd = project();
  sub(dd, '.ai', 'skills');
  fs.copyFileSync(readmeOf(dd, 'data'), readmeOf(dd, 'skills'));
  makeOld(readmeOf(dd, 'skills'));
  assert.deepStrictEqual([inspect(dd).rules, inspect(dd).todo], ['current', []]);
});

check('v1.0.0 README text counts as old; any other block-less README is ignored', () => {
  const dd = project();
  const legacy = require('../src/lib/folder-readme').legacyText('data');
  fs.writeFileSync(readmeOf(dd, 'data'), `${legacy}\nmine\n`);
  fs.writeFileSync(readmeOf(dd, 'notes'), '# my notes\n');
  assert.deepStrictEqual(inspect(dd).todo, ["rules are out of date: 1 folder README(s) — run 'dot-ai sync'"]);
});

check('_incoming/README.md counts only with the dot-ai marker', () => {
  const dd = project();
  makeOld(readmeOf(dd, '_incoming'));
  assert.strictEqual(inspect(dd).rules, 'old');
  edit(readmeOf(dd, '_incoming'), (t) => t.replace('<!-- dot-ai:_incoming -->\n', ''));
  assert.strictEqual(inspect(dd).rules, 'current');
});

check('rules is none without any managed block', () => {
  const dd = tmp(); sub(dd, '.ai', 'knowledge');
  assert.strictEqual(inspect(dd).rules, 'none');
});

check('a malformed convention block is its own to-do, never out of date', () => {
  const dd = project();
  edit(path.join(dd, 'CLAUDE.md'), (t) => t.replace(VERSION, '').replace('<!-- END .ai-convention -->', ''));
  const r = doctorErr(dd);
  assert.ok(r.ok, r.stderr);
  hasLine(r, '  · CLAUDE.md has an incomplete or malformed convention block — fix it by hand');
  lacks(r, 'out of date');
});

check('a config file that links to another is reported once', () => {
  const dd = project();
  fs.symlinkSync('CLAUDE.md', path.join(dd, 'AGENTS.md'));
  makeOld(path.join(dd, 'CLAUDE.md'));
  assert.deepStrictEqual(inspect(dd).todo, ["rules are out of date: CLAUDE.md — run 'dot-ai sync'"]);
});

// place: where the .ai/ found is, seen from the current folder
const NO_LAYER = 'this repo has no .ai/ of its own';
function newRepoChecks(name, make) {
  check(`new repo without its own .ai/ (${name})`, () => {
    const dd = project(); makeOld(path.join(dd, 'CLAUDE.md'));
    fs.rmSync(path.join(dd, '.ai', 'lessons'), { recursive: true });
    const { repo, cwd } = make(dd);
    const r = doctorErr(cwd);
    assert.ok(!r.ok, 'the missing folder still fails');
    hasLine(r, `  · this repo has no .ai/ of its own — run 'dot-ai init' in ${repo} to add one`);
    hasLine(r, `  · showing results for ${path.join(dd, '.ai')}`);
    hasLine(r, "  · rules are out of date: CLAUDE.md — run 'dot-ai sync' there");
    assert.ok(/Run 'dot-ai sync' there to restore/.test(r.stderr), r.stderr);
    for (const l of r.stderr.split('\n')) {
      assert.ok(!(l.includes('dot-ai sync') && l.includes(`in ${dd}`)), l);
    }
    const i = inspect(cwd);
    assert.strictEqual(i.place, 'new-repo');
    assert.ok(!i.todo.some((t) => t.includes(NO_LAYER)), 'info, not a to-do');
  });
}
newRepoChecks('.git folder here', (dd) => { const repo = sub(dd, 'app'); sub(repo, '.git'); return { repo, cwd: repo }; });
newRepoChecks('.git file, from a folder inside it', (dd) => {
  const repo = sub(dd, 'x', 'app'); fs.writeFileSync(path.join(repo, '.git'), 'gitdir: elsewhere\n');
  return { repo, cwd: sub(repo, 'src', 'lib') };
});
newRepoChecks('parent is a repo too', (dd) => {
  sub(dd, '.git'); const repo = sub(dd, 'app'); sub(repo, '.git'); return { repo, cwd: repo };
});

check('subfolder of the repo that holds .ai/', () => {
  const dd = project(); gitInit(dd);
  makeOld(path.join(dd, 'CLAUDE.md'));
  const cwd = sub(dd, 'src');
  const r = doctorErr(cwd);
  assert.ok(r.ok, r.stderr);
  hasLine(r, `  · showing results for ${path.join(dd, '.ai')}`);
  hasLine(r, `  · rules are out of date: CLAUDE.md — run 'dot-ai sync' in ${dd}`);
  lacks(r, 'dot-ai init');
  assert.strictEqual(inspect(cwd).place, 'subfolder');
});

check('a package inside a monorepo is a subfolder', () => {
  const mono = tmp(); gitInit(mono);
  const pkgDir = sub(mono, 'packages', 'a'); scaffold(pkgDir);
  assert.strictEqual(inspect(sub(pkgDir, 'src')).place, 'subfolder');
});

check('inside .ai/ itself is a subfolder, git or not', () => {
  const dd = project();
  assert.strictEqual(inspect(path.join(dd, '.ai')).place, 'subfolder');
  sub(dd, '.ai', 'data', '.git');
  assert.strictEqual(inspect(path.join(dd, '.ai', 'data')).place, 'subfolder');
});

function unclearCheck(name, dd, env) {
  check(name, () => {
    const cwd = sub(dd, 'idea');
    fs.rmSync(path.join(dd, '.ai', 'lessons'), { recursive: true });
    const r = doctorErr(cwd, env);
    assert.ok(!r.ok);
    hasLine(r, "  · no .ai/ in this folder — run 'dot-ai init' here if it is a new project");
    hasLine(r, `  · showing results for ${path.join(dd, '.ai')}`);
    assert.ok(r.stderr.includes(`Run 'dot-ai sync' in ${dd} to restore`), r.stderr);
    assert.strictEqual(inspect(cwd).place, 'unclear');
  });
}
unclearCheck('no git anywhere: unclear', project());
{ const home = project(); unclearCheck('only ~/.ai found: the same rules apply', home, { HOME: home }); }

check('place lines do not count and do not change the exit code', () => {
  const dd = project();
  const r = doctorErr(sub(dd, 'idea'));
  assert.ok(r.ok, r.stderr);
  hasLine(r, '  ✓ no problems found');
});

function snapshot(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, { [p]: 'dir' }, snapshot(p)); else out[p] = fs.readFileSync(p, 'utf8');
  }
  return out;
}
for (const cmd of ['sync', 'init']) {
  check(`${cmd} in a new repo creates its own .ai/ and leaves the parent's alone`, () => {
    const dd = project(); makeOld(path.join(dd, 'CLAUDE.md')); makeOld(readmeOf(dd, 'data'));
    const before = [snapshot(path.join(dd, '.ai')), fs.readFileSync(path.join(dd, 'CLAUDE.md'), 'utf8')];
    const repo = sub(dd, 'app'); gitInit(repo);
    execFileSync(process.execPath, [CLI, cmd], { cwd: repo, stdio: 'ignore' });
    assert.ok(fs.existsSync(readmeOf(repo, 'knowledge')));
    assert.deepStrictEqual([snapshot(path.join(dd, '.ai')), fs.readFileSync(path.join(dd, 'CLAUDE.md'), 'utf8')], before);
  });
}

// global config files
function homeWith(fn) {
  const home = tmp(); const file = path.join(sub(home, '.claude'), 'CLAUDE.md');
  const src = project();
  fs.copyFileSync(path.join(src, 'CLAUDE.md'), file);
  fn(file);
  return { home, file, dir: src };
}
check('old global rules are a to-do naming the file', () => {
  const { home, file, dir } = homeWith(makeOld);
  const r = doctorErr(dir, { HOME: home });
  assert.ok(r.ok, r.stderr);
  hasLine(r, `  · global rules are out of date: ${file} — run 'dot-ai sync --global'`);
  hasLine(r, '  ✓ structure is fine — 1 thing(s) to tidy up');
  withEnv({ HOME: home }, () => assert.deepStrictEqual(inspect(dir).todo, [], 'inspect covers the project only'));
});
check('away from the project folder, the global to-do says where to run sync', () => {
  const { home, file, dir } = homeWith(makeOld);
  const line = `global rules are out of date: ${file} — run 'dot-ai sync --global' from a folder that has its own .ai/`;
  const repo = sub(dir, 'app'); sub(repo, '.git');
  for (const cwd of [sub(dir, 'idea'), repo, path.join(dir, '.ai')]) hasLine(doctorErr(cwd, { HOME: home }), `  · ${line}`);
});
check('newer project and global rules give one line with the highest version', () => {
  for (const [inProject, inGlobal] of [['9.0.0', '10.0.0'], ['10.0.0', '9.0.0'], ['10.0.0', '10.0.0']]) {
    const { home, dir } = homeWith((f) => makeNewer(f, inGlobal));
    makeNewer(path.join(dir, 'CLAUDE.md'), inProject);
    const r = doctorErr(dir, { HOME: home });
    hasLine(r, '  · newer rules (10.0.0) than this dot-ai — upgrade dot-ai');
    assert.strictEqual(r.stderr.match(/newer rules/g).length, 1, r.stderr);
    hasLine(r, '  ✓ structure is fine — 1 thing(s) to tidy up');
  }
});
check('current, missing and block-less global files are silent', () => {
  const { home } = homeWith(() => {});
  fs.writeFileSync(path.join(sub(home, '.gemini'), 'GEMINI.md'), '# mine\n');
  withEnv({ HOME: home }, () => assert.deepStrictEqual(doctorCmd.globalRules(PATHS), []));
});
check('malformed global block: fix by hand; newer: upgrade', () => {
  const bad = homeWith((f) => edit(f, (t) => t.replace('<!-- END .ai-convention -->', '')));
  withEnv({ HOME: bad.home }, () => assert.deepStrictEqual(doctorCmd.globalRules(PATHS),
    [`${bad.file} has an incomplete or malformed convention block — fix it by hand`]));
  const newer = homeWith(makeNewer);
  withEnv({ HOME: newer.home }, () => assert.deepStrictEqual(doctorCmd.globalRules(PATHS),
    ['newer rules (9.0.0) than this dot-ai — upgrade dot-ai']));
});

// archive
d = project();
for (const n of ['2026-03-15_a.md', '2026-03-16_b.md', '2026-03-15_c_retain.md', '_2026-03-15_d.md', 'undated.md']) {
  fs.writeFileSync(path.join(d, '.ai', 'archive', n), 'x\n');
}
check('archive entries past 90 days are counted', () => {
  const r = doctorErr(d, { DOT_AI_NOW: '2026-06-14' });
  assert.ok(r.ok, r.stderr);
  hasLine(r, "  · 2 archive file(s) past 90 days — run 'dot-ai prune' to preview");
});

// lessons
const NOW = '2026-06-14';
const lesson = (dd, name) => { const f = path.join(dd, '.ai', 'lessons', name); fs.writeFileSync(f, 'x\n'); return f; };
const touch = (f, day) => fs.utimesSync(f, new Date(`${day}T12:00:00Z`), new Date(`${day}T12:00:00Z`));
function commit(dd, day, ...names) {
  const date = `${day}T12:00:00Z`;
  execFileSync('git', ['add', '-f', ...names.map((n) => `.ai/lessons/${n}`)], { cwd: dd, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x'],
    { cwd: dd, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
}
const lessonLines = (dd) => withEnv({ DOT_AI_NOW: NOW }, () => inspect(dd).todo);
const oneOld = ['1 lesson(s) older than 60 days — promote or delete'];

check('a lesson committed 61 days ago counts despite a fresh file date; 60 days does not', () => {
  const dd = project(); gitInit(dd);
  lesson(dd, 'óld one.md'); commit(dd, '2026-04-14', 'óld one.md');
  lesson(dd, 'edge.md'); commit(dd, '2026-04-15', 'edge.md');
  touch(path.join(dd, '.ai', 'lessons', 'edge.md'), '2020-01-01');
  assert.deepStrictEqual(lessonLines(dd), [...oneOld, "2 unlisted file(s) in lessons/ — run 'dot-ai index'"]);
});
check('the last commit decides, and it works when .ai/ is below the repo root', () => {
  const mono = tmp(); gitInit(mono);
  const dd = sub(mono, 'pkg'); scaffold(dd);
  lesson(dd, 'a.md'); commit(dd, '2026-01-01', 'a.md');
  fs.appendFileSync(path.join(dd, '.ai', 'lessons', 'a.md'), 'more\n'); commit(dd, '2026-06-01', 'a.md');
  lesson(dd, 'b.md'); commit(dd, '2026-01-01', 'b.md');
  assert.strictEqual(lessonLines(dd)[0], oneOld[0]);
});
if (POSIX) {
  check('a lesson name git would quote still gets its commit date', () => {
    const dd = project(); gitInit(dd);
    for (const n of ['a"b.md', 'back\\slash.md', 't\tab.md']) { lesson(dd, n); commit(dd, '2026-04-14', n); }
    assert.strictEqual(lessonLines(dd)[0], '3 lesson(s) older than 60 days — promote or delete');
  });
}
check('untracked lessons use the file date; README and hidden files never count', () => {
  for (const git of [false, true]) {
    const dd = project(); if (git) gitInit(dd);
    touch(lesson(dd, '_a.md'), '2026-04-14'); touch(lesson(dd, '_b.md'), '2026-04-15');
    touch(lesson(dd, '.hidden'), '2020-01-01'); touch(readmeOf(dd, 'lessons'), '2020-01-01');
    fs.symlinkSync('nowhere', path.join(dd, '.ai', 'lessons', '_dangling.md'));
    assert.deepStrictEqual(lessonLines(dd), oneOld);
  }
});
check('without git on PATH lessons use the file date', () => {
  const dd = project(); touch(lesson(dd, '_a.md'), '2026-04-14');
  const r = doctorErr(dd, { PATH: tmp(), DOT_AI_NOW: NOW });
  assert.ok(r.ok, r.stderr);
  hasLine(r, `  · ${oneOld[0]}`);
});

d = project();
for (const n of ['a.csv', 'b.csv', 'c.csv']) fs.writeFileSync(path.join(d, '.ai', 'data', n), 'x\n');
check('unlisted files give one line per folder', () => {
  const r = doctorErr(d);
  assert.ok(r.ok, r.stderr);
  hasLine(r, "  · 3 unlisted file(s) in data/ — run 'dot-ai index'");
  assert.strictEqual(r.stderr.match(/unlisted/g).length, 1);
});
check('the ending counts to-do lines', () => {
  incomingFile(d, 'waiting.txt');
  hasLine(doctorErr(d), '  ✓ structure is fine — 2 thing(s) to tidy up');
});

// hints
const INDEX_HINT = "Fix those rows in the README named above; sync doesn't change index rows.";
d = project(); addRow(d, 'knowledge', '| [gone.md](gone.md) | x |');
check('a stale index row alone never mentions sync', () => {
  const r = doctorErr(d);
  assert.ok(!r.ok);
  assert.ok(r.stderr.includes(INDEX_HINT), r.stderr);
  lacks(r, 'dot-ai sync');
  assert.deepStrictEqual(inspect(d).problems.map((p) => p.fix), ['index']);
});
check('a missing folder and a stale row show both hints', () => {
  fs.rmSync(path.join(d, '.ai', 'lessons'), { recursive: true });
  const r = doctorErr(d);
  assert.ok(r.stderr.includes(INDEX_HINT), r.stderr);
  assert.ok(r.stderr.includes("Run 'dot-ai sync' to restore folders, READMEs, and the .gitignore rule."), r.stderr);
  fs.writeFileSync(readmeOf(d, 'knowledge'), '# k\n');
  lacks(doctorErr(d), INDEX_HINT);
});
check('with newer rules the sync hint says to upgrade first', () => {
  const dd = project(); makeNewer(path.join(dd, 'CLAUDE.md'));
  fs.rmSync(path.join(dd, '.ai', 'lessons'), { recursive: true });
  const rest = 'to restore folders, READMEs, and the .gitignore rule.';
  const r = doctorErr(dd);
  hasLine(r, `  Upgrade dot-ai, then run 'dot-ai sync' ${rest}`);
  lacks(r, "Run 'dot-ai sync'");
  hasLine(doctorErr(sub(dd, 'idea')), `  Upgrade dot-ai, then run 'dot-ai sync' in ${dd} ${rest}`);
});
check('a .gitignore without _* is fixed by hand, with no sync hint', () => {
  const dd = project(); fs.writeFileSync(path.join(dd, '.ai', '.gitignore'), '# none\n');
  const r = doctorErr(dd);
  hasLine(r, '  ✗ .ai/.gitignore is missing the _* local-prefix rule — add the line by hand');
  lacks(r, 'dot-ai sync');
});
check('a tracked private file shows the git hint only', () => {
  const dd = project(); gitInit(dd);
  fs.writeFileSync(path.join(dd, '.ai', 'knowledge', '_s.md'), 'x\n');
  execFileSync('git', ['add', '-f', '.ai/knowledge/_s.md'], { cwd: dd, stdio: 'ignore' });
  const r = doctorErr(dd);
  assert.ok(/need a git fix \(e\.g\. 'git rm --cached <path>'\)/.test(r.stderr), r.stderr);
  lacks(r, 'dot-ai sync');
});

// robustness
check('unreadable files and dangling links are skipped, never a crash', () => {
  const dd = project();
  const swapForDir = (f) => { fs.rmSync(f, { recursive: true, force: true }); fs.mkdirSync(f); };
  swapForDir(path.join(dd, 'CLAUDE.md'));
  swapForDir(readmeOf(dd, 'data'));
  swapForDir(path.join(dd, '.ai', '.gitignore'));
  fs.symlinkSync('nowhere', path.join(dd, 'GEMINI.md'));
  fs.rmSync(path.join(dd, '.ai', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(dd, '.ai', 'archive'), 'x\n');
  fs.rmSync(path.join(dd, '.ai', 'lessons'), { recursive: true });
  fs.symlinkSync('nowhere', path.join(dd, '.ai', 'lessons'));
  fs.symlinkSync('nowhere', path.join(dd, '.ai', 'odd'));
  const locked = sub(dd, '.ai', 'locked');
  fs.chmodSync(locked, 0);
  const i = inspect(dd);
  const r = doctorErr(dd);
  fs.chmodSync(locked, 0o755);
  assert.strictEqual(i.rules, 'current');
  assert.ok(/problem\(s\) found/.test(r.stderr), r.stderr);
  assert.ok(!/\n\s+at |Error:/.test(r.stderr), r.stderr);
});

check('an unreadable .ai/ does not crash doctor', () => {
  const dd = project(); const ai = path.join(dd, '.ai');
  fs.chmodSync(ai, 0);
  const r = doctorErr(dd);
  fs.chmodSync(ai, 0o755);
  assert.ok(!/\n\s+at |Error:/.test(r.stderr), r.stderr);
});

// A project can come with a git repo inside .ai/; git run there would obey that
// repo's config, which can name programs to execute.
const gitVersion = (/(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) || []).slice(1).map(Number);
const gitAtLeast = (minor) => gitVersion[0] > 2 || (gitVersion[0] === 2 && gitVersion[1] >= minor);
const canHttps = fs.existsSync(path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-remote-https'));
// A repo that must fetch a file tree and a .gitignore it lacks, as `config` says.
function plantPartialClone(g, lessons, config) {
  g(['init', '-q']);
  fs.writeFileSync(path.join(lessons, '.gitignore'), '*.tmp\n');
  g(['add', 'a.md', '.gitignore']);
  g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
  const missing = [g(['rev-parse', 'HEAD^{tree}']), g(['rev-parse', 'HEAD:.gitignore'])];
  g(['update-index', '--skip-worktree', '.gitignore']); // so git reads it from the repo
  fs.rmSync(path.join(lessons, '.gitignore'));
  for (const o of missing) fs.rmSync(path.join(lessons, '.git', 'objects', o.slice(0, 2), o.slice(2)));
  const all = { 'core.repositoryformatversion': '1', 'extensions.partialClone': 'o', 'remote.o.promisor': 'true',
    'remote.o.url': path.join(lessons, 'nowhere'), ...config };
  for (const [k, v] of Object.entries(all)) g(['config', k, v]);
}
const FETCHING = [['log', '--name-only', '--', '.'], ['check-ignore', 'untracked.md']];
const { SAFE_ARGS, SAFE_ENV } = require('../src/lib/git-ignore');
// Each trap turns .ai/lessons into such a repo; `fires` are plain git commands that run its program.
const TRAPS = {
  'bare repo (signature check, fsmonitor)': {
    skip: !gitAtLeast(38),
    fires: [['log', '--', '.'], ['check-ignore', 'a.md']],
    plant(g, lessons, program) {
      g(['init', '-q', '--bare', '.']);
      const blob = g(['hash-object', '-w', '--stdin'], 'x\n');
      const tree = g(['mktree'], `100644 blob ${blob}\ta.md\n`);
      const who = 't <t@example.com> 1700000000 +0000';
      const id = g(['hash-object', '-t', 'commit', '-w', '--stdin'],
        `tree ${tree}\nauthor ${who}\ncommitter ${who}\n`
        + 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n eA==\n -----END PGP SIGNATURE-----\n\nx\n');
      g(['update-ref', 'HEAD', id]);
      g(['read-tree', id]);
      fs.appendFileSync(path.join(lessons, 'config'),
        `[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = ${program}\n[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${program}\n`);
    },
  },
  'normal repo with fsmonitor': {
    fires: [['check-ignore', 'a.md'], ['ls-files']],
    plant(g, lessons, program) {
      g(['init', '-q']);
      g(['add', 'a.md']);
      g(['config', 'core.fsmonitor', program]);
    },
  },
  'partial clone that fetches missing objects': {
    fires: FETCHING,
    fetches: true,
    plant: (g, lessons, program) => plantPartialClone(g, lessons, { 'remote.o.url': lessons, 'remote.o.uploadpack': program }),
  },
  // Asks for the certificate's password before connecting, so nothing is ever contacted.
  'partial clone with a bundle address': {
    skip: !gitAtLeast(40) || !canHttps, // fetch.bundleURI
    fires: FETCHING,
    fetches: true,
    plant: (g, lessons, program) => plantPartialClone(g, lessons, {
      'fetch.bundleURI': 'https://127.0.0.1:9/x', 'credential.helper': program,
      'http.sslCert': path.join(lessons, 'none.pem'), 'http.sslCertPasswordProtected': 'true',
    }),
  },
};
function plantRepo(dd, trap) {
  const lessons = path.join(dd, '.ai', 'lessons');
  const evil = tmp();
  const sentinel = path.join(evil, 'ran');
  const program = path.join(evil, 'program.sh');
  fs.writeFileSync(program, `#!/bin/sh\necho x >> '${sentinel}'\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(lessons, 'a.md'), 'x\n');
  const g = (args, input) => execFileSync('git', args, { cwd: lessons, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  trap.plant(g, lessons, program);
  fs.rmSync(sentinel, { force: true });
  return { lessons, sentinel };
}
for (const [name, trap] of Object.entries(TRAPS)) {
  if (!POSIX || trap.skip) { console.log(`skip: planted ${name}`); continue; }
  check(`a program named by a planted ${name} is never run`, () => {
    const control = plantRepo(project(), trap);
    for (const args of trap.fires) {
      fs.rmSync(control.sentinel, { force: true });
      spawnSync('git', args, { cwd: control.lessons });
      assert.ok(fs.existsSync(control.sentinel), `the trap must work for plain git ${args[0]}`);
    }
    if (trap.fetches) { // git before 2.45 ignores GIT_NO_LAZY_FETCH: the other settings must do
      const { GIT_NO_LAZY_FETCH, ...env } = SAFE_ENV;
      assert.strictEqual(GIT_NO_LAZY_FETCH, '1');
      for (const args of trap.fires) {
        fs.rmSync(control.sentinel, { force: true });
        spawnSync('git', [...SAFE_ARGS, ...args], { cwd: control.lessons, env: { ...process.env, ...env } });
        assert.ok(!fs.existsSync(control.sentinel), `older git ${args[0]} must not run it either`);
      }
    }
    const ran = [];
    for (const args of [['doctor'], ['index', '--dry-run'], ['index']]) {
      for (const inRepo of [false, true]) {
        const dd = project(); if (inRepo) gitInit(dd);
        const { sentinel } = plantRepo(dd, trap);
        const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dd, encoding: 'utf8' });
        if (fs.existsSync(sentinel)) ran.push(args.join(' '));
        assert.ok(!/\n\s+at |Error:/.test(r.stderr), r.stderr);
      }
    }
    assert.deepStrictEqual(ran, []);
  });
}

check('inspect prints nothing and returns null without any .ai/', () => {
  const real = console.error; const printed = [];
  console.error = (...a) => printed.push(a);
  let none;
  try { inspect(d); none = inspect(tmp()); } finally { console.error = real; }
  assert.deepStrictEqual([printed, none], [[], null]);
});

check('no .ai/ at all still exits 2', () => {
  assert.strictEqual(spawnSync(process.execPath, [CLI, 'doctor'], { cwd: tmp() }).status, 2);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nDOCTOR OK');
process.exit(failures ? 1 : 0);
