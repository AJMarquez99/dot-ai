// src/lib/project-file.js
'use strict';
// Reading files of a project, which somebody else may have made: only regular files
// (or links to them) of a sensible size. Opening a FIFO or a device could wait or
// read forever. install.sh follows the same rules (readable).
const fs = require('fs');

const MAX_BYTES = 5 * 1024 * 1024;

// Why `file` is not to be opened, or null: then it is fine, missing, or out of reach.
function unusable(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return 'not a regular file';
  return st.size > MAX_BYTES ? 'too large' : null;
}

// The line that says so: `name` is the file as the user knows it.
const skipLine = (why, name) => `skip (${why}): ${name}`;

// The text of a file. Callers ask unusable() first, to skip the file; one that
// didn't gets a file-system error instead of an open.
function readProjectFile(file) {
  const why = unusable(file);
  if (why) throw Object.assign(new Error(`${why}: ${file}`), { code: 'EUNUSABLE' });
  return fs.readFileSync(file, 'utf8');
}

module.exports = { unusable, skipLine, readProjectFile };
