// test/git-ignore.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const gi = require('../src/lib/git-ignore');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-gi-'))); }
const g = (d, ...a) => execFileSync('git', a, { cwd: d, stdio: 'ignore' });

const d = tmp(); g(d, 'init', '-q');
const k = path.join(d, 'k'); fs.mkdirSync(path.join(k, 'drafts'), { recursive: true });
fs.writeFileSync(path.join(k, '.gitignore'), 'drafts/\nlocal.md\ntracked.md\n');
for (const f of ['local.md', 'a.md', 'tracked.md', 'README.md']) fs.writeFileSync(path.join(k, f), 'x\n');
g(d, 'add', '-f', 'k/tracked.md');

check('classify: ignored files and dirs, not tracked or plain untracked', () => {
  const r = gi.classify(k, ['drafts/', 'local.md', 'a.md', 'tracked.md']);
  assert.strictEqual(r.git, true);
  assert.deepStrictEqual([...r.ignored].sort(), ['drafts/', 'local.md']);
});
check('classify: nothing ignored -> empty set', () => {
  const r = gi.classify(k, ['a.md']);
  assert.strictEqual(r.git, true); assert.strictEqual(r.ignored.size, 0);
});
check('classify: empty names -> empty set without spawning check-ignore', () => {
  assert.strictEqual(gi.classify(k, []).ignored.size, 0);
});
check('classify: not a repo -> git:false with a reason', () => {
  const r = gi.classify(tmp(), ['a.md']);
  assert.strictEqual(r.git, false);
  assert.strictEqual(r.reason, 'not a git work tree'); assert.ok(!r.unsure);
});
check('publicIgnored: README ignored -> nothing treated as local', () => {
  const e = tmp(); g(e, 'init', '-q');
  fs.writeFileSync(path.join(e, '.gitignore'), '.ai/\n');
  const kk = path.join(e, '.ai', 'knowledge'); fs.mkdirSync(kk, { recursive: true });
  fs.writeFileSync(path.join(kk, 'README.md'), 'x\n'); fs.writeFileSync(path.join(kk, 'a.md'), 'x\n');
  const r = gi.publicIgnored(kk, ['a.md']);
  assert.strictEqual(r.ignored.size, 0); assert.strictEqual(r.note, null);
});
check('publicIgnored: no git -> empty set + note', () => {
  const r = gi.publicIgnored(tmp(), ['a.md']);
  assert.strictEqual(r.ignored.size, 0); assert.ok(r.note);
});
check('publicIgnored: normal repo -> ignored names', () => {
  assert.deepStrictEqual([...gi.publicIgnored(k, ['local.md', 'a.md']).ignored], ['local.md']);
});
// classify's answer, asked the plain way: rev-parse first, then names as they are.
function reference(dir, names) {
  const inside = gi.git(['rev-parse', '--is-inside-work-tree'], dir);
  if (inside.missing) return { git: false, reason: 'git could not be run' };
  if (/\(or any /.test(inside.err)) return { git: false, reason: 'not a git work tree' };
  if (inside.status !== 0) return { git: false, unsure: true, reason: `git rev-parse failed: ${inside.err.split('\n')[0]}` };
  if (inside.out !== 'true') return { git: false, unsure: true, reason: 'inside a git folder, not in a work tree' };
  const r = gi.git(['check-ignore', '-z', '--stdin'], dir, `${names.join('\0')}\0`);
  if (r.status === 1) return { git: true, ignored: new Set() };
  if (r.status !== 0) return { git: false, unsure: true, reason: `git check-ignore failed${r.err ? `: ${r.err.split('\n')[0]}` : ''}` };
  return { git: true, ignored: new Set(r.out.split('\0').filter(Boolean)) };
}
function withEnv(env, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { return fn(); } finally {
    for (const key of Object.keys(env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
const NAMES = ['drafts/', 'local.md', 'a.md', 'tracked.md', 'README.md'];
// A repo whose k/ is like the one above; `change` may break it.
function repo(change = () => {}) {
  const r = tmp(); g(r, 'init', '-q');
  fs.cpSync(k, path.join(r, 'k'), { recursive: true });
  change(r);
  return path.join(r, 'k');
}
const elsewhere = tmp();
fs.writeFileSync(path.join(elsewhere, '.gitignore'), 'a.md\n');
const CASES = {
  'normal repo': [repo()],
  'no repo': [(() => { const r = tmp(); fs.cpSync(k, r, { recursive: true }); return r; })()],
  'no git on PATH': [repo(), { PATH: tmp() }],
  'broken GIT_DIR': [repo(), { GIT_DIR: '/nowhere' }],
  'bare repo planted in the folder': [repo((r) => g(path.join(r, 'k'), 'init', '-q', '--bare', '.'))],
  'inside .git': [repo((r) => fs.cpSync(k, path.join(r, '.git', 'k'), { recursive: true })).replace(/k$/, '.git/k')],
  'missing folder': [path.join(elsewhere, 'gone')],
  'work tree elsewhere (config)': [repo((r) => g(r, 'config', 'core.worktree', elsewhere))],
  'work tree elsewhere (env)': [repo(), { GIT_DIR: path.join(d, '.git'), GIT_WORK_TREE: elsewhere }],
  'corrupt index': [repo((r) => fs.writeFileSync(path.join(r, '.git', 'index'), 'junk'))],
  'folder reached through a link': [(() => { const l = path.join(tmp(), 'l'); fs.symlinkSync(repo(), l); return l; })()],
  'odd names': [repo(), {}, [':a.md', ' local.md', 'local.md', 'n\nl.md', '*.md']],
};
for (const [name, [dir, env = {}, names = NAMES]] of Object.entries(CASES)) {
  check(`classify answers as if it asked rev-parse first: ${name}`, () => withEnv(env, () => {
    assert.deepStrictEqual(gi.classify(dir, names), reference(dir, names));
  }));
}

check('the answer of a git that stops before reading all its input counts', () => {
  const r = gi.git(['check-ignore', '-z', '--stdin'], CASES['corrupt index'][0], 'a\0'.repeat(1e6));
  assert.strictEqual(r.status, 128);
  assert.ok(/index file smaller/.test(r.err), r.err);
});

if (process.platform !== 'win32') {
  // A git that logs each call, then runs the real one.
  const bin = tmp(), calls = path.join(bin, 'calls');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> '${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const spawns = (fn) => {
    fs.writeFileSync(calls, '');
    withEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }, fn);
    return fs.readFileSync(calls, 'utf8').length / 2;
  };
  check('one git call for a folder with entries, none for one without', () => {
    assert.strictEqual(spawns(() => gi.classify(k, NAMES)), 1);
    assert.strictEqual(spawns(() => assert.deepStrictEqual([...gi.ignoredEntries(k, ['local.md', 'a.md'])], ['local.md'])), 1);
    assert.strictEqual(spawns(() => assert.strictEqual(gi.ignoredEntries(k, []).size, 0)), 0);
  });
}

check('every git call in src/ goes through the guarded helper', () => {
  const src = path.join(__dirname, '..', 'src');
  const users = ['lib', 'commands'].flatMap((d2) => fs.readdirSync(path.join(src, d2)).map((f) => `${d2}/${f}`))
    .filter((f) => f.endsWith('.js') && /child_process/.test(fs.readFileSync(path.join(src, f), 'utf8')));
  assert.deepStrictEqual(users, ['lib/git-ignore.js']);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nGIT-IGNORE OK');
process.exit(failures ? 1 : 0);
