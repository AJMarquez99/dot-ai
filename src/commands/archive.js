// src/commands/archive.js
'use strict';
const fs = require('fs');
const path = require('path');
const { findRoot } = require('../lib/root');
const { today } = require('../lib/dates');
const { fileStates, NO_ANSWER, GIT_HELP } = require('../lib/git-ignore');
const { log } = require('../lib/log');

const DATED = /^_?\d{4}-\d{2}-\d{2}_/;

// opts: { cwd, target, retain, dry }
function run(opts) {
  const { cwd, target, retain, dry } = opts;
  if (!target) { log('archive: missing <path> to archive.'); process.exit(2); }

  const aiDir = findRoot(cwd);
  if (!aiDir) { log('archive: no .ai/ directory found at or above the current directory.'); process.exit(2); }

  const abs = path.resolve(cwd, target);
  let st;
  try { st = fs.statSync(abs); } catch { log(`archive: not found: ${target}`); process.exit(2); }
  if (!st.isFile()) { log(`archive: not a file: ${target}`); process.exit(2); }

  const rel = path.relative(aiDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    log(`archive: ${target} is outside ${path.relative(cwd, aiDir) || '.ai'}/`); process.exit(2);
  }

  const relArch = path.relative(path.join(aiDir, 'archive'), abs);
  if (!relArch.startsWith('..') && !path.isAbsolute(relArch)) {
    log(`archive: ${target} is already inside archive/`); process.exit(2);
  }

  const base = path.basename(abs);
  if (DATED.test(base)) { log(`archive: ${base} already has a YYYY-MM-DD_ prefix.`); process.exit(2); }

  // git ignores names starting with _, so a private file must keep (or gain) a leading one.
  // context/ files are ignored by their folder, which they lose here.
  const segments = rel.split(path.sep);
  const isPrivate = segments[0].toLowerCase() === 'context' || segments.some((s) => s.startsWith('_'));
  let name = isPrivate ? `_${today()}_${base.replace(/^_/, '')}` : `${today()}_${base}`;
  if (retain) {
    const ext = path.extname(name);
    name = ext ? `${name.slice(0, -ext.length)}_retain${ext}` : `${name}_retain`;
  }
  const dest = path.join(aiDir, 'archive', name);
  const show = (p) => path.relative(cwd, p) || p;

  if (fs.existsSync(dest)) {
    log(`archive: destination already exists: ${path.relative(cwd, dest) || dest}`);
    process.exit(2);
  }

  // _incoming/ and context/ ignore their own files, so without the _* rule archiving would expose them.
  // Without git there is nothing to expose. A git that can't tell leaves it open, so stop.
  if (isPrivate) {
    const from = fileStates(aiDir, abs), to = fileStates(aiDir, dest);
    const says = (states, state) => states.some((s) => s.state === state);
    const refuse = (why) => { log(`archive: ${why}`); process.exit(2); };
    const { reason } = [...to, ...from].find((s) => s.state === 'unknown') || {};
    if (reason === NO_ANSWER) refuse(`${NO_ANSWER}; nothing moved — ${GIT_HELP}`);
    // Already committable? Only the project's own answer counts, not that of a repo the
    // file sits in: archive/ belongs to the project.
    const committable = from[0].state === 'open' && !says(from, 'ignored');
    const noRepo = to.every((s) => s.state === 'none');
    if (!committable && !noRepo && says(to, 'open')) {
      refuse(`${show(abs)} ${says(from, 'ignored') ? 'is gitignored' : 'may be private'}, but ${show(dest)} would not be. `
        + 'Add the _* rule to .ai/.gitignore first (see `dot-ai doctor`).');
    }
    if (!committable && !noRepo && to[0].state !== 'ignored') { // nor does one in archive/
      refuse(`git could not check if this file stays private (${reason || 'archive/ is a repo of its own'}); nothing moved${reason ? ` — ${GIT_HELP}` : ''}`);
    }
  }

  if (dry) { log(`  would archive: ${show(abs)} -> ${show(dest)}`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(abs, dest);
  log(`  archived: ${show(abs)} -> ${show(dest)}`);
}

module.exports = { run, DATED };
