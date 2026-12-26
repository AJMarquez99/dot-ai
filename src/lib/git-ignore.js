// src/lib/git-ignore.js
'use strict';
const fs = require('fs');
const path = require('path');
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

// How long git may take. A project can hold files that make it wait forever.
const limits = { ms: 10000 };
const hung = new Set(); // projects in which it took longer: git isn't asked there again
const projectOf = (dir) => dir.split(`${path.sep}.ai`)[0];
const gaveUp = (dir) => hung.has(projectOf(dir));
const NO_ANSWER = 'git did not answer';
// No command to paste: in a project somebody else made, git can run what its config names.
const GIT_HELP = 'if you trust this project, repair its git repository, then try again';

// Run git, tolerating its absence. status null means git could not be executed,
// or (timedOut) was stopped after `timeout` ms. Every git call must go through
// here, for the settings above.
function git(args, cwd, input, timeout = limits.ms) {
  const none = { ok: false, status: null, out: '', err: '' };
  if (gaveUp(cwd)) return { ...none, timedOut: true };
  // C locale: git translates its messages, and doctor matches one.
  const r = spawnSync('git', [...SAFE_ARGS, ...args], {
    cwd, encoding: 'utf8', input, timeout, maxBuffer: 2 ** 26, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C', ...SAFE_ENV },
  });
  // EPIPE with a status: git stopped before reading all of `input`, and that is its answer.
  if (r.error && !(r.error.code === 'EPIPE' && r.status !== null)) {
    const timedOut = r.error.code === 'ETIMEDOUT';
    if (timedOut && timeout >= limits.ms) hung.add(projectOf(cwd));
    return { ...none, timedOut, missing: r.error.code === 'ENOENT' };
  }
  return { ok: true, status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// Is there a .git at or above `dir`? Not opened.
function inRepo(dir) {
  let at;
  try { at = fs.realpathSync(dir); } catch { return false; }
  for (;; at = path.dirname(at)) {
    try { fs.lstatSync(path.join(at, '.git')); return true; } catch { /* go on */ }
    if (at === path.dirname(at)) return false;
  }
}

const firstLine = (r) => (r.err ? `: ${r.err.split('\n')[0]}` : '');

// What a git call that failed in `dir` says, as { state, reason }: 'missing' (there is no
// git), 'none' (no repo) or 'unknown'. Only git's own "not a git repository (or any of
// the parent directories)" without a .git to be seen means no repo. A bad GIT_DIR ("not a
// git repository: '<path>'"), a refused owner or a corrupt repo leaves open whether files
// are safe.
function failure(r, dir, what) {
  if (r.timedOut) return { state: 'unknown', reason: NO_ANSWER };
  if (r.missing) return { state: 'missing', reason: 'git could not be run' };
  if (/not a git repository \(or any (of the )?parent/i.test(r.err) && !inRepo(dir)) return { state: 'none', reason: 'not a git work tree' };
  return { state: 'unknown', reason: `git ${what} failed${firstLine(r)}` };
}

// Is `dir` in a work tree? { state: 'repo' }, or as failure() says.
function repoState(dir) {
  const r = git(['rev-parse', '--is-inside-work-tree'], dir);
  if (r.status !== 0) return failure(r, dir, 'rev-parse');
  return r.out === 'true' ? { state: 'repo' } : { state: 'unknown', reason: 'inside a git folder, not in a work tree' };
}

// What git's index has under `dir`: { files, links }, sets of paths relative to it, links
// being submodules, checked out or not. Or { state, reason } as failure() says.
function indexed(dir) {
  const r = git(['ls-files', '-s', '-z'], dir);
  if (r.status !== 0) return failure(r, dir, 'ls-files');
  const files = new Set(), links = new Set();
  for (const e of r.out.split('\0').filter(Boolean)) {
    (e.startsWith('160000 ') ? links : files).add(e.slice(e.indexOf('\t') + 1));
  }
  return { files, links };
}

// Does the repo of `dir` leave the files in its folder `name` alone? So for a submodule,
// and for another repo as long as nothing in it is tracked: git adds files beside tracked
// ones whatever .git is there. A .git alone proves nothing, so git has to confirm it.
function isSeparate(dir, name, index) {
  if (index.links.has(name)) return true;
  const full = path.join(dir, name);
  try { fs.lstatSync(path.join(full, '.git')); } catch { return false; }
  if ([...index.files, ...index.links].some((f) => f.startsWith(`${name}/`))) return false;
  const [own, outer] = [full, dir].map((d) => git(['rev-parse', '--show-toplevel', '--absolute-git-dir'], d));
  if (own.status !== 0 || outer.status !== 0) return false;
  const [top, gitDir] = own.out.split('\n');
  // The same git dir: GIT_DIR is set, or .git leads back to the outer repo.
  if (gitDir === outer.out.split('\n')[1]) return false;
  try { return fs.realpathSync(top) === fs.realpathSync(full); } catch { return false; }
}

// The ignored ones of `names` from a single git call, or null if that can't tell.
// The paths are absolute, so that git refuses them if `dir` is outside its work tree.
function quickIgnored(dir, names) {
  // git reads a leading ':' as pathspec syntax, and git() trims a leading space.
  if (!names.length || names.some((n) => /^[:\s]/.test(n))) return null;
  let real;
  try { real = fs.realpathSync(dir); } catch { return null; }
  const byPath = new Map(names.map((n) => [`${real}${path.sep}${n}`, n]));
  const r = git(['check-ignore', '-z', '--stdin'], dir, `${[...byPath.keys()].join('\0')}\0`);
  if (r.status === 1) return new Set();
  if (r.status !== 0) return null;
  const ignored = r.out.split('\0').filter(Boolean).map((p) => byPath.get(p));
  return ignored.includes(undefined) ? null : new Set(ignored);
}

// Which of `names` (relative to `dir`; dirs may end in '/') does git ignore?
// One git call if all is well; more only to find the reason. Tracked paths are never reported (a force-added file is
// shareable). Returns { git: false, reason } when git can't answer. With unsure
// there is a repo, or git took too long to say: nothing is known about any of `names`,
// so callers must not go on as they do where there is no git. One path inside a
// submodule is enough for that, so don't mix folders.
function classify(dir, names) {
  const quick = quickIgnored(dir, names);
  if (quick) return { git: true, ignored: quick };
  const no = ({ state, reason }) => ({ git: false, reason, ...(state === 'unknown' && { unsure: true }) });
  const inside = repoState(dir);
  if (inside.state !== 'repo') return no(inside);
  if (names.length === 0) return { git: true, ignored: new Set() };
  const r = git(['check-ignore', '-z', '--stdin'], dir, `${names.join('\0')}\0`);
  if (r.status === 1) return { git: true, ignored: new Set() };
  if (r.status !== 0) return no(failure(r, dir, 'check-ignore'));
  return { git: true, ignored: new Set(r.out.split('\0').filter(Boolean)) };
}

// The ignored subset of a folder's public candidates, for index rows. If the
// folder's README.md is itself ignored (e.g. the whole .ai/ is gitignored), the
// index is never shared, so nothing needs a name-only row.
function publicIgnored(dir, names) {
  const c = classify(dir, [...names, 'README.md']);
  if (!c.git) return { ignored: new Set(), note: c.reason, ...(c.unsure && { unsure: true }) };
  if (c.ignored.has('README.md')) return { ignored: new Set(), note: null };
  return { ignored: c.ignored, note: null };
}

// What git says about one file, as { state, reason }: 'ignored', 'open', 'none' (no repo
// there) or 'unknown'. Asked from `dir` and from the file's own folder, which can be in another
// repo (a submodule, a clone), as each repo only knows its own rules.
function fileStates(dir, file) {
  const own = path.dirname(file);
  return [dir, ...(own !== dir && fs.existsSync(own) ? [own] : [])].map((from) => {
    const name = path.relative(from, file);
    const c = classify(from, [name]);
    if (c.git) return { state: c.ignored.has(name) ? 'ignored' : 'open' };
    return { state: c.unsure ? 'unknown' : 'none', reason: c.reason };
  });
}

// publicIgnored without the note: no names, no git call.
function ignoredEntries(dir, names) {
  return names.length ? publicIgnored(dir, names).ignored : new Set();
}

module.exports = { limits, gaveUp, firstLine, repoState, indexed, isSeparate, NO_ANSWER, GIT_HELP, SAFE_ARGS, SAFE_ENV, git, classify, fileStates, publicIgnored, ignoredEntries };
