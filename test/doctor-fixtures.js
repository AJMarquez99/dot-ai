// test/doctor-fixtures.js
'use strict';
// Shared by the doctor tests. Require it first: it isolates the environment.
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
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-doc-'))); }
function sync(d) { execFileSync(process.execPath, [CLI, 'sync'], { cwd: d, stdio: 'ignore' }); }
// A fresh scaffold, made by sync once and then copied.
const SCAFFOLD = tmp(); sync(SCAFFOLD);
function scaffold(d) {
  assert.ok(!fs.existsSync(path.join(d, '.ai')), 'scaffold is for a folder without .ai/');
  fs.cpSync(SCAFFOLD, d, { recursive: true });
}
function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
}
// Run doctor with stderr captured whether it passes or fails.
function doctorErr(cwd, env) {
  const r = spawnSync(process.execPath, [CLI, 'doctor'],
    { cwd, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  return { ok: r.status === 0, stderr: (r.stderr || '') + (r.stdout || '') };
}
const addRow = (dd, folder, row) => fs.appendFileSync(path.join(dd, '.ai', folder, 'README.md'), `${row}\n`);
const incomingDir = (dd) => path.join(dd, '.ai', '_incoming');
const incomingFile = (dd, name) => fs.writeFileSync(path.join(incomingDir(dd), name), 'x\n');

module.exports = { CLI, tmp, sync, scaffold, gitInit, doctorErr, addRow, incomingDir, incomingFile };
