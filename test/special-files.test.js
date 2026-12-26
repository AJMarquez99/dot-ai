// test/special-files.test.js
'use strict';
// Files that aren't regular ones, or are too large, are named and never opened; git
// can't hang a run; and the _* rule is checked in every folder.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { CLI, tmp, scaffold, gitInit } = require('./doctor-fixtures');
const gi = require('../src/lib/git-ignore');
const doctorCmd = require('../src/commands/doctor');
const { findProjects } = require('../src/lib/projects');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
const SRC = path.join(__dirname, '..');
const FILES = { templateAiDir: path.join(SRC, 'template', '.ai'), instructionsPath: path.join(SRC, 'agent-instructions.md') };
const inspect = (cwd) => doctorCmd.inspect({ cwd, ...FILES });
const project = () => { const d = tmp(); scaffold(d); return d; };
const MAX = 5 * 1024 * 1024;
// A run that opens a FIFO would never end: the limit makes it fail instead.
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.ok(!r.error, `${args.join(' ')} hung`);
  return r;
};
const put = (file, make) => { fs.rmSync(file, { recursive: true, force: true }); fs.mkdirSync(path.dirname(file), { recursive: true }); make(file); };
const KINDS = {
  'a folder': ['not a regular file', (f) => { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'x'), ''); }],
  'a large file': ['too large', (f) => { fs.writeFileSync(f, ''); fs.truncateSync(f, MAX + 1); }],
};
if (process.platform !== 'win32') {
  KINDS['a FIFO'] = ['not a regular file', (f) => execFileSync('mkfifo', [f])];
  KINDS['a link to a device'] = ['not a regular file', (f) => fs.symlinkSync('/dev/zero', f)];
}

check('project files are only read through project-file.js', () => {
  const files = ['bin/cli.js', ...['src/lib', 'src/commands'].flatMap((d) => fs.readdirSync(path.join(SRC, d))
    .filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`))];
  const reads = files.filter((f) => f !== 'src/lib/project-file.js').flatMap((f) => fs.readFileSync(path.join(SRC, f), 'utf8').split('\n')
    .filter((l) => /readFileSync|createReadStream|openSync/.test(l)).map((l) => `${f}: ${l.trim()}`));
  const shipped = /readFileSync\((instructionsPath|templatePath|seedPath|shipped|f), 'utf8'\)/; // f: legacyText
  assert.deepStrictEqual(reads.filter((l) => !shipped.test(l) && !l.startsWith('src/commands/promote.js')), []);
});

for (const [kind, [why, make]] of Object.entries(KINDS)) {
  const linked = kind.startsWith('a link');
  const line = (file) => `skip (${why}): ${file}`;
  const once = (r, file) => assert.strictEqual(r.stderr.split('\n').filter((l) => l.trim() === line(file)).length, 1, `${line(file)}\n${r.stderr}`);
  check(`sync: ${kind}`, () => {
    const d = project();
    // sync never follows a linked README, whatever it links to.
    const names = ['CLAUDE.md', ...(linked ? [] : ['.ai/notes/README.md', '.ai/_incoming/README.md', '.ai/mine/README.md'])];
    for (const n of names) put(path.join(d, n), make);
    fs.writeFileSync(path.join(d, 'GEMINI.md'), '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n');
    for (const args of [['--dry-run'], []]) {
      const r = run(d, 'sync', ...args);
      assert.strictEqual(r.status, 0, r.stderr);
      for (const n of names) once(r, n === 'CLAUDE.md' ? path.join(d, n) : n);
    }
    assert.ok(!fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8').includes('OLD'), 'the rest is updated');
    assert.ok(linked || fs.existsSync(path.join(d, '.ai', 'mine')), 'a folder that can\'t be judged is kept');
    const rec = run(d, 'sync', '--recursive');
    assert.strictEqual(rec.status, 0, rec.stderr);
    once(rec, 'CLAUDE.md');
  });
  check(`init: ${kind}`, () => {
    const d = project();
    for (const n of ['CLAUDE.md', '.claude/settings.local.json']) put(path.join(d, n), make);
    const r = run(d, 'init', '--claude');
    assert.strictEqual(r.status, 0, r.stderr);
    for (const n of ['CLAUDE.md', path.join('.claude', 'settings.local.json')]) once(r, n);
  });
  check(`doctor and index: ${kind}`, () => {
    const d = project();
    const names = ['CLAUDE.md', '.ai/.gitignore', '.ai/notes/README.md', '.ai/skills/README.md', ...(linked ? [] : ['.ai/_incoming/README.md'])];
    for (const n of names) put(path.join(d, n), make);
    const r = run(d, 'doctor');
    assert.strictEqual(r.status, 0, r.stderr);
    for (const n of names) assert.ok(r.stderr.split('\n').includes(`  · ${line(n)}`), `${n}\n${r.stderr}`);
    put(path.join(d, '.ai', 'data', '_README.md'), make);
    const i = run(d, 'index');
    assert.strictEqual(i.status, 0, i.stderr);
    for (const n of ['.ai/notes/README.md', '.ai/skills/README.md', '.ai/data/_README.md']) once(i, n);
  });
  check(`user-level config: ${kind}`, () => {
    const d = project(), file = path.join(process.env.HOME, '.claude', 'CLAUDE.md');
    put(file, make);
    try {
      once(run(d, 'sync', '--global'), file);
      assert.ok(run(d, 'doctor').stderr.includes(`  · ${line(file)}\n`));
    } finally { fs.rmSync(file, { recursive: true }); }
  });
}
check('a file of exactly the limit is read', () => {
  const d = project();
  const text = '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n';
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), text + 'x'.repeat(MAX - text.length));
  const r = run(d, 'sync');
  assert.match(r.stderr, /updated block in/);
});
check('a .git file that is too large skips the project', () => {
  const d = tmp(), p = path.join(d, 'p');
  fs.mkdirSync(p); scaffold(p);
  KINDS['a large file'][1](path.join(p, '.git'));
  assert.deepStrictEqual(findProjects(d), { projects: [], skipped: [{ dir: p, reason: '.git is too large' }] });
});

if (process.platform !== 'win32') {
  const withLimit = (ms, fn) => {
    const was = gi.limits.ms; gi.limits.ms = ms;
    const start = Date.now();
    try { fn(); } finally { gi.limits.ms = was; }
    assert.ok(Date.now() - start < 4000, `took ${Date.now() - start} ms`);
  };
  check('git that never answers is stopped, once per project', () => {
    const d = project(); gitInit(d);
    put(path.join(d, '.ai', 'data', '.gitignore'), KINDS['a FIFO'][1]); // git opens it
    for (const f of ['data', 'notes', 'plans']) fs.writeFileSync(path.join(d, '.ai', f, 'a.md'), 'x\n');
    withLimit(500, () => {
      const i = inspect(d);
      assert.ok(!i.info.some((l) => /in force/.test(l)), i.info.join('\n'));
      assert.deepStrictEqual(i.problems, [{ fix: 'hand',
        text: 'git did not answer \u2014 could not verify that private files are ignored; check the .gitignore files in this project' }]);
      assert.ok(i.todo.includes("1 unlisted file(s) in notes/ — run 'dot-ai index'"), 'the rest is still checked');
      assert.deepStrictEqual(gi.publicIgnored(path.join(d, '.ai', 'data'), ['a.md']),
        { ignored: new Set(), note: 'git did not answer', unsure: true });
    });
  });
  // The same through the commands, with a git that hangs and the limit shortened.
  const hanging = (d, args, on = '') => {
    const bin = tmp();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *${on}*) exec sleep 20 ;; esac\nPATH="${process.env.PATH}" exec git "$@"\n`, { mode: 0o755 });
    const code = `require(${JSON.stringify(path.join(SRC, 'src/lib/git-ignore'))}).limits.ms = 400;`
      + `process.argv.splice(1, 0, ${JSON.stringify(CLI)}); require('module').runMain();`;
    const r = spawnSync(process.execPath, ['-e', code, '--', ...args],
      { cwd: d, encoding: 'utf8', timeout: 10000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.ok(!r.error, 'hung');
    return r;
  };
  for (const on of ['', 'check-ignore']) {
    check(`archive refuses a private file when git${on && ` ${on}`} hangs, and moves others`, () => {
      const d = project(); gitInit(d);
      const files = [['_incoming', 's.csv'], ['context', 's.md'], ['plans', '_p.md']];
      for (const p of files) fs.writeFileSync(path.join(d, '.ai', ...p), 'x');
      for (const p of files) {
        for (const flags of [[], ['--dry-run']]) {
          const r = hanging(d, ['archive', ['.ai', ...p].join('/'), ...flags], on);
          assert.strictEqual(r.status, 2, r.stderr);
          assert.ok(r.stderr.includes('archive: git did not answer; nothing moved'), r.stderr);
          assert.ok(fs.existsSync(path.join(d, '.ai', ...p)));
        }
      }
      fs.writeFileSync(path.join(d, '.ai', 'plans', 'open.md'), 'x');
      assert.strictEqual(hanging(d, ['archive', '.ai/plans/open.md'], on).status, 0);
    });
  }
  check('index adds no public rows when git hangs', () => {
    const d = project(); gitInit(d);
    for (const f of ['a.md', '_b.md']) fs.writeFileSync(path.join(d, '.ai', 'data', f), 'x');
    fs.rmSync(path.join(d, '.ai', 'notes', 'README.md'));
    const before = fs.readFileSync(path.join(d, '.ai', 'data', 'README.md'), 'utf8');
    const r = hanging(d, ['index', '--private']);
    assert.strictEqual(r.status, 1, r.stderr);
    assert.strictEqual(r.stderr.split('git did not answer').length, 2, r.stderr);
    assert.strictEqual(fs.readFileSync(path.join(d, '.ai', 'data', 'README.md'), 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(d, '.ai', 'notes', 'README.md')));
    assert.ok(fs.readFileSync(path.join(d, '.ai', 'data', '_README.md'), 'utf8').includes('_b.md'));
  });
  check('doctor never calls a project clean when git hangs, whichever call it is', () => {
    for (const on of ['rev-parse', 'check-ignore', 'ls-files']) {
      const d = project(); gitInit(d);
      const r = hanging(d, ['doctor'], on);
      assert.strictEqual(r.status, 1, r.stderr);
      assert.ok(r.stderr.includes('\u2717 git did not answer') && !/in force|no problems|structure is fine/.test(r.stderr), r.stderr);
    }
  });
  check('git has a limit by default', () => assert.strictEqual(gi.limits.ms, 10000));
}

const POSIX = process.platform !== 'win32';
const NOT = 'the _* rule is NOT in force';
check('the _* rule is checked in every folder', () => {
  const d = project(); gitInit(d);
  assert.ok(inspect(d).info.some((l) => /_\* rule verified in force/.test(l)));
  const odd = POSIX ? [' docs', ':x'] : [];
  for (const f of ['notes', 'plans', 'skills', 'docs', ...odd]) {
    fs.mkdirSync(path.join(d, '.ai', f), { recursive: true });
    fs.writeFileSync(path.join(d, '.ai', f, '.gitignore'), '!_*\n');
  }
  const found = inspect(d).problems.filter((p) => p.text.startsWith(NOT));
  assert.strictEqual(found.length, 1);
  assert.ok(found[0].text.includes(`_-prefixed paths in ${[...odd, 'docs', 'notes', 'plans', 'skills'].join('/, ')}/ (`), found[0].text);
});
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
      assert.ok(oneLine(r.stderr) && r.stderr.trim().split('\n').length === 1 && r.stderr.includes('nothing moved'), r.stderr);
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
    assert.ok(oneLine(r.stderr), r.stderr);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
    assert.ok(fs.readFileSync(path.join(d, '.ai', 'data', '_README.md'), 'utf8').includes('_b.md'));
  });
  check(`${kind}: doctor reports a problem`, () => {
    const r = run(broken(), 'doctor');
    assert.strictEqual(r.status, 1, r.stderr);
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
check('linked and missing folders are left out of that check', () => {
  const d = project(); gitInit(d);
  fs.rmSync(path.join(d, '.ai', 'plans'), { recursive: true });
  fs.rmSync(path.join(d, '.ai', 'notes'), { recursive: true });
  fs.symlinkSync(tmp(), path.join(d, '.ai', 'notes'));
  assert.ok(inspect(d).info.some((l) => /_\* rule verified in force/.test(l)));
  fs.writeFileSync(path.join(d, '.ai', '.gitignore'), '#_*\n');
  const { text } = inspect(d).problems.find((p) => p.text.startsWith(NOT));
  assert.ok(text.includes(' .ai/, archive/, audits/, ') && !/notes|plans|context|_incoming/.test(text), text);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nSPECIAL FILES OK');
process.exit(failures ? 1 : 0);
