// src/lib/git-ignore.js
'use strict';
const { spawnSync } = require('child_process');

// A project can come with a git repo of its own inside .ai/, and its config can name
// programs for git to run. These settings stop the ways found with rev-parse,
// check-ignore, ls-files and log --name-only (log also needs log.showSignature=false);
// another subcommand may run other configured programs.
const SAFE_ARGS = [
  '-c', 'safe.bareRepository=explicit', // don't use a folder that is itself a bare repo (git 2.38+)
  '-c', 'core.fsmonitor=false',         // the core.fsmonitor program
  '-c', 'fetch.bundleURI=',             // see GIT_ALLOW_PROTOCOL
];
// A partial clone fetches the objects it lacks, which can start remote.*.uploadpack,
// core.sshCommand, an ext:: url or a credential program.
const SAFE_ENV = {
  GIT_NO_LAZY_FETCH: '1',     // never start that fetch (git 2.45+)
  GIT_ALLOW_PROTOCOL: 'none', // older git: the fetch can't connect. A bundle address is
                              // tried first and asks for passwords anyway, so it is emptied above
};

// Run git, tolerating its absence. status null means git could not be executed,
// or took longer than `timeout` ms (default: no limit). Every git call must go
// through here, for the settings above.
function git(args, cwd, input, timeout) {
  // C locale: git translates its messages, and doctor matches one.
  const r = spawnSync('git', [...SAFE_ARGS, ...args], {
    cwd, encoding: 'utf8', input, timeout, env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C', ...SAFE_ENV },
  });
  if (r.error) return { ok: false, status: null, out: '', err: '' };
  return { ok: true, status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// Which of `names` (relative to `dir`; dirs may end in '/') does git ignore?
// One check-ignore spawn. Tracked paths are never reported (a force-added file is
// shareable). Returns { git: false, reason } when git can't answer.
function classify(dir, names) {
  const inside = git(['rev-parse', '--is-inside-work-tree'], dir);
  if (!inside.ok) return { git: false, reason: 'git could not be run' };
  if (inside.status !== 0) return { git: false, reason: 'not a git work tree (or git failed)' };
  if (inside.out !== 'true') return { git: false, reason: 'not a git work tree' };
  if (names.length === 0) return { git: true, ignored: new Set() };
  const r = git(['check-ignore', '-z', '--stdin'], dir, `${names.join('\0')}\0`);
  if (r.status === 1) return { git: true, ignored: new Set() };
  if (r.status !== 0) return { git: false, reason: `git check-ignore failed${r.err ? `: ${r.err.split('\n')[0]}` : ''}` };
  return { git: true, ignored: new Set(r.out.split('\0').filter(Boolean)) };
}

// The ignored subset of a folder's public candidates, for index rows. If the
// folder's README.md is itself ignored (e.g. the whole .ai/ is gitignored), the
// index is never shared, so nothing needs a name-only row.
function publicIgnored(dir, names) {
  const c = classify(dir, [...names, 'README.md']);
  if (!c.git) return { ignored: new Set(), note: c.reason };
  if (c.ignored.has('README.md')) return { ignored: new Set(), note: null };
  return { ignored: c.ignored, note: null };
}

module.exports = { SAFE_ARGS, SAFE_ENV, git, classify, publicIgnored };
