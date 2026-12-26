// test/archive.test.js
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
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-arch-'))); }
function scaffold(d) { execFileSync(process.execPath, [CLI, 'sync'], { cwd: d, stdio: 'ignore' }); }
function archive(cwd, args, now = '2026-06-14') {
  const r = spawnSync(process.execPath, [CLI, 'archive', ...args],
    { cwd, encoding: 'utf8', env: { ...process.env, DOT_AI_NOW: now } });
  return { ok: r.status === 0, code: r.status, stderr: r.stderr };
}
const exists = (...p) => fs.existsSync(path.join(...p));

let d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'plans', 'old.md'), '# old plan\n');
check('archive moves the file with a date prefix', () => {
  const r = archive(d, ['.ai/plans/old.md']);
  assert.ok(r.ok, r.stderr);
  assert.ok(exists(d, '.ai', 'archive', '2026-06-14_old.md'), 'dated file should exist in archive/');
  assert.ok(!exists(d, '.ai', 'plans', 'old.md'), 'source should be gone');
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'plans', 'keep.md'), 'x\n');
check('archive --retain inserts _retain before the extension', () => {
  const r = archive(d, ['.ai/plans/keep.md', '--retain']);
  assert.ok(r.ok, r.stderr);
  assert.ok(exists(d, '.ai', 'archive', '2026-06-14_keep_retain.md'), 'retained name expected');
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'plans', 'dry.md'), 'x\n');
check('archive --dry-run writes nothing', () => {
  const r = archive(d, ['.ai/plans/dry.md', '--dry-run']);
  assert.ok(r.ok, r.stderr);
  assert.ok(exists(d, '.ai', 'plans', 'dry.md'), 'source must remain');
  assert.ok(!exists(d, '.ai', 'archive', '2026-06-14_dry.md'), 'nothing archived');
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'plans', '2026-01-01_already.md'), 'x\n');
check('archive refuses an already-dated file', () => {
  const r = archive(d, ['.ai/plans/2026-01-01_already.md']);
  assert.ok(!r.ok, 'should exit non-zero');
});

d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, 'outside.md'), 'x\n');
check('archive refuses a path outside .ai/', () => {
  const r = archive(d, ['outside.md']);
  assert.ok(!r.ok, 'should exit non-zero');
});

d = tmp(); scaffold(d);
check('archive refuses a missing file', () => {
  const r = archive(d, ['.ai/plans/nope.md']);
  assert.ok(!r.ok, 'should exit non-zero');
});

// Refuses to clobber an existing archived file with the same date+name.
d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'plans', 'dup.md'), 'first\n');
archive(d, ['.ai/plans/dup.md']); // -> 2026-06-14_dup.md
fs.writeFileSync(path.join(d, '.ai', 'guidelines', 'dup.md'), 'second\n');
check('archive refuses to clobber an existing archived file', () => {
  const r = archive(d, ['.ai/guidelines/dup.md']);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.strictEqual(fs.readFileSync(path.join(d, '.ai', 'archive', '2026-06-14_dup.md'), 'utf8'), 'first\n');
  assert.ok(exists(d, '.ai', 'guidelines', 'dup.md'), 'second source must remain');
});

// Refuses a target already inside archive/.
d = tmp(); scaffold(d);
fs.writeFileSync(path.join(d, '.ai', 'archive', 'loose.md'), 'x\n');
check('archive refuses a target already inside archive/', () => {
  const r = archive(d, ['.ai/archive/loose.md']);
  assert.ok(!r.ok, 'should exit non-zero');
});

// Private files (any segment under .ai/ starts with _) keep one leading _.
function place(dir, rel) {
  const p = path.join(dir, '.ai', rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'x\n');
  return p;
}
for (const [src, flags, expected] of [
  ['plans/_foo.md', [], '_2026-06-14_foo.md'],
  ['plans/_foo.md', ['--retain'], '_2026-06-14_foo_retain.md'],
  ['plans/_drafts/foo.md', [], '_2026-06-14_foo.md'],
  ['_incoming/foo.md', ['--retain'], '_2026-06-14_foo_retain.md'],
  ['context/foo.md', [], '_2026-06-14_foo.md'],
  ['context/sub/foo.md', ['--retain'], '_2026-06-14_foo_retain.md'],
  ['plans/context/foo.md', [], '2026-06-14_foo.md'],
  ['plans/foo.md', [], '2026-06-14_foo.md'],
]) {
  d = tmp(); scaffold(d);
  const source = place(d, src);
  check(`archive ${[src, ...flags].join(' ')} -> ${expected}`, () => {
    const r = archive(d, [`.ai/${src}`, ...flags]);
    assert.ok(r.ok, r.stderr);
    assert.ok(exists(d, '.ai', 'archive', expected), `got: ${fs.readdirSync(path.join(d, '.ai', 'archive'))}`);
    assert.ok(!fs.existsSync(source), 'source should be gone');
  });
}

d = tmp(); scaffold(d);
const dated = place(d, 'plans/_2026-01-01_foo.md');
check('archive refuses an already-dated private file', () => {
  const r = archive(d, ['.ai/plans/_2026-01-01_foo.md']);
  assert.ok(!r.ok, 'should exit non-zero');
  assert.ok(fs.existsSync(dated), 'source must remain');
});

d = tmp(); scaffold(d);
place(d, 'plans/_dup.md');
const second = place(d, 'plans/_drafts/dup.md');
check('archive dry-run and clobber refusal work for private names', () => {
  const preview = archive(d, ['.ai/plans/_dup.md', '--dry-run']);
  assert.ok(preview.ok, preview.stderr);
  assert.ok(preview.stderr.includes('would archive: .ai/plans/_dup.md -> .ai/archive/_2026-06-14_dup.md'),
    preview.stderr);
  assert.ok(!exists(d, '.ai', 'archive', '_2026-06-14_dup.md'), 'dry-run writes nothing');
  assert.ok(archive(d, ['.ai/plans/_dup.md']).ok);
  assert.ok(!archive(d, ['.ai/plans/_drafts/dup.md']).ok, 'should exit non-zero');
  assert.ok(fs.existsSync(second), 'second source must remain');
});

// The archived private file must stay ignored by the shipped .ai/.gitignore alone.
d = tmp(); scaffold(d);
execFileSync('git', ['init', '-q'], { cwd: d, stdio: 'ignore' });
for (const [src, dest] of [['plans/_foo.md', '_2026-06-14_foo.md'], ['context/state.md', '_2026-06-14_state.md']]) {
  place(d, src);
  check(`archived ${src} is still gitignored`, () => {
    const r = archive(d, [`.ai/${src}`]);
    assert.ok(r.ok, r.stderr);
    assert.ok(exists(d, '.ai', 'archive', dest), 'private name expected');
    execFileSync('git', ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '-q',
      `.ai/archive/${dest}`], { cwd: d, stdio: 'ignore' });
  });
}

// Refuse when a file git ignores now would become committable in archive/.
// Global and system excludes are neutralised so only the project's rules apply.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: tmp(),
});
function project({ repo = true, rule = true } = {}) {
  const dir = tmp(); scaffold(dir);
  if (repo) execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  if (!rule) fs.writeFileSync(path.join(dir, '.ai', '.gitignore'), '');
  return dir;
}
const archived = (dir) => fs.readdirSync(path.join(dir, '.ai', 'archive')).sort();

for (const [src, ...flags] of [['_incoming/secret.csv'], ['_incoming/secret.csv', '--dry-run'], ['context/state.md']]) {
  d = project({ rule: false });
  const secret = place(d, src);
  const untouchedArchive = archived(d);
  check(`archive ${[src, ...flags].join(' ')} refuses to make an ignored file committable`, () => {
    const r = archive(d, [`.ai/${src}`, ...flags]);
    assert.ok(!r.ok, 'should exit non-zero');
    assert.strictEqual(r.code, 2);
    for (const part of [src, '_*', '.ai/.gitignore', 'dot-ai doctor']) {
      assert.ok(r.stderr.includes(part), `missing "${part}" in: ${r.stderr}`);
    }
    assert.ok(fs.existsSync(secret), 'source must remain');
    assert.deepStrictEqual(archived(d), untouchedArchive);
  });
}

for (const [label, opts, src] of [
  ['with the shipped _* rule', {}, '_incoming/secret.csv'],
  ['outside a repo', { repo: false, rule: false }, '_incoming/secret.csv'],
  ['an ordinary file without the _* rule', { rule: false }, 'plans/foo.md'],
  ['a private file that is not ignored', { rule: false }, 'plans/_foo.md'],
]) {
  d = project(opts);
  const source = place(d, src);
  check(`archive still works ${label}`, () => {
    const r = archive(d, [`.ai/${src}`]);
    assert.ok(r.ok, r.stderr);
    assert.ok(!fs.existsSync(source), 'source should be gone');
  });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nARCHIVE OK');
process.exit(failures ? 1 : 0);
