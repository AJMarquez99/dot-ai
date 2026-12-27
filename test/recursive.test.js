// test/recursive.test.js
'use strict';
// sync --recursive and doctor --recursive.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { PassThrough } = require('stream');
const { execFile, execFileSync } = require('child_process');
const { CLI, tmp, scaffold, gitInit, addRow } = require('./doctor-fixtures');
const pkg = require('../package.json');
const log = require('../src/lib/log');
const { findProjects } = require('../src/lib/projects');
const recursive = require('../src/commands/recursive');

const ROOT = path.join(__dirname, '..');
const FILES = { templateAiDir: path.join(ROOT, 'template', '.ai'), instructionsPath: path.join(ROOT, 'agent-instructions.md') };
const HOME = process.env.HOME;
const isRoot = process.getuid && process.getuid() === 0;

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const layer = (dir) => fs.mkdirSync(path.join(dir, '.ai', 'knowledge'), { recursive: true });
const BLOCK = (body) => `<!-- BEGIN .ai-convention -->\n${body}\n<!-- END .ai-convention -->\n`;
const NEWER = BLOCK('<!-- .ai-version 9.0.0 -->\nfrom the future');
const BEFORE = '# Mine\t \n\nkeep  this\n';
const AFTER = '\nand\tthis  \n\n';

// A current project, and one with an old CLAUDE.md block and one old folder README.
function current(dir) { fs.mkdirSync(dir, { recursive: true }); scaffold(dir); return dir; }
function old(dir) {
  current(dir);
  write(path.join(dir, 'CLAUDE.md'), BEFORE + BLOCK('OLD') + AFTER);
  const readme = path.join(dir, '.ai', 'knowledge', 'README.md');
  fs.writeFileSync(readme, read(readme).replace(/<!-- \.ai-version .*-->\n/, '') + '| mine | row |\n');
  return dir;
}

// Every path under dir with its content, to prove that nothing changed.
function snapshot(dir) {
  const hash = crypto.createHash('sha256');
  (function walk(d) {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name), st = fs.lstatSync(p);
      hash.update(`${p}\0${st.mode}\0${st.mtimeMs}\0`);
      if (st.isDirectory()) walk(p); else if (st.isFile()) hash.update(fs.readFileSync(p));
    }
  })(dir);
  return hash.digest('hex');
}

// Run a recursive command in this process: { code, err, asked }.
async function run(command, cwd, opts = {}) {
  const asked = [];
  const { answer = '', ...rest } = opts;
  const ask = (q) => { asked.push(q); return typeof answer === 'function' ? answer() : answer; };
  const original = console.error;
  const lines = [];
  console.error = (line) => lines.push(line);
  process.chdir(cwd); // as in the CLI: some lines are relative to it
  try {
    const code = await recursive[command]({ cwd, ...FILES, isTTY: false, ask, ...rest });
    return { code, err: lines.join('\n'), lines, asked };
  } finally { console.error = original; process.chdir(ROOT); }
}
const sync = (cwd, opts) => run('sync', cwd, opts);
const doctor = (cwd, opts) => run('doctor', cwd, opts);
const cli = (args, cwd, env) => new Promise((go) => {
  execFile(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } },
    (error, stdout, stderr) => go({ code: error ? error.code : 0, err: stderr })).stdin.end();
});

async function logTests() {
  await check('log.quietly captures, nests, and restores printing after a throw', () => {
    const original = console.error;
    const printed = [];
    console.error = (l) => printed.push(l);
    try {
      const outer = log.quietly(() => { log.log('a'); const inner = log.quietly(() => { log.log('b'); return 7; }); log.log('c'); return inner; });
      assert.deepStrictEqual(outer, { result: { result: 7, lines: ['b'] }, lines: ['a', 'c'] });
      assert.throws(() => log.quietly(() => { log.log('lost'); throw new Error('boom'); }), /boom/);
      log.log('after');
      assert.deepStrictEqual(printed, ['after']);
    } finally { console.error = original; }
  });
}

async function findTests() {
  const rel = (root) => {
    const { projects, skipped } = findProjects(root);
    return {
      projects: projects.map((p) => path.relative(root, p) || '.'),
      skipped: skipped.map((s) => `${path.relative(root, s.dir) || '.'}: ${s.reason}`),
    };
  };

  await check('finds the root, nested projects and a project inside a project, sorted', () => {
    const r = tmp();
    for (const p of ['.', 'b', 'a/deep/er', 'a', 'b/inner']) layer(path.join(r, p));
    write(path.join(r, 'file', '.ai'), 'a file, not a layer');
    assert.deepStrictEqual(rel(r), { projects: ['.', 'a', 'a/deep/er', 'b', 'b/inner'], skipped: [] });
  });

  await check('never enters excluded or symlinked folders', () => {
    const r = tmp(), outside = tmp();
    layer(path.join(outside, 'p'));
    for (const n of ['node_modules', '.git', '.ai', 'template', 'templates', 'fixtures', '__fixtures__']) layer(path.join(r, 'x', n, 'p'));
    fs.rmSync(path.join(r, 'x', '.ai'), { recursive: true });
    fs.symlinkSync(outside, path.join(r, 'link'));
    layer(path.join(r, 'Library', 'p')); // only special directly under home
    assert.deepStrictEqual(rel(r), { projects: ['Library/p'], skipped: [] });
    layer(path.join(r, 'proj'));
    layer(path.join(r, 'proj', '.ai', 'notes', 'p'));
    assert.deepStrictEqual(rel(r).projects, ['Library/p', 'proj']);
  });

  await check('Library and .Trash directly under home are not entered', () => {
    const home = tmp(), link = path.join(tmp(), 'home');
    fs.symlinkSync(home, link);
    for (const p of ['Library/p', '.Trash/p', 'code/Library/p']) layer(path.join(home, p));
    const before = process.env.HOME;
    try {
      for (const h of [home, link]) {
        process.env.HOME = h;
        assert.deepStrictEqual(rel(home).projects, ['code/Library/p']);
      }
    } finally { process.env.HOME = before; }
  });

  await check('worktrees are skipped, submodules and a root worktree are not', () => {
    const r = tmp(), repo = path.join(r, 'repo');
    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com',
      '-c', 'protocol.file.allow=always', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });
    layer(repo); gitInit(repo);
    write(path.join(repo, '.ai', 'knowledge', 'a.md'), 'x\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'x');
    git(repo, 'worktree', 'add', '-q', path.join(r, 'wt'));
    layer(path.join(r, 'wt', 'below'));
    git(repo, 'submodule', 'add', '-q', repo, 'worktrees/sub'); // its git dir is .git/modules/worktrees/sub
    write(path.join(r, 'gone', '.git'), 'gitdir: /nowhere/.git/worktrees/gone\n');
    layer(path.join(r, 'gone'));
    write(path.join(r, 'bare-wt', '.git'), 'gitdir: /nowhere/.git/worktrees/bare\n'); // no .ai/: not listed
    layer(path.join(r, 'bare-wt', 'below'));
    assert.deepStrictEqual(rel(r), {
      projects: ['repo', 'repo/worktrees/sub'],
      skipped: ['gone: linked worktree', 'wt: linked worktree'],
    });
    assert.deepStrictEqual(rel(path.join(r, 'wt')), { projects: ['.', 'below'], skipped: [] });
  });

  await check('only plans/ and symlinked .ai/ are skipped, and searched below', () => {
    const r = tmp();
    fs.mkdirSync(path.join(r, 'plans', '.ai', 'plans'), { recursive: true });
    layer(path.join(r, 'plans', 'below'));
    layer(path.join(r, 'real'));
    fs.mkdirSync(path.join(r, 'linked'));
    fs.symlinkSync(path.join(r, 'real', '.ai'), path.join(r, 'linked', '.ai'));
    assert.deepStrictEqual(rel(r), {
      projects: ['plans/below', 'real'], skipped: ['linked: symlinked .ai/', 'plans: only plans/'],
    });
  });

  if (!isRoot) await check('unreadable folders are skipped', () => {
    const r = tmp();
    layer(path.join(r, 'ok'));
    fs.mkdirSync(path.join(r, 'locked'), { mode: 0 });
    fs.mkdirSync(path.join(r, 'layer', '.ai'), { recursive: true });
    fs.chmodSync(path.join(r, 'layer', '.ai'), 0);
    try {
      assert.deepStrictEqual(rel(r), { projects: ['ok'], skipped: ['layer: unreadable', 'locked: unreadable'] });
    } finally { fs.chmodSync(path.join(r, 'locked'), 0o755); fs.chmodSync(path.join(r, 'layer', '.ai'), 0o755); }
  });
}

const PREVIEW = 'Preview only — re-run with --yes to update.';
const DONE = 'Nothing was committed.';

async function syncTests() {
  const r = tmp();
  old(path.join(r, 'app'));
  old(path.join(r, 'lib'));
  fs.rmSync(path.join(r, 'lib', '.ai', 'notes'), { recursive: true });
  write(path.join(r, 'lib', '.ai', 'oldfolder', 'README.md'), read(FILES.templateAiDir, 'data', 'README.md'));
  write(path.join(r, 'lib', 'GEMINI.md'), 'no block here\n');
  current(path.join(r, 'site'));
  fs.mkdirSync(path.join(r, 'stray', '.ai', 'plans'), { recursive: true });
  const before = snapshot(r);
  const summary = [
    '3 project(s) found, 1 skipped',
    '  app: update CLAUDE.md, 1 folder README',
    '  lib: add 1, update CLAUDE.md, 1 folder README, remove oldfolder/',
    '  site: unchanged',
    'Skipped:',
    '  stray (only plans/)',
  ];

  await check('no terminal and no --yes: preview only', async () => {
    const res = await sync(r);
    assert.deepStrictEqual(res.lines, [...summary, PREVIEW]);
    assert.strictEqual(res.code, 0);
    assert.deepStrictEqual(res.asked, []);
    assert.strictEqual(snapshot(r), before);
  });

  await check('any answer but y or yes writes nothing', async () => {
    for (const answer of ['', 'n', 'x', 'yep', 'no y']) {
      const res = await sync(r, { isTTY: true, answer });
      assert.deepStrictEqual(res.asked, ['Update 2 project(s)? [y/N] ']);
      assert.strictEqual(res.code, 0);
      assert.ok(!res.err.includes(DONE), res.err);
      assert.strictEqual(snapshot(r), before, `answer ${JSON.stringify(answer)}`);
    }
  });

  await check('--dry-run lists every file and never asks, even with --yes', async () => {
    const res = await sync(r, { dry: true, yes: true, isTTY: true, answer: 'y' });
    assert.deepStrictEqual(res.asked, []);
    assert.strictEqual(res.code, 0);
    for (const l of ['would inject convention block -> app/CLAUDE.md', 'would remove stale folder: oldfolder']) assert.ok(res.err.includes(l), `${l}\n${res.err}`);
    assert.match(res.err, /would update README block: .*knowledge/);
    assert.match(res.err, /would add: .*notes/);
    assert.doesNotMatch(res.err, /skip \(exists\)|unchanged: |Syncing/);
    assert.strictEqual(snapshot(r), before);
  });

  await check('y and yes update', async () => {
    for (const answer of ['y', ' YES ']) {
      const d = tmp();
      old(path.join(d, 'app'));
      const res = await sync(d, { isTTY: true, answer });
      assert.strictEqual(res.code, 0);
      assert.ok(res.err.endsWith(`Updated 1, unchanged 0, failed 0. ${DONE}`), res.err);
      assert.ok(!read(d, 'app', 'CLAUDE.md').includes('OLD'));
    }
  });

  await check('--yes updates and keeps the text outside blocks byte for byte', async () => {
    const res = await sync(r, { yes: true });
    assert.strictEqual(res.code, 0);
    assert.deepStrictEqual(res.asked, []);
    assert.strictEqual(res.lines.pop(), `Updated 2, unchanged 1, failed 0. ${DONE}`);
    for (const p of ['app', 'lib']) {
      const text = read(r, p, 'CLAUDE.md');
      assert.ok(text.startsWith(BEFORE) && text.endsWith(`<!-- END .ai-convention -->\n${AFTER}`) && !text.includes('OLD'), text.slice(-80));
      assert.ok(read(r, p, '.ai', 'knowledge', 'README.md').endsWith('| mine | row |\n'));
    }
    assert.strictEqual(read(r, 'lib', 'GEMINI.md'), 'no block here\n');
    assert.ok(!fs.existsSync(path.join(r, 'lib', '.ai', 'oldfolder')));
    assert.ok(!fs.existsSync(path.join(r, 'stray', '.ai', 'knowledge')));
  });

  await check('a second run has nothing to do and asks nothing', async () => {
    const now = snapshot(r);
    const res = await sync(r, { isTTY: true, answer: 'y' });
    assert.strictEqual(res.code, 0);
    assert.deepStrictEqual(res.asked, []);
    assert.strictEqual(res.lines.pop(), 'Everything is up to date.');
    assert.strictEqual(res.lines.filter((l) => l.endsWith(': unchanged')).length, 3);
    assert.strictEqual(snapshot(r), now);
  });

  await check('a failing project does not stop the others', async () => {
    const d = tmp();
    old(path.join(d, 'a'));
    write(path.join(old(path.join(d, 'new')), 'CLAUDE.md'), NEWER);
    const locked = path.join(old(path.join(d, 'locked')), 'CLAUDE.md');
    if (!isRoot) fs.chmodSync(locked, 0o444);
    old(path.join(d, 'z'));
    const newer = snapshot(path.join(d, 'new'));
    const res = await sync(d, { yes: true });
    assert.strictEqual(res.code, 1);
    const after = res.lines.slice(res.lines.lastIndexOf('  a: updated'));
    assert.ok(after.includes('  new: skipped — newer rules (9.0.0), upgrade dot-ai'), res.err);
    if (!isRoot) assert.ok(after.some((l) => /^  locked: failed part-way — EACCES.*'locked\/CLAUDE\.md'/.test(l)), res.err);
    assert.strictEqual(after.pop(), `Updated ${isRoot ? 3 : 2}, unchanged 0, failed ${isRoot ? 1 : 2}. ${DONE}`);
    assert.strictEqual(snapshot(path.join(d, 'new')), newer);
    for (const p of ['a', 'z']) assert.ok(!read(d, p, 'CLAUDE.md').includes('OLD'));
  });

  await check('--dry-run shows links, warnings and newer rules', async () => {
    const d = tmp();
    write(path.join(current(path.join(d, 'bad')), 'CLAUDE.md'), '<!-- BEGIN .ai-convention -->\nno end\n');
    const link = path.join(current(path.join(d, 'link')), '.ai', 'notes');
    fs.rmSync(link, { recursive: true });
    fs.symlinkSync(tmp(), link);
    write(path.join(current(path.join(d, 'new')), 'CLAUDE.md'), NEWER);
    const res = await sync(d, { dry: true });
    assert.deepStrictEqual(res.lines, [
      '3 project(s) found, 0 skipped',
      '  bad: unchanged',
      '    warning: bad/CLAUDE.md has an incomplete or malformed convention block — not modified',
      '  link: unchanged',
      '    skip (link): link/.ai/notes',
      '  new: skipped — newer rules (9.0.0), upgrade dot-ai',
      '    newer rules (9.0.0) — upgrade dot-ai; nothing changed in this project',
      'Nothing else to update.',
    ]);
  });

  if (!isRoot) await check('a failure says whether something was already written, without the install path', async () => {
    const d = tmp();
    const part = old(path.join(d, 'part')); // READMEs are written first, then CLAUDE.md fails
    fs.chmodSync(path.join(part, 'CLAUDE.md'), 0o444);
    const none = current(path.join(d, 'none'));
    fs.rmSync(path.join(none, '.ai', 'notes', 'README.md'));
    fs.chmodSync(path.join(none, '.ai', 'notes'), 0o555);
    const folder = current(path.join(d, 'folder')); // only an empty folder gets made
    fs.rmSync(path.join(folder, '.ai', 'archive'), { recursive: true });
    fs.rmSync(path.join(folder, '.ai', 'notes', 'README.md'));
    fs.chmodSync(path.join(folder, '.ai', 'notes'), 0o555);
    const res = await sync(d, { yes: true });
    for (const p of [none, folder]) fs.chmodSync(path.join(p, '.ai', 'notes'), 0o755);
    const last = (name) => res.lines.filter((l) => l.startsWith(`  ${name}: `)).pop();
    assert.match(last('part'), /^  part: failed part-way — EACCES/);
    assert.match(last('folder'), /^  folder: failed part-way — EACCES/);
    assert.match(last('none'), /^  none: failed — EACCES/);
    assert.ok(last('none').includes("'template/.ai/notes/README.md' -> 'none/.ai/notes/README.md'"), last('none'));
    assert.ok(!res.err.includes(ROOT), res.err);
  });

  await check('only a newer project: nothing else to update, exit 1', async () => {
    const d = tmp();
    write(path.join(current(path.join(d, 'new')), 'CLAUDE.md'), NEWER);
    const res = await sync(d, { isTTY: true, answer: 'y' });
    assert.strictEqual(res.code, 1);
    assert.deepStrictEqual(res.asked, []);
    assert.strictEqual(res.lines.pop(), 'Nothing else to update.');
  });

  await check('each project is checked again after the question', async () => {
    const d = tmp();
    for (const p of ['gone', 'newer', 'done', 'app']) old(path.join(d, p));
    const res = await sync(d, { isTTY: true, answer: () => {
      fs.rmSync(path.join(d, 'gone'), { recursive: true });
      write(path.join(d, 'newer', 'CLAUDE.md'), NEWER);
      fs.rmSync(path.join(d, 'done'), { recursive: true });
      current(path.join(d, 'done'));
      return 'y';
    } });
    assert.strictEqual(res.code, 1);
    assert.strictEqual(res.lines.pop(), `Updated 1, unchanged 1, failed 2. ${DONE}`);
    assert.ok(!fs.existsSync(path.join(d, 'gone')), 'a deleted project must not come back');
    assert.strictEqual(read(d, 'newer', 'CLAUDE.md'), NEWER);
  });

  await check('a file shared by two projects is one change', async () => {
    const d = tmp();
    old(path.join(d, 'a')); current(path.join(d, 'b'));
    fs.symlinkSync(path.join(d, 'a', 'CLAUDE.md'), path.join(d, 'b', 'CLAUDE.md'));
    const res = await sync(d, { isTTY: true, answer: 'y' });
    assert.deepStrictEqual(res.asked, ['Update 1 project(s)? [y/N] ']);
    assert.strictEqual(res.lines.pop(), `Updated 1, unchanged 1, failed 0. ${DONE}`);
  });

  await check('a linked config file outside the project is shown with its real path', async () => {
    const d = tmp(), away = tmp();
    for (const p of ['a', 'b', 'c']) current(path.join(d, p));
    write(path.join(d, 'shared.md'), BLOCK('OLD'));
    write(path.join(away, 'x.md'), BLOCK('OLD'));
    write(path.join(d, 'c', 'real.md'), BLOCK('OLD'));
    fs.symlinkSync('../shared.md', path.join(d, 'a', 'CLAUDE.md'));
    fs.symlinkSync(path.join(away, 'x.md'), path.join(d, 'b', 'AGENTS.md'));
    fs.symlinkSync('real.md', path.join(d, 'c', 'CLAUDE.md'));
    const res = await sync(d);
    assert.deepStrictEqual(res.lines.slice(1, 4), ['  a: update CLAUDE.md -> shared.md',
      `  b: update AGENTS.md -> ${away}/x.md`, '  c: update CLAUDE.md']);
  });

  await check('linked folders are left alone', async () => {
    const d = tmp(), away = tmp();
    write(path.join(away, 'README.md'), '<!-- BEGIN .ai-folder -->\nOLD\n<!-- END .ai-folder -->\n');
    const link = path.join(current(path.join(d, 'a')), '.ai', 'knowledge');
    fs.rmSync(link, { recursive: true });
    fs.symlinkSync(away, link);
    const before = snapshot(away);
    const res = await sync(d, { yes: true });
    assert.ok(res.lines.includes('  a: unchanged'), res.err);
    assert.strictEqual(snapshot(away), before);
    assert.deepStrictEqual((await doctor(d)).lines[0], '  a: ok');
  });

  await check('warnings about a file left alone are shown', async () => {
    const d = tmp();
    write(path.join(current(path.join(d, 'app')), 'CLAUDE.md'), '<!-- BEGIN .ai-convention -->\nno end\n');
    const res = await sync(d);
    assert.match(res.err, /app: unchanged\n    warning: app\/CLAUDE\.md has an incomplete/);
  });

  await check('control characters in a folder name are not printed', async () => {
    const d = tmp();
    current(path.join(d, 'a\u001b[2K\nb'));
    const res = await sync(d);
    assert.ok(res.lines.includes('  a?[2K?b: unchanged'), JSON.stringify(res.lines));
  });

  const globalFile = path.join(HOME, '.claude', 'CLAUDE.md');
  await check('--global updates the home file once, after the projects', async () => {
    const d = tmp();
    for (const p of ['.', 'a', 'b']) old(path.join(d, p));
    write(globalFile, BEFORE + BLOCK('OLD') + AFTER);
    const plain = await sync(d, { yes: true });
    assert.ok(!plain.err.includes('global config') && read(globalFile).includes('OLD'));
    old(path.join(d, 'c'));
    const res = await sync(d, { global: true, isTTY: true, answer: 'yes' });
    assert.deepStrictEqual(res.asked, ['Update 1 project(s) and global config? [y/N] ']);
    assert.ok(res.lines.includes('  global config: update CLAUDE.md'), res.err);
    assert.deepStrictEqual(res.lines.slice(-3), ['  c: updated', '  global config: updated',
      `Updated 1 and global config, unchanged 3, failed 0. ${DONE}`]);
    const text = read(globalFile);
    assert.ok(text.startsWith(BEFORE) && text.endsWith(AFTER) && !text.includes('OLD'));
  });

  await check('--global asks even if only the global config changes', async () => {
    const d = tmp();
    current(path.join(d, 'a'));
    write(globalFile, BLOCK('OLD'));
    const no = await sync(d, { global: true, isTTY: true, answer: 'n' });
    assert.deepStrictEqual(no.asked, ['Update 0 project(s) and global config? [y/N] ']);
    assert.ok(read(globalFile).includes('OLD'));
    assert.strictEqual((await sync(d, { global: true, yes: true })).code, 0);
    assert.ok(!read(globalFile).includes('OLD'));
    write(globalFile, NEWER);
    const newer = await sync(d, { global: true, yes: true });
    assert.strictEqual(newer.code, 1);
    assert.ok(newer.lines.includes('  global config: skipped — newer rules (9.0.0), upgrade dot-ai'), newer.err);
    assert.strictEqual(read(globalFile), NEWER);
    fs.rmSync(globalFile);
  });

  await check('the question: a line is the answer, end of input is no', async () => {
    const answer = (text) => {
      const input = new PassThrough(), output = new PassThrough();
      input.end(text);
      return recursive.ask('Q? ', input, output);
    };
    assert.strictEqual(await answer('y\n'), 'y');
    assert.strictEqual(await answer(''), '');
  });
}

async function doctorTests() {
  const r = tmp();
  addRow(old(path.join(r, 'app')), 'knowledge', '| [gone.md](gone.md) | x |');
  current(path.join(r, 'lib'));
  write(path.join(r, 'lib', '.ai', 'notes', 'n.md'), 'x\n');
  fs.mkdirSync(path.join(r, 'stray', '.ai', 'plans'), { recursive: true });

  await check('doctor: one line per project, totals, exit 1 with problems', async () => {
    const before = snapshot(r);
    const res = await doctor(r);
    assert.deepStrictEqual(res.lines, [
      '  app: 1 problem(s), 1 to tidy, rules out of date',
      '  lib: 1 to tidy',
      'Skipped:',
      '  stray (only plans/)',
      "1 of 2 project(s) with problems, 2 with things to tidy. Run 'dot-ai doctor' in a project for details."
        + " Run 'dot-ai sync --recursive' to update old rules.",
    ]);
    assert.strictEqual(res.code, 1);
    assert.strictEqual(snapshot(r), before);
  });

  await check('doctor: exit 0 without problems; newer rules are named', async () => {
    const d = tmp();
    current(path.join(d, 'a'));
    write(path.join(current(path.join(d, 'b')), 'CLAUDE.md'), NEWER);
    const res = await doctor(d);
    assert.deepStrictEqual(res.lines, [
      '  a: ok',
      '  b: 1 to tidy, newer rules (9.0.0)',
      "0 of 2 project(s) with problems, 1 with things to tidy. Run 'dot-ai doctor' in a project for details.",
    ]);
    assert.strictEqual(res.code, 0);
  });

  await check('doctor: global rules once, with a command that works in any folder', async () => {
    const file = path.join(HOME, '.claude', 'CLAUDE.md');
    write(file, BLOCK('OLD'));
    const d = tmp();
    current(path.join(d, 'a')); current(path.join(d, 'b'));
    const away = await doctor(d);
    assert.strictEqual(away.err.split('global rules are out of date').length, 2);
    const line = `    \u00b7 global rules are out of date: ${file} \u2014 run 'dot-ai sync --recursive --global'`;
    assert.ok(away.lines.includes(line), away.err);
    current(d);
    assert.ok((await doctor(d)).lines.includes(line));
    fs.rmSync(file);
  });
}

async function cliTests() {
  const empty = tmp(), one = tmp();
  current(path.join(one, 'a')); old(path.join(one, 'b'));
  let requests = 0;
  const server = http.createServer((req, res) => { requests++; res.end('{"latest":"99.0.0"}'); });
  await new Promise((go) => server.listen(0, '127.0.0.1', go));
  const online = { DOT_AI_NO_UPDATE_CHECK: '', CI: '', DOT_AI_REGISTRY: `http://127.0.0.1:${server.address().port}` };

  await Promise.all([
    check('--yes needs --recursive', async () => {
      const res = await cli(['sync', '--yes'], empty);
      assert.deepStrictEqual(res, { code: 2, err: '--yes only applies to sync --recursive\n' });
      assert.deepStrictEqual(fs.readdirSync(empty), []);
    }),
    check('doctor --recursive: one registry request, notice last', async () => {
      const res = await cli(['doctor', '--recursive'], one, online);
      assert.strictEqual(res.code, 0, res.err);
      assert.ok(res.err.endsWith(`\ndot-ai 99.0.0 is available (you have ${pkg.version})\n`), res.err);
      assert.strictEqual(requests, 1);
    }),
    check('sync --recursive without a terminal only previews', async () => {
      const res = await cli(['sync', '--recursive'], one);
      assert.strictEqual(res.code, 0);
      assert.ok(res.err.endsWith(`${PREVIEW}\n`), res.err);
      assert.ok(read(one, 'b', 'CLAUDE.md').includes('OLD'));
    }),
    check('sync --recursive refuses to run inside .ai/', async () => {
      const res = await cli(['sync', '--recursive', '--yes'], path.join(one, 'a', '.ai'));
      assert.strictEqual(res.code, 2);
      assert.match(res.err, /inside a \.ai\/ layer/);
    }),
  ]);
  server.close();
  await Promise.all(['sync', 'doctor'].map((command) => check(`${command} --recursive: no projects, exit 2`, async () => {
    const res = await cli([command, '--recursive'], empty);
    assert.strictEqual(res.code, 2);
    assert.match(res.err, /no \.ai\/ /);
  })));
}

(async () => {
  await logTests();
  await findTests();
  await syncTests();
  await doctorTests();
  await cliTests();
  process.exit(failures ? 1 : 0);
})();
