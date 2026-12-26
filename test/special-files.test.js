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
      assert.ok(i.info.some((l) => /could not verify the _\* rule/.test(l)), i.info.join('\n'));
      assert.ok(i.todo.includes("1 unlisted file(s) in notes/ — run 'dot-ai index'"), 'the rest is still checked');
      assert.deepStrictEqual(gi.publicIgnored(path.join(d, '.ai', 'data'), ['a.md']),
        { ignored: new Set(), note: 'git took too long' });
    });
  });
  check('git has a limit by default', () => assert.strictEqual(gi.limits.ms, 10000));
}

const NOT = 'the _* rule is NOT in force';
check('the _* rule is checked in every folder', () => {
  const d = project(); gitInit(d);
  assert.ok(inspect(d).info.some((l) => /_\* rule verified in force/.test(l)));
  for (const f of ['notes', 'plans']) fs.writeFileSync(path.join(d, '.ai', f, '.gitignore'), '!_*\n');
  const found = inspect(d).problems.filter((p) => p.text.startsWith(NOT));
  assert.strictEqual(found.length, 1);
  assert.ok(found[0].text.includes('_-prefixed paths in plans/, notes/ '), found[0].text);
});
check('linked and missing folders are left out of that check', () => {
  const d = project(); gitInit(d);
  fs.rmSync(path.join(d, '.ai', 'plans'), { recursive: true });
  fs.rmSync(path.join(d, '.ai', 'notes'), { recursive: true });
  fs.symlinkSync(tmp(), path.join(d, '.ai', 'notes'));
  assert.ok(inspect(d).info.some((l) => /_\* rule verified in force/.test(l)));
  fs.writeFileSync(path.join(d, '.ai', '.gitignore'), '#_*\n');
  const { text } = inspect(d).problems.find((p) => p.text.startsWith(NOT));
  assert.ok(text.includes(' .ai/, knowledge/, ') && !/notes|plans|context|_incoming/.test(text), text);
});

console.log(failures ? `\n${failures} FAILURE(S)` : '\nSPECIAL FILES OK');
process.exit(failures ? 1 : 0);
