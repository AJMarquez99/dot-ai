// test/nested-repos.test.js
'use strict';
// Other repos inside .ai/, and a git that fails: doctor, archive, index and sync never
// take "git can't tell" for "nothing to worry about".
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI, tmp, scaffold, gitInit } = require('./doctor-fixtures');
const doctorCmd = require('../src/commands/doctor');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
const SRC = path.join(__dirname, '..');
const FILES = { templateAiDir: path.join(SRC, 'template', '.ai'), instructionsPath: path.join(SRC, 'agent-instructions.md') };
const inspect = (cwd) => doctorCmd.inspect({ cwd, ...FILES });
const project = () => { const d = tmp(); scaffold(d); return d; };
const HELP = '\u2014 if you trust this project, repair its git repository, then try again';
const POSIX = process.platform !== 'win32';

// Three ways another repo can sit in .ai/<name>: git answers for none of the paths in
// a submodule, checked out or not.
const NESTED = {
  'a checked-out submodule': (d, at, up) => git(d, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', up, at),
  'a submodule that is not checked out': (d, at, up) => {
    git(d, 'update-index', '--add', '--cacheinfo', `160000,${git(up, 'rev-parse', 'HEAD').trim()},${at}`);
    fs.mkdirSync(path.join(d, at), { recursive: true });
  },
  'a plain repo': (d, at) => { fs.mkdirSync(path.join(d, at), { recursive: true }); gitInit(path.join(d, at)); },
};
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
};
const upstream = () => {
  const up = tmp(); gitInit(up);
  git(up, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
  return up;
};
const cli = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1' } });
for (const [kind, add] of Object.entries(NESTED)) {
  const checkedOut = !kind.includes('not checked out');
  check(`${kind} in .ai/ hides no other folder from doctor, and sync keeps it`, () => {
    const d = project(); gitInit(d);
    add(d, '.ai/ext', upstream());
    const r = cli(d, 'doctor');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(/verified in force/.test(r.stderr) && /no problems found/.test(r.stderr), r.stderr);
    for (const args of [['sync', '--dry-run'], ['sync', '--recursive'], ['sync']]) {
      assert.ok(!/(remove|removed) .*ext/.test(cli(d, ...args).stderr));
      assert.ok(fs.existsSync(path.join(d, '.ai', 'ext')), args.join(' '));
    }
    fs.writeFileSync(path.join(d, '.ai', 'notes', '.gitignore'), '!_*\n');
    const bad = cli(d, 'doctor');
    assert.strictEqual(bad.status, 1, bad.stderr);
    assert.ok(bad.stderr.includes('_-prefixed paths in notes/ ('), bad.stderr);
    assert.ok(!/no problems found|in force \(git/.test(bad.stderr), bad.stderr);
  });
  check(`${kind} in a folder leaves index able to tell ignored files`, () => {
    const d = project(); gitInit(d);
    add(d, '.ai/data/ext', upstream());
    fs.writeFileSync(path.join(d, '.ai', 'data', '.gitignore'), 'local.md\n');
    for (const f of ['local.md', 'a.md']) fs.writeFileSync(path.join(d, '.ai', 'data', f), 'x');
    const r = cli(d, 'index', 'data');
    const text = fs.readFileSync(path.join(d, '.ai', 'data', 'README.md'), 'utf8');
    assert.ok(!r.stderr.includes('unavailable') && text.includes('`local.md` (local)') && text.includes('[a.md]') && text.includes('ext/'), r.stderr + text);
  });
  check(`archive doesn't expose a private file from ${kind}`, () => {
    const d = project(); gitInit(d);
    add(d, '.ai/ext', upstream());
    fs.writeFileSync(path.join(d, '.ai', 'ext', '_x.md'), 'x');
    if (checkedOut) fs.writeFileSync(path.join(d, '.ai', 'ext', '.gitignore'), '_*\n');
    const rules = path.join(d, '.ai', '.gitignore'), shipped = fs.readFileSync(rules);
    fs.writeFileSync(rules, '');
    const r = cli(d, 'archive', '.ai/ext/_x.md');
    assert.strictEqual(r.status, 2, r.stderr);
    assert.ok(fs.existsSync(path.join(d, '.ai', 'ext', '_x.md')));
    fs.writeFileSync(rules, shipped);
    assert.strictEqual(cli(d, 'archive', '.ai/ext/_x.md').status, 0);
  });
}
// A repo is there and git runs, but fails.
const FAILING = {
  'a corrupt index': [(d) => fs.writeFileSync(path.join(d, '.git', 'index'), 'junk'), {}, /index file smaller than expected/],
  'a refused owner': [() => {}, { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }, /(dubious ownership|unsafe repository)/],
  'a broken .git': [(d) => fs.rmSync(path.join(d, '.git', 'HEAD')), {}, /not a git repository/],
};
for (const [kind, [breakIt, env, reason]] of Object.entries(FAILING)) {
  const run = (d, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: d, encoding: 'utf8',
    env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env } });
  const broken = () => { const d = project(); gitInit(d); breakIt(d); return d; };
  const oneLine = (text) => text.split('\n').filter((l) => reason.test(l)).length === 1;
  check(`${kind}: archive refuses a private file, moves others`, () => {
    const d = broken();
    for (const f of ['_p.md', 'open.md']) fs.writeFileSync(path.join(d, '.ai', 'plans', f), 'x');
    for (const flags of [[], ['--dry-run']]) {
      const r = run(d, 'archive', '.ai/plans/_p.md', ...flags);
      assert.strictEqual(r.status, 2, r.stderr);
      assert.ok(oneLine(r.stderr) && r.stderr.trim().split('\n').length === 1 && r.stderr.includes('nothing moved') && r.stderr.endsWith(`${HELP}\n`), r.stderr);
    }
    assert.ok(fs.existsSync(path.join(d, '.ai', 'plans', '_p.md')));
    assert.strictEqual(run(d, 'archive', '.ai/plans/open.md').status, 0);
  });
  check(`${kind}: index adds no public rows`, () => {
    const d = broken();
    for (const f of ['a.md', '_b.md']) fs.writeFileSync(path.join(d, '.ai', 'data', f), 'x');
    const file = path.join(d, '.ai', 'data', 'README.md'), before = fs.readFileSync(file, 'utf8');
    const r = run(d, 'index', '--private');
    assert.strictEqual(r.status, 1, r.stderr);
    assert.ok(oneLine(r.stderr) && r.stderr.includes('no README.md updated: ') && r.stderr.endsWith(`${HELP}\n`), r.stderr);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
    assert.ok(fs.readFileSync(path.join(d, '.ai', 'data', '_README.md'), 'utf8').includes('_b.md'));
  });
  check(`${kind}: doctor reports a problem`, () => {
    const r = run(broken(), 'doctor');
    assert.strictEqual(r.status, 1, r.stderr);
    for (const l of r.stderr.split('\n').filter((x) => x.includes('\u2717'))) assert.ok(l.endsWith(HELP), l);
    assert.ok(/\u2717 could not check/.test(r.stderr) && reason.test(r.stderr) && !/in force \(git|no problems|structure is fine|inert/.test(r.stderr), r.stderr);
  });
}
check('a failing ls-files is a problem for doctor', () => {
  const d = project(); gitInit(d);
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *ls-files*) echo 'fatal: boom' >&2; exit 128 ;; esac\nPATH="${process.env.PATH}" exec git "$@"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [CLI, 'doctor'], { cwd: d, encoding: 'utf8', env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}` } });
  assert.strictEqual(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes('fatal: boom'), r.stderr);
});
check('no repo, or no git: archive, index and doctor work as before', () => {
  for (const [repo, env] of [[false, {}], [true, { PATH: tmp() }]]) {
    const d = project(); if (repo) gitInit(d);
    fs.writeFileSync(path.join(d, '.ai', 'plans', '_p.md'), 'x'); fs.writeFileSync(path.join(d, '.ai', 'data', 'a.md'), 'x');
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', ...env } });
    assert.strictEqual(run('archive', '.ai/plans/_p.md').status, 0);
    assert.strictEqual(run('index').status, 0);
    assert.ok(fs.readFileSync(path.join(d, '.ai', 'data', 'README.md'), 'utf8').includes('[a.md]'));
    const r = run('doctor');
    assert.strictEqual(r.status, 0, r.stderr);
  }
});
if (POSIX && process.getuid() !== 0) check('doctor copes with a folder that cannot be opened', () => {
  const d = project(); gitInit(d);
  const locked = path.join(d, '.ai', 'locked');
  fs.mkdirSync(locked); fs.chmodSync(locked, 0);
  try { assert.strictEqual(typeof cli(d, 'doctor').status, 'number'); assert.doesNotThrow(() => inspect(d)); } finally { fs.chmodSync(locked, 0o700); }
});
// A .git in a folder doesn't stop the project's repo from adding the files beside it,
// unless it is a repo and nothing in the folder is tracked yet.
const PLANTED = {
  'an empty .git folder': (n) => fs.mkdirSync(path.join(n, '.git')),
  'an empty .git file': (n) => fs.writeFileSync(path.join(n, '.git'), ''),
  'a repo without HEAD': (n) => { gitInit(n); fs.rmSync(path.join(n, '.git', 'HEAD')); },
  'a link named .git to the project repo': (n, d) => fs.symlinkSync(path.join(d, '.git'), path.join(n, '.git')),
  'a real repo beside tracked files': (n, d) => { git(d, 'add', '.ai/notes/README.md'); gitInit(n); },
};
for (const [kind, plant] of Object.entries(PLANTED)) {
  check(`${kind} in notes/ doesn't hide it from doctor`, () => {
    const d = project(); gitInit(d);
    plant(path.join(d, '.ai', 'notes'), d);
    fs.writeFileSync(path.join(d, '.ai', 'notes', '.gitignore'), '!_*\n');
    const r = cli(d, 'doctor');
    assert.strictEqual(r.status, 1, r.stderr);
    assert.ok(!/in force \(git/.test(r.stderr) && /(paths|rule) in notes\//.test(r.stderr), r.stderr);
  });
}
check('GIT_DIR in the environment doesn\'t make a planted .git a repo of its own', () => {
  const d = project(); gitInit(d);
  fs.mkdirSync(path.join(d, '.ai', 'notes', '.git'));
  fs.writeFileSync(path.join(d, '.ai', 'notes', '.gitignore'), '!_*\n');
  const r = spawnSync(process.execPath, [CLI, 'doctor'], { cwd: d, encoding: 'utf8',
    env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', GIT_DIR: path.join(d, '.git'), GIT_WORK_TREE: d } });
  assert.ok(r.stderr.includes('_-prefixed paths in notes/ ('), r.stderr);
});
check('an empty folder stays if git fails in a repo, and goes without a repo or git', () => {
  for (const [breakIt, env, stays] of [
    [(d) => { gitInit(d); FAILING['a corrupt index'][0](d); }, {}, true],
    [gitInit, {}, false], [() => {}, {}, false], [gitInit, { PATH: tmp() }, false],
  ]) {
    const d = project(), docs = path.join(d, '.ai', 'docs');
    breakIt(d); fs.mkdirSync(docs);
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', ...env } }).stderr;
    assert.strictEqual(run('doctor').includes('stale folder (sync-removable): docs/'), !stays);
    assert.strictEqual(run('sync', '--dry-run').includes('would remove stale folder: docs'), !stays);
    assert.strictEqual(run('sync', '--recursive').includes('remove docs/'), !stays);
    const out = run('sync');
    assert.strictEqual(fs.existsSync(docs), stays, out);
    assert.strictEqual(/kept: docs\/ \(git .*index file smaller/.test(out), stays, out);
  }
});
check('sync asks git only if there is a folder to remove, and then once', () => {
  const bin = tmp(), calls = path.join(bin, 'calls');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nPATH="${process.env.PATH}" exec git "$@"\n`, { mode: 0o755 });
  const d = project(); gitInit(d);
  const count = () => {
    fs.writeFileSync(calls, '');
    spawnSync(process.execPath, [CLI, 'sync'], { cwd: d, env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}` } });
    return fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length;
  };
  assert.strictEqual(count(), 0);
  for (const f of ['docs', 'more']) fs.mkdirSync(path.join(d, '.ai', f));
  assert.strictEqual(count(), 1);
  assert.ok(!fs.existsSync(path.join(d, '.ai', 'docs')) && !fs.existsSync(path.join(d, '.ai', 'more')));
});
check('archive: a private file in a submodule without rules is judged by the project', () => {
  for (const [state, status, text] of [['ignored', 0, 'archived:'], ['open', 2, 'would not be'], ['unverifiable', 2, 'nothing moved']]) {
    const d = project(); gitInit(d);
    NESTED['a checked-out submodule'](d, '.ai/ext', upstream());
    fs.writeFileSync(path.join(d, '.ai', 'ext', '_x.md'), 'x');
    if (state === 'open') fs.writeFileSync(path.join(d, '.ai', '.gitignore'), '');
    if (state === 'unverifiable') {
      fs.rmSync(path.join(d, '.ai', 'archive'), { recursive: true });
      NESTED['a submodule that is not checked out'](d, '.ai/archive', upstream());
    }
    const r = cli(d, 'archive', '.ai/ext/_x.md');
    assert.strictEqual(r.status, status, state + r.stderr);
    assert.ok(r.stderr.includes(text), state + r.stderr);
    assert.strictEqual(fs.existsSync(path.join(d, '.ai', 'ext', '_x.md')), status === 2);
  }
});
check('archive: a repo in _incoming/ that ignores nothing is still private to the project', () => {
  const d = project(); gitInit(d);
  NESTED['a plain repo'](d, '.ai/_incoming/clone');
  fs.writeFileSync(path.join(d, '.ai', '_incoming', 'clone', 'a.md'), 'x');
  fs.writeFileSync(path.join(d, '.ai', '.gitignore'), '');
  assert.strictEqual(cli(d, 'archive', '.ai/_incoming/clone/a.md').status, 2);
});
check('archive: a repo in .ai/ of a project without git changes nothing', () => {
  const d = project();
  NESTED['a plain repo'](d, '.ai/ext');
  fs.writeFileSync(path.join(d, '.ai', 'ext', '.gitignore'), '_*\n');
  fs.writeFileSync(path.join(d, '.ai', 'ext', '_x.md'), 'x');
  assert.strictEqual(cli(d, 'archive', '.ai/ext/_x.md').status, 0);
});
check('no message suggests a git command where git failed', () => {
  // git lists the tracked file, then fails or hangs.
  for (const [then, ms] of [["echo 'fatal: boom' >&2; echo 'run: git config x' >&2; exit 128", 10000], ['exec sleep 20', 400]]) {
    const d = project(); gitInit(d);
    fs.writeFileSync(path.join(d, '.ai', 'plans', '_p.md'), 'x'); git(d, 'add', '-f', '.ai/plans/_p.md');
    fs.writeFileSync(path.join(d, '.ai', 'plans', '_q.md'), 'x');
    const bin = tmp();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *check-ignore*) ${then} ;; esac\nPATH="${process.env.PATH}" exec git "$@"\n`, { mode: 0o755 });
    const code = `require(${JSON.stringify(path.join(SRC, 'src/lib/git-ignore'))}).limits.ms = ${ms};`
      + `process.argv.splice(1, 0, ${JSON.stringify(CLI)}); require('module').runMain();`;
    for (const args of [['doctor'], ['index'], ['archive', '.ai/plans/_q.md'], ['sync']]) {
      const { stderr } = spawnSync(process.execPath, ['-e', code, '--', ...args], { cwd: d, encoding: 'utf8',
        env: { ...process.env, DOT_AI_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}` } });
      assert.ok(!/['\x60]git |git (status|rm|config)/.test(stderr), stderr);
      if (args[0] === 'doctor') assert.ok(stderr.includes('tracked by git') && stderr.includes(HELP), stderr);
    }
  }
});

// The _ paths that are there, not only made-up names.
const ruleCase = (name, rules, files, named, unnamed = []) => check(`doctor names _ paths git doesn't ignore: ${name}`, () => {
  const d = project(); gitInit(d);
  for (const [f, text] of Object.entries({ ...files, ...rules })) {
    fs.mkdirSync(path.dirname(path.join(d, '.ai', f)), { recursive: true });
    fs.writeFileSync(path.join(d, '.ai', f), text);
  }
  const r = cli(d, 'doctor');
  if (!named.length) { assert.strictEqual(r.status, 0, r.stderr); assert.ok(/verified in force/.test(r.stderr), r.stderr); return; }
  assert.strictEqual(r.status, 1, r.stderr);
  const l = r.stderr.split('\n').find((x) => x.includes('\u2717 git does not ignore '));
  assert.ok(l, r.stderr);
  for (const n of named) assert.ok(l.includes(n), `${n}\n${l}`);
  for (const n of unnamed) assert.ok(!l.includes(n), `${n}\n${l}`);
  assert.ok(!/verified in force|rm --cached|'git /.test(r.stderr) && /remove the line .*!/i.test(r.stderr), r.stderr);
});
ruleCase('a rule in a deeper folder', { 'notes/a/b/.gitignore': '!_*\n' }, { 'notes/a/b/_s.md': 'x', 'notes/a/_t.md': 'x' }, ['notes/a/b/_s.md'], ['_t.md']);
ruleCase('a rule for one name', { 'notes/.gitignore': '!_secret.md\n' }, { 'notes/_secret.md': 'x', 'notes/_b.md': 'x' }, ['notes/_secret.md'], ['_b.md']);
ruleCase('a rule for one folder', { 'notes/.gitignore': '!_drafts/\n' }, { 'notes/_drafts/_x/a.md': 'x' }, ['notes/_drafts'], ['_x']);
ruleCase('the probe name ignored again', { 'notes/.gitignore': '!_*\n_dot-ai-doctor-probe.md\n' }, { 'notes/_s.md': 'x' }, ['notes/_s.md']);
ruleCase('directly in .ai/, with an odd name', {}, { '.gitignore': '_*\n!_o*\n', '_o:d d.md': 'x' }, ['_o:d d.md']);
ruleCase('none', {}, { 'notes/a/_s.md': 'x', '_x/_y/a.md': 'x', '_incoming/_f.csv': 'x' }, []);
ruleCase('many', { 'notes/.gitignore': '!_*\n' }, Object.fromEntries([...'abcdefgh'].map((c) => [`notes/_${c}.md`, 'x'])), ['notes/_a.md', 'notes/_e.md', '3 more'], ['_f.md']);
check('doctor leaves links and other repos out when it looks for _ paths', () => {
  const d = project(); gitInit(d);
  const out = tmp();
  fs.writeFileSync(path.join(out, '_s.md'), 'x'); fs.writeFileSync(path.join(out, '.gitignore'), '!_*\n');
  fs.symlinkSync(out, path.join(d, '.ai', 'notes', 'linked'));
  for (const kind of Object.keys(NESTED)) {
    const at = `.ai/data/${kind.replace(/\W/g, '')}`;
    NESTED[kind](d, at, upstream());
    fs.writeFileSync(path.join(d, at, '_s.md'), 'x'); fs.writeFileSync(path.join(d, at, '.gitignore'), '!_*\n');
  }
  const r = cli(d, 'doctor');
  assert.ok(r.status === 0 && /verified in force/.test(r.stderr), r.stderr);
});
check('doctor says when it did not look at everything', () => {
  const { limits } = doctorCmd, was = limits.entries, d = project(); gitInit(d);
  limits.entries = 20;
  let i;
  try { i = inspect(d); } finally { limits.entries = was; }
  assert.ok(!i.info.some((l) => /in force/.test(l)) && i.info.some((l) => /_\* rule checked in part: .* 20 /.test(l)), i.info.join('\n'));
  assert.ok(limits.entries >= 10000);
});
check('archive: a repo in archive/ is not asked in place of the project', () => {
  const plant = (d) => {
    gitInit(path.join(d, '.ai', 'archive'));
    fs.writeFileSync(path.join(d, '.ai', 'archive', '.gitignore'), '_*\n');
  };
  for (const [kind, breakIt, status] of [
    ['corrupt index', FAILING['a corrupt index'][0], 2], ['sound', () => {}, 0],
    ['no rule', (d) => fs.writeFileSync(path.join(d, '.ai', '.gitignore'), ''), 0], // committable before as well
  ]) {
    const d = project(); gitInit(d); plant(d); breakIt(d);
    fs.writeFileSync(path.join(d, '.ai', 'plans', '_p.md'), 'x');
    const r = cli(d, 'archive', '.ai/plans/_p.md');
    assert.strictEqual(r.status, status, kind + r.stderr);
    assert.strictEqual(fs.existsSync(path.join(d, '.ai', 'plans', '_p.md')), status === 2);
  }
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nNESTED REPOS OK');
process.exit(failures ? 1 : 0);
