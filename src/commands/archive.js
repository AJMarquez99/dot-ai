// src/commands/archive.js
'use strict';
const fs = require('fs');
const path = require('path');
const { findRoot } = require('../lib/root');
const { today } = require('../lib/dates');
const { classify } = require('../lib/git-ignore');

const DATED = /^_?\d{4}-\d{2}-\d{2}_/;

// opts: { cwd, target, retain, dry }
function run(opts) {
  const { cwd, target, retain, dry } = opts;
  if (!target) { console.error('archive: missing <path> to archive.'); process.exit(2); }

  const aiDir = findRoot(cwd);
  if (!aiDir) { console.error('archive: no .ai/ directory found at or above the current directory.'); process.exit(2); }

  const abs = path.resolve(cwd, target);
  let st;
  try { st = fs.statSync(abs); } catch { console.error(`archive: not found: ${target}`); process.exit(2); }
  if (!st.isFile()) { console.error(`archive: not a file: ${target}`); process.exit(2); }

  const rel = path.relative(aiDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    console.error(`archive: ${target} is outside ${path.relative(cwd, aiDir) || '.ai'}/`); process.exit(2);
  }

  const relArch = path.relative(path.join(aiDir, 'archive'), abs);
  if (!relArch.startsWith('..') && !path.isAbsolute(relArch)) {
    console.error(`archive: ${target} is already inside archive/`); process.exit(2);
  }

  const base = path.basename(abs);
  if (DATED.test(base)) { console.error(`archive: ${base} already has a YYYY-MM-DD_ prefix.`); process.exit(2); }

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
    console.error(`archive: destination already exists: ${path.relative(cwd, dest) || dest}`);
    process.exit(2);
  }

  // _incoming/ and context/ ignore their own files, so without the _* rule archiving would expose them.
  // When git can't answer, carry on.
  if (isPrivate) {
    const relDest = path.join('archive', name);
    const c = classify(aiDir, [rel, relDest]);
    if (c.git && c.ignored.has(rel) && !c.ignored.has(relDest)) {
      console.error(`archive: ${show(abs)} is gitignored, but ${show(dest)} would not be. `
        + 'Add the _* rule to .ai/.gitignore first (see `dot-ai doctor`).');
      process.exit(2);
    }
  }

  if (dry) { console.error(`  would archive: ${show(abs)} -> ${show(dest)}`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(abs, dest);
  console.error(`  archived: ${show(abs)} -> ${show(dest)}`);
}

module.exports = { run, DATED };
