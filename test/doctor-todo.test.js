// test/doctor-todo.test.js
'use strict';
// doctor's to-dos (old rules, housekeeping), its hints, and where the .ai/ found is.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { CLI, tmp, sync, scaffold, gitInit, doctorErr, addRow, incomingFile } = require('./doctor-fixtures');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}

let d;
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
const WIRED = tmp(); scaffold(WIRED); wire(WIRED);
function project() { const dd = tmp(); fs.cpSync(WIRED, dd, { recursive: true }); return dd; }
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
  sync(d);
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
    hasLine(r, `  · rules are out of date: CLAUDE.md — run 'dot-ai sync' in ${dd}`);
    hasLine(r, `  Run 'dot-ai sync' in ${dd} to restore folders, READMEs, and the .gitignore rule.`);
    const notes = r.stderr.split('\n').filter((l) => l.startsWith('  · '));
    assert.ok(notes[0].includes('dot-ai init') && notes[1].includes('showing results for'), r.stderr);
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
check('with only plans/ here, the global to-do says to run sync elsewhere', () => {
  const { home, file } = homeWith(makeOld);
  const dd = tmp(); sub(dd, '.ai', 'plans');
  hasLine(doctorErr(dd, { HOME: home }),
    `  · global rules are out of date: ${file} — run 'dot-ai sync --global' from a folder that has its own .ai/`);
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

check('a linked .ai/ is read, but sync is only suggested for config files', () => {
  const real = project(), dd = tmp();
  makeOld(readmeOf(real, 'data'));
  fs.rmSync(path.join(real, '.ai', 'lessons'), { recursive: true });
  fs.symlinkSync(path.join(real, '.ai'), path.join(dd, '.ai'));
  const r = doctorErr(dd);
  assert.ok(!/✗/.test(r.stderr), r.stderr); // nothing here could restore it
  hasLine(r, `  · .ai/ is a link to ${path.join(real, '.ai')} — it is only updated from there`);
  lacks(r, 'dot-ai sync');
  fs.copyFileSync(path.join(real, 'CLAUDE.md'), path.join(dd, 'CLAUDE.md'));
  makeOld(path.join(dd, 'CLAUDE.md'));
  hasLine(doctorErr(dd), "  · rules are out of date: CLAUDE.md — run 'dot-ai sync'");
  makeNewer(readmeOf(real, 'notes')); // sync here doesn't refuse for these either
  assert.strictEqual(inspect(dd).rules, 'old');
});

check('a linked .ai/ whose folder has another name says how to turn the link around', () => {
  const real = project(), dd = tmp();
  fs.renameSync(path.join(real, '.ai'), path.join(real, 'notes-ai'));
  fs.rmSync(path.join(real, 'notes-ai', 'lessons'), { recursive: true });
  fs.symlinkSync(path.join(real, 'notes-ai'), path.join(dd, '.ai'));
  const r = doctorErr(dd);
  hasLine(r, `  · .ai/ is a link to ${path.join(real, 'notes-ai')} — make .ai the real folder and link the other place to it`);
  assert.ok(!/✗/.test(r.stderr), r.stderr);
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

if (POSIX && process.getuid() !== 0) check('an unreadable shipped folder is named as such, not as missing files', () => {
  for (const [folder, mode] of [['knowledge', 0], ['context', 0], ['_incoming', 0], ['notes', 0o444]]) {
    const dd = project(); const dir = path.join(dd, '.ai', folder);
    fs.chmodSync(dir, mode);
    const found = inspect(dd).problems;
    fs.chmodSync(dir, 0o755);
    assert.deepStrictEqual(found, [{ text: `can't read ${folder}/ — check its permissions`, fix: 'hand' }]);
  }
});

check('an unreadable .ai/ does not crash doctor', () => {
  const dd = project(); const ai = path.join(dd, '.ai');
  fs.chmodSync(ai, 0);
  const r = doctorErr(dd);
  fs.chmodSync(ai, 0o755);
  assert.ok(!/\n\s+at |Error:/.test(r.stderr), r.stderr);
});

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

console.log(failures ? `\n${failures} FAILURE(S)` : '\nDOCTOR-TODO OK');
process.exit(failures ? 1 : 0);
