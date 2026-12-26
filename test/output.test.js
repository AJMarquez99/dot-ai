// test/output.test.js
'use strict';
// Names, paths and links from a project never put control characters on the terminal.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI, tmp, scaffold, addRow } = require('./doctor-fixtures');

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}

const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const SRC = path.join(__dirname, '..');

check('only log.js and the constant --help and --version texts print directly', () => {
  const files = ['bin/cli.js', ...['src/lib', 'src/commands'].flatMap((d) => fs.readdirSync(path.join(SRC, d))
    .filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`))];
  const direct = files.filter((f) => f !== 'src/lib/log.js').flatMap((f) => fs.readFileSync(path.join(SRC, f), 'utf8').split('\n')
    .filter((l) => /console\.|std(out|err)\.write|console\b.*require/.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.deepStrictEqual(direct.filter((l) => !/console\.log\((`Usage: dot-ai |pkg\.version\))/.test(l)), []);
});

if (process.platform !== 'win32') { // no such names there
  const EVIL = 'a\u001b[2K\u009b\rb\nFAKE';
  const root = path.join(tmp(), EVIL);
  fs.mkdirSync(root);
  scaffold(root);
  const ai = (...p) => path.join(root, '.ai', ...p);
  fs.mkdirSync(ai(EVIL)); // stale
  fs.writeFileSync(ai('archive', `2020-01-01_${EVIL}`), 'x');
  fs.writeFileSync(ai('knowledge', EVIL), 'x');
  addRow(root, 'notes', '| [x](gone%1b%5b2K%0aFAKE.md) | x |');
  const run = (args, cwd = root) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
    return { status: r.status, text: r.stdout + r.stderr };
  };
  const clean = (r, shown) => {
    assert.ok(!CONTROL.test(r.text), JSON.stringify(r.text));
    assert.ok(!/^FAKE/m.test(r.text), r.text);
    assert.ok(r.text.includes(shown), r.text);
  };
  const NAME = 'a?[2K??b?FAKE';
  check('doctor', () => {
    const r = run(['doctor']);
    clean(r, `stale folder (sync-removable): ${NAME}/`);
    clean(r, 'stale index entry: gone?[2K?FAKE.md');
    assert.match(r.text, /\n\n\d+ problem\(s\) found\.\n/, 'own line breaks stay');
  });
  check('context', () => clean(run(['context']), `${NAME}/.ai`));
  check('index', () => clean(run(['index', '--dry-run']), 'stale index entry: gone?[2K?FAKE.md'));
  check('prune', () => clean(run(['prune']), `2020-01-01_${NAME}`));
  check('archive', () => clean(run(['archive', '--dry-run', path.join('.ai', 'knowledge', EVIL)]), NAME));
  check('promote', () => clean(run(['promote', path.join('.ai', 'knowledge', EVIL), 'nowhere']), 'promote: '));
  check('init below it', () => { fs.mkdirSync(path.join(root, 'sub')); clean(run(['init', '--no-md', '--dry-run'], path.join(root, 'sub')), 'would add'); });
  check('sync', () => clean(run(['sync']), `removed stale folder: ${NAME}`));
  check('an unexpected error keeps its stack trace, without control characters', () => {
    fs.rmSync(ai('data', 'README.md')); fs.mkdirSync(ai('data', 'sub'));
    fs.writeFileSync(ai('data', EVIL), 'x'); fs.chmodSync(ai('data'), 0o555);
    const r = run(['index', 'data']);
    fs.chmodSync(ai('data'), 0o755);
    if (process.getuid() !== 0) clean(r, '\n    at ');
  });
  check('a linked .ai/ in doctor, sync and init', () => {
    const target = path.join(tmp(), EVIL), d = tmp();
    fs.mkdirSync(target); scaffold(d);
    fs.renameSync(path.join(d, '.ai'), path.join(target, 'layer'));
    fs.symlinkSync(path.join(target, 'layer'), path.join(d, '.ai'));
    clean(run(['doctor'], d), `.ai/ is a link to ${path.dirname(target)}/${NAME}/layer \u2014 `);
    for (const args of [['sync'], ['init', '--no-md']]) {
      clean(run(args, d), `  skip (link): .ai -> ${path.dirname(target)}/${NAME}/layer \u2014 `);
    }
    fs.rmSync(path.join(d, '.ai')); fs.symlinkSync(EVIL, path.join(d, '.ai')); // dangling
    clean(run(['sync'], d), `  skip (link): .ai -> ${NAME} \u2014 `);
  });
  check('unknown options and commands', () => { clean(run([`--${EVIL}`]), 'Unknown option'); clean(run([EVIL]), 'Unknown command'); });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nOUTPUT OK');
process.exit(failures ? 1 : 0);
