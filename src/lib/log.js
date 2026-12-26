// src/lib/log.js
'use strict';
// Everything dot-ai prints goes through here, one line per call. Names, links and
// messages from a project can hold line breaks and escape codes, so all control
// characters are replaced; for an empty line, call log('').
let captured = null;

const printable = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');

// To stderr, or to quietly()'s caller while it runs (as is: it goes through here later).
function log(line) {
  if (captured) captured.push(line);
  else console.error(printable(line));
}

// An unexpected error with its stack trace; only the message can hold project text.
function logError(e) {
  const text = e && e.stack ? e.stack.replace(e.message, () => printable(e.message)) : printable(e);
  text.split('\n').forEach(log);
}

// To stdout.
const out = (line) => console.log(printable(line));

// Run fn (not async) with its log lines returned instead of printed: { result, lines }.
function quietly(fn) {
  const outer = captured;
  const lines = [];
  captured = lines;
  try { return { result: fn(), lines }; } finally { captured = outer; }
}

module.exports = { log, logError, out, quietly };
