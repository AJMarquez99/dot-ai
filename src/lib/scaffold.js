'use strict';
const fs = require('fs');
const path = require('path');
const { log } = require('./log');

// A link inside .ai/ can point anywhere, also in a project somebody else made, so
// nothing is ever written through one. install.sh follows the same rules.
function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

// What `aiDir` links to if it is a link itself: the real path of a folder, else the
// link's own text; null if it is no link. Nothing is ever changed through it: the
// folder belongs to wherever it really is.
function linkTarget(aiDir) {
  if (!isLink(aiDir)) return null;
  try { if (fs.statSync(aiDir).isDirectory()) return fs.realpathSync(aiDir); } catch { /* dangling */ }
  return fs.readlinkSync(aiDir);
}

// What to do about an .ai/ that links to `target`. dot-ai only works on a folder named
// .ai, so with another name there is no place to run it. install.sh says the same.
const linkAdvice = (target, there) => (target.split(path.sep).pop() === '.ai' ? there
  : 'make .ai the real folder and link the other place to it');

// True, with a line that says so, if `aiDir` is a link and so left alone.
function skipLinked(aiDir) {
  const target = linkTarget(aiDir);
  if (target === null) return false;
  log(`  skip (link): ${path.relative(process.cwd(), aiDir)} -> ${target} — ${linkAdvice(target, 'run dot-ai where the real folder is')}`);
  return true;
}

// Recursively copy a template tree into a destination, never clobbering existing
// files. npm renames any shipped `.gitignore` to `.npmignore`, so the template
// ships ignore files as `gitignore` (no dot); restore the dot here.
// A top-level name in `createOnce` is skipped whole if anything is already there.
// A linked folder or README.md is skipped whole.
// Returns an 'add' change per file copied (dry: that would be).
function copyTree(srcDir, destDir, dry, createOnce = []) {
  const changes = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const destName = entry.name === 'gitignore' ? '.gitignore' : entry.name;
    const d = path.join(destDir, destName);
    // lstat, so a dangling symlink counts as existing.
    if (createOnce.includes(entry.name) && fs.lstatSync(d, { throwIfNoEntry: false })) {
      log(`  skip (exists): ${path.relative(process.cwd(), d)}`);
    } else if ((entry.isDirectory() || entry.name === 'README.md') && isLink(d)) {
      log(`  skip (link): ${path.relative(process.cwd(), d)}`);
    } else if (entry.isDirectory()) {
      if (!dry) fs.mkdirSync(d, { recursive: true });
      changes.push(...copyTree(s, d, dry));
    } else if (fs.existsSync(d) || isLink(d)) {
      log(`  skip (exists): ${path.relative(process.cwd(), d)}`);
    } else if (dry) {
      changes.push({ kind: 'add', path: d });
      log(`  would add: ${path.relative(process.cwd(), d)}`);
    } else {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      changes.push({ kind: 'add', path: d });
      log(`  add: ${path.relative(process.cwd(), d)}`);
    }
  }
  return changes;
}

module.exports = { copyTree, isLink, linkTarget, linkAdvice, skipLinked };
