// src/commands/prune.js
'use strict';
const fs = require('fs');
const path = require('path');
const { findRoot } = require('../lib/root');
const { today, daysBetween, isRealDate } = require('../lib/dates');

const DATED = /^_?(\d{4}-\d{2}-\d{2})_/;
const DEFAULT_DAYS = 90;

// The dated entries of an archive/ folder older than `days`, except _retain ones
// and names whose date isn't a real day: prune deletes what this returns.
function expired(archiveDir, days, now) {
  return fs.readdirSync(archiveDir)
    .map((name) => ({ name, date: (DATED.exec(name) || [])[1] }))
    .filter(({ name, date }) => date && isRealDate(date) && !name.includes('_retain'))
    .map(({ name, date }) => ({ name, age: daysBetween(now, date) }))
    .filter((e) => e.age > days);
}

// opts: { cwd, force, days, dry }  — prune is dry unless force is set.
function run(opts) {
  const { cwd, force } = opts;
  const days = (opts.days != null) ? opts.days : DEFAULT_DAYS;

  const aiDir = findRoot(cwd);
  if (!aiDir) { console.error('prune: no .ai/ directory found at or above the current directory.'); process.exit(2); }
  const archiveDir = path.join(aiDir, 'archive');
  if (!fs.existsSync(archiveDir)) { console.error('prune: no archive/ directory; nothing to do.'); return; }

  let count = 0;
  for (const { name, age } of expired(archiveDir, days, today())) {
    const full = path.join(archiveDir, name);
    if (!force) { console.error(`  would prune (${age}d old): ${name}`); count++; continue; }
    fs.rmSync(full, { recursive: true, force: true });
    console.error(`  pruned (${age}d old): ${name}`);
    count++;
  }
  if (force) console.error(`\nPruned ${count} item(s).`);
  else if (count) console.error(`\n${count} item(s) past the ${days}-day window. Re-run with --force to delete.`);
  else console.error('Nothing to prune.');
}

module.exports = { run, expired, DATED, DEFAULT_DAYS };
