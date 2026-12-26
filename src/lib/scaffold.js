'use strict';
const fs = require('fs');
const path = require('path');

// Recursively copy a template tree into a destination, never clobbering existing
// files. npm renames any shipped `.gitignore` to `.npmignore`, so the template
// ships ignore files as `gitignore` (no dot); restore the dot here.
// A top-level name in `createOnce` is skipped whole if anything is already there.
// Returns an 'add' change per file copied (dry: that would be).
function copyTree(srcDir, destDir, dry, createOnce = []) {
  const changes = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const destName = entry.name === 'gitignore' ? '.gitignore' : entry.name;
    const d = path.join(destDir, destName);
    // lstat, so a dangling symlink counts as existing.
    if (createOnce.includes(entry.name) && fs.lstatSync(d, { throwIfNoEntry: false })) {
      console.error(`  skip (exists): ${path.relative(process.cwd(), d)}`);
    } else if (entry.isDirectory()) {
      if (!dry) fs.mkdirSync(d, { recursive: true });
      changes.push(...copyTree(s, d, dry));
    } else if (fs.existsSync(d)) {
      console.error(`  skip (exists): ${path.relative(process.cwd(), d)}`);
    } else if (dry) {
      changes.push({ kind: 'add', path: d });
      console.error(`  would add: ${path.relative(process.cwd(), d)}`);
    } else {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      changes.push({ kind: 'add', path: d });
      console.error(`  add: ${path.relative(process.cwd(), d)}`);
    }
  }
  return changes;
}

module.exports = { copyTree };
