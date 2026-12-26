// src/lib/version-line.js
'use strict';

// The `<!-- .ai-version x.y.z -->` line inside a managed block, used to never
// replace rules newer than the shipped ones. install.sh mirrors this in awk
// (newer_rules) — change both together.
const markers = require('./markers');

// Only a whole line in this exact form counts, so nothing else from a user file is ever printed.
const VERSION_LINE = /^<!-- \.ai-version ([0-9]+\.[0-9]+\.[0-9]+) -->$/;

// x.y.z compared as numbers; null sorts lowest.
function compareVersions(a, b) {
  if (a === null || b === null) return (a !== null) - (b !== null);
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

// Highest version line inside the text's blocks; null if none or if malformed.
function blockVersion(text, begin, end) {
  if (markers.scanBlocks(text, begin, end).status !== 'ok') return null;
  let inb = false, best = null;
  markers.records(text).forEach((r, i) => {
    const l = markers.norm(r, i);
    if (l === begin) inb = true;
    else if (l === end) inb = false;
    else if (inb) {
      const m = VERSION_LINE.exec(l);
      if (m && compareVersions(m[1], best) > 0) best = m[1];
    }
  });
  return best;
}

// The version in `text` if it is newer than the one in `shipped`, else null.
function newerThan(text, shipped, begin, end) {
  const v = blockVersion(text, begin, end);
  return compareVersions(v, blockVersion(shipped, begin, end)) > 0 ? v : null;
}

module.exports = { compareVersions, blockVersion, newerThan };
