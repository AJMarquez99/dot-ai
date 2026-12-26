// src/lib/log.js
'use strict';
// Progress lines go to stderr, or to quietly()'s caller while it runs.
let captured = null;

function log(line) {
  if (captured) captured.push(line);
  else console.error(line);
}

// Run fn (not async) with its log lines returned instead of printed: { result, lines }.
function quietly(fn) {
  const outer = captured;
  const lines = [];
  captured = lines;
  try { return { result: fn(), lines }; } finally { captured = outer; }
}

module.exports = { log, quietly };
