// src/lib/housekeeping.js
'use strict';
const fs = require('fs');
const path = require('path');
const { git } = require('./git-ignore');
const { daysBetween } = require('./dates');

const LESSON_DAYS = 60;
const GIT_LOG_LIMIT_MS = 3000;

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Last commit day of each file in `dir`, as Map<name relative to dir, YYYY-MM-DD>.
// Empty when git can't answer in time.
function commitDays(dir) {
  const days = new Map();
  const r = git(['-c', 'log.showSignature=false', 'log', '-z', '--format=%x00%ct', '--name-only', '--relative', '--', '.'],
    dir, undefined, GIT_LOG_LIMIT_MS);
  if (r.status !== 0) return days;
  // Per commit: NUL, time, NUL, newline, then its names, each ending in NUL. So an
  // empty field comes before each time, and never before a name.
  const fields = r.out.split('\0');
  let day = null;
  fields.forEach((field, i) => {
    if (!field) return;
    if (fields[i - 1] === '') { day = utcDay(Number(field) * 1000); return; }
    const name = field.replace(/^\n/, '');
    if (!(days.get(name) >= day)) days.set(name, day);
  });
  return days;
}

// How many files in lessons/ are older than `days`: by last commit, else file date.
function oldLessons(aiDir, now, days = LESSON_DAYS) {
  const dir = path.join(aiDir, 'lessons');
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; } // missing or unreadable
  const files = [];
  for (const name of names) {
    if (name.startsWith('.') || name === 'README.md' || name === '_README.md') continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) files.push({ name, day: utcDay(st.mtimeMs) });
    } catch { /* dangling link, unreadable */ }
  }
  if (!files.length) return 0; // no need to ask git
  const committed = commitDays(dir);
  return files.filter((f) => daysBetween(now, committed.get(f.name) || f.day) > days).length;
}

module.exports = { oldLessons, LESSON_DAYS };
