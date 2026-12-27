// src/lib/failure.js
'use strict';
// How init, wire and sync report a run that a file-system error stopped.
const fs = require('fs');
const path = require('path');

// The state of `files` and of everything in aiDir (if given) that sync can write.
// Two levels of .ai/ are enough.
function stateOf(files, aiDir) {
  const seen = [];
  const visit = (p, depth) => {
    let st;
    try { st = fs.statSync(p, { bigint: true }); } catch { seen.push(`${p} -`); return; }
    seen.push(`${p} ${st.ino} ${st.size} ${st.mtimeNs}`);
    if (!depth || !st.isDirectory()) return;
    let names = [];
    try { names = fs.readdirSync(p); } catch { /* unreadable */ }
    for (const name of names) visit(path.join(p, name), depth - 1);
  };
  for (const f of files) visit(f, 0);
  if (aiDir) visit(aiDir, 2);
  return seen.join('\n');
}

// Call before a run; the function returned says whether anything was written since.
function watchWrites(files, aiDir) {
  const before = stateOf(files, aiDir);
  return () => stateOf(files, aiDir) !== before;
}

const failureText = (message, partial) => `failed${partial ? ' part-way' : ''} — ${message}`;

// EACCES, ENOSPC, ...: the user's to solve. Any other error is a bug in dot-ai.
const isFileError = (e) => Boolean(e) && /^E[A-Z0-9]+$/.test(e.code);

module.exports = { watchWrites, failureText, isFileError };
