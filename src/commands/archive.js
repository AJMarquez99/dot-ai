// src/commands/archive.js
'use strict';
const fs = require('fs');
const path = require('path');
const { findRoot } = require('../lib/root');
const { today } = require('../lib/dates');
const { fileStates, NO_ANSWER } = require('../lib/git-ignore');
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
    const has = (...states) => [...from, ...to].some((s) => states.includes(s));
    if (has('hung')) { log(`archive: ${NO_ANSWER}; nothing moved`); process.exit(2); }
    const committable = from.includes('open') && !from.includes('ignored'); // already
    const inRepo = from.some((s) => s !== 'none') && !committable;
    if (inRepo && to.includes('open')) {
      log(`archive: ${show(abs)} ${from.includes('ignored') ? 'is gitignored' : 'may be private (git could not check it)'}, but ${show(dest)} would not be. `
        + 'Add the _* rule to .ai/.gitignore first (see `dot-ai doctor`).');
      process.exit(2);
    }
    if (inRepo && to.includes('unknown') && !to.includes('ignored')) {
      log(`archive: git could not check ${show(dest)}; nothing moved`);
      process.exit(2);
    }
  }

  if (dry) { log(`  would archive: ${show(abs)} -> ${show(dest)}`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(abs, dest);
  log(`  archived: ${show(abs)} -> ${show(dest)}`);
}

module.exports = { run, DATED };
