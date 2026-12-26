// src/commands/doctor.js
'use strict';
const fs = require('fs');
const path = require('path');
const { findRoot } = require('../lib/root');
const { FOLDERS, OPTIONAL_FOLDERS, UNINDEXED, INCOMING, isCanonical } = require('../lib/structure');
const { cascadeChain } = require('../lib/cascade');
const { isLink, linkTarget } = require('../lib/scaffold');
const { plansOnly } = require('../lib/projects');
const idx = require('../lib/index-section');
const markers = require('../lib/markers');
const { FOLDER_BEGIN, FOLDER_END, legacyText } = require('../lib/folder-readme');
const { blockVersion, compareVersions } = require('../lib/version-line');
const { BEGIN, END, buildBlock } = require('../lib/wiring');
const { today } = require('../lib/dates');
const { oldLessons, LESSON_DAYS } = require('../lib/housekeeping');
const { managedFiles, globalConfigFiles, pristineFiles } = require('./sync');
const { expired, DEFAULT_DAYS } = require('./prune');
const { git, ignoredEntries, gaveUp, inRepo, firstLine, NO_ANSWER } = require('../lib/git-ignore');
const { log } = require('../lib/log');
const { unusable, skipLine, readProjectFile } = require('../lib/project-file');

// A problem is { text, fix }; fix says what repairs it and so which hint is shown:
// 'sync' | 'git' | 'index' | 'hand' (no hint: the text says what to do).
const problem = (fix) => (text) => ({ text, fix });
const sync = problem('sync');
const hand = problem('hand');
const row = problem('index');

// What can't be read is skipped, never a crash.
function readText(file) { try { return readProjectFile(file); } catch { return null; } }
function readDir(dir) { try { return fs.readdirSync(dir); } catch { return []; } }

// Does `dir` hold a .git, so that it is a repo of its own? Not opened.
function hasOwnGit(dir) { try { fs.lstatSync(path.join(dir, '.git')); return true; } catch { return false; } }

// Is `dir` a folder whose entries can't be listed or opened?
function isLocked(dir) {
  try { if (!fs.statSync(dir).isDirectory()) return false; } catch { return false; }
  try { fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK); return false; } catch { return true; }
}

// Collect problems with the nearest .ai/ tree (read-only).
function diagnose(aiDir, templateAiDir) {
  const problems = [];
  const has = (p) => fs.existsSync(path.join(aiDir, p));

  // sync never writes through a link, so it can't restore what a broken one should be.
  const missing = (p, text) => (isLink(path.join(aiDir, p))
    ? hand(`broken link: .ai/${p} — fix or remove it by hand`) : sync(text));
  const linked = (folder) => isLink(path.join(aiDir, folder)); // sync adds nothing in it
  // Nothing can be said about what is in these.
  const locked = [...FOLDERS, INCOMING].filter((f) => !linked(f) && isLocked(path.join(aiDir, f)));

  // 1. Missing canonical folders.
  for (const f of FOLDERS) if (!has(f)) problems.push(missing(f, `missing folder: ${f}/`));

  for (const f of locked) problems.push(hand(`can't read ${f}/ — check its permissions`));

  // 2. .gitignore + its _* local-prefix rule.
  if (!has('.gitignore')) {
    problems.push(missing('.gitignore', 'missing .ai/.gitignore'));
  } else {
    const text = readText(path.join(aiDir, '.gitignore'));
    if (text !== null && !text.split(/\r?\n/).some((l) => l.trim() === '_*')) {
      problems.push(hand('.ai/.gitignore is missing the _* local-prefix rule — add the line by hand')); // sync never edits it
    }
  }

  // 3. context/ contents should be gitignored.
  if (has('context') && !linked('context') && !locked.includes('context') && !has('context/.gitignore')) {
    problems.push(missing('context/.gitignore', 'context/ has no .gitignore (its contents should be ignored)'));
  }

  // 4. Missing per-folder READMEs.
  for (const f of FOLDERS) {
    if (has(f) && !linked(f) && !locked.includes(f) && !has(`${f}/README.md`)) problems.push(missing(`${f}/README.md`, `missing README: ${f}/README.md`));
  }

  // 5. Stale non-canonical folders: only the ones that sync would remove.
  for (const name of isLink(aiDir) ? [] : readDir(aiDir)) {
    const full = path.join(aiDir, name);
    let isDir = false;
    try { isDir = fs.statSync(full).isDirectory(); } catch { /* dangling symlink */ }
    if (!isDir || linked(name)) continue;
    if (name.startsWith('_') || isCanonical(name) || name === '.ai') continue;
    if (pristineFiles(full, templateAiDir)) problems.push(sync(`stale folder (sync-removable): ${name}/`));
  }

  // 6. A nested .ai/.ai — a dir from running init/sync inside the layer (pre-1.1.2), or a stray file.
  if (has('.ai')) {
    problems.push(hand(fs.statSync(path.join(aiDir, '.ai')).isDirectory()
      ? 'nested .ai/.ai/ found — likely from running init/sync inside .ai/; move its contents up and remove it'
      : 'stray file .ai/.ai inside the layer — remove it'));
  }

  return problems;
}

function plansOnlyProblem(aiDir, info) {
  const keep = info.files ? ` (plans/ has ${info.files} file(s) — keep them before removing)` : '';
  return `plans-only .ai/ layer: ${aiDir} — likely created by a relative plansDirectory in user-level `
    + `agent settings (e.g. ~/.claude/settings.json); remove it if empty, or scaffold it with 'dot-ai init'${keep}`;
}

const indexedFolders = [...FOLDERS, ...OPTIONAL_FOLDERS].filter((f) => !UNINDEXED.includes(f));

// Index health for every indexed folder of the layer (README.md only; _README.md
// is private and not audited). Problems break the committed-index promise;
// todo is unfinished work.
function diagnoseIndexes(aiDir) {
  const problems = [], todo = [];
  for (const f of indexedFolders) {
    const dir = path.join(aiDir, f);
    const readme = path.join(dir, 'README.md');
    const raw = readText(readme);
    if (raw === null) continue;
    let pub;
    try { ({ pub } = idx.listEntries(dir)); } catch { continue; } // unreadable folder
    const rel = `${f}/README.md`;
    const text = raw.replace(/\r\n/g, '\n');
    const scan = markers.scanBlocks(text, FOLDER_BEGIN, FOLDER_END);
    if (scan.status === 'malformed') {
      problems.push(hand(`${rel} has an incomplete or malformed .ai-folder block — fix it by hand`));
    }
    if (scan.status === 'ok' && scan.blocks > 1) {
      problems.push(hand(`${scan.blocks} managed blocks in ${rel} — remove the extras by hand`));
    }
    const a = idx.auditIndex({
      text, entries: pub, ignored: ignoredEntries(dir, pub), isPublic: true,
      exists: (top) => fs.existsSync(path.join(dir, top)),
    });
    for (const r of a.privateEntries) problems.push(row(`private entry in public index: ${r} (${rel})`));
    for (const r of a.stale) problems.push(row(`stale index entry: ${r} (${rel})`));
    for (const r of a.linkedIgnored) problems.push(row(`linked entry is gitignored: ${r} (${rel})`));
    if (a.todo) todo.push(`${a.todo} TODO: describe row(s) in ${rel}`);
    if (a.missing.length) todo.push(`${a.missing.length} unlisted file(s) in ${f}/ — run 'dot-ai index'`);
  }
  return { problems, todo };
}

// Files that sit in _incoming/ without being something the user dropped there.
const NOT_WAITING = ['README.md', 'CLAUDE.md', 'GEMINI.md', 'AGENTS.md'];

// Top-level entries waiting in _incoming/; 0 if missing, not a folder, or unreadable.
function incomingWaiting(aiDir) {
  return readDir(path.join(aiDir, INCOMING)).filter((e) => !e.startsWith('.') && !NOT_WAITING.includes(e)).length;
}

// How one managed file (see sync.managedFiles) compares with what this version
// ships: { state: 'current' | 'old' | 'newer' | 'malformed' | 'none', version }.
function ruleState(m) {
  const text = readText(m.file);
  if (text === null) return { state: 'none' };
  const { status } = markers.scanBlocks(text, m.begin, m.end);
  if (status === 'malformed') return { state: 'malformed' };
  if (status === 'none') { // sync migrates an unmodified v1.0.0 README; any other is the user's
    const legacy = m.folder && m.refreshed && legacyText(m.folder);
    return { state: legacy && text.replace(/\r\n/g, '\n').startsWith(legacy) ? 'old' : 'none' };
  }
  const version = blockVersion(text, m.begin, m.end);
  const order = compareVersions(version, m.shipped);
  if (order > 0) return { state: 'newer', version };
  return { state: order < 0 && m.refreshed ? 'old' : 'current' };
}

// Drop files that are links to one already listed (AGENTS.md -> CLAUDE.md).
function distinct(files) {
  const seen = new Set();
  return files.filter(({ file }) => {
    let real;
    try { real = fs.realpathSync(file); } catch { return false; }
    return !seen.has(real) && Boolean(seen.add(real));
  });
}

const malformedLine = (name) => `${name} has an incomplete or malformed convention block — fix it by hand`;

const newerLine = (version) => `newer rules (${version}) than this dot-ai — upgrade dot-ai`;

// The highest version among files with newer rules, or null.
function newestOf(states) {
  return states.filter((s) => s.state === 'newer').map((s) => s.version).sort(compareVersions).pop() || null;
}

// A line for each file doctor reads in a project (`managed`, the .gitignore and the
// README of each indexed folder) that is not to be opened.
function skippedFiles(root, managed) {
  const others = ['.gitignore', ...indexedFolders.map((f) => path.join(f, 'README.md'))].map((p) => path.join(root, '.ai', p));
  return [...new Set([...managed, ...others])].filter(unusable)
    .map((file) => skipLine(unusable(file), path.relative(root, file)));
}

const conventionBlock = (instructionsPath) => buildBlock(fs.readFileSync(instructionsPath, 'utf8'));

// State of a project's managed blocks: { rules, newer, todo }, where newer is the
// newest version if it is newer than shipped. syncCmd is the command to suggest,
// with its location if that isn't the current folder.
function projectRules(root, { templateAiDir, instructionsPath }, syncCmd) {
  const files = distinct(managedFiles(root, conventionBlock(instructionsPath), templateAiDir))
    .map((m) => ({ ...m, ...ruleState(m) }));
  const is = (state) => files.filter((f) => f.state === state);
  const todo = is('malformed').filter((f) => !f.folder).map((f) => malformedLine(path.basename(f.file)));
  todo.push(...skippedFiles(root, files.map((f) => f.file)));
  const newer = newestOf(files);
  if (newer) return { rules: 'newer', newer, todo: [newerLine(newer), ...todo] }; // sync would refuse
  const old = is('old');
  if (old.length) {
    const readmes = old.filter((f) => f.folder).length;
    const what = old.filter((f) => !f.folder).map((f) => path.basename(f.file));
    if (readmes) what.push(`${readmes} folder README(s)`);
    todo.unshift(`rules are out of date: ${what.join(', ')} — run ${syncCmd}`);
  }
  return { rules: old.length ? 'old' : is('current').length ? 'current' : 'none', newer, todo };
}

// State of the user-level config files: { newer, todo }, as in projectRules but with
// the newer line left out of todo. syncGlobal is the command to suggest.
function globalState({ instructionsPath, syncGlobal }) {
  const shipped = blockVersion(conventionBlock(instructionsPath), BEGIN, END);
  const files = distinct(globalConfigFiles().map((file) => ({ file })))
    .map(({ file }) => ({ file, ...ruleState({ file, begin: BEGIN, end: END, shipped, folder: null, refreshed: true }) }));
  const todo = [];
  for (const { file, state } of files) {
    if (state === 'old') todo.push(`global rules are out of date: ${file} — run ${syncGlobal}`);
    if (state === 'malformed') todo.push(malformedLine(file));
    const why = unusable(file);
    if (why) todo.push(skipLine(why, file));
  }
  return { newer: newestOf(files), todo };
}

// To-do lines for the user-level config files. opts: { instructionsPath, syncGlobal };
// syncGlobal is globalState's.
function globalRules(opts) {
  const { newer, todo } = globalState(opts);
  return newer ? [newerLine(newer), ...todo] : todo;
}

// Where the .ai/ that was found is, seen from the current folder:
//   here       in it
//   subfolder  above it, in the same project
//   new-repo   above it, but outside the git repo (`repo`) the current folder is in
//   unclear    above it, with no git repo to tell a subfolder from a new project
function locate(cwd, aiDir) {
  const root = path.dirname(aiDir);
  const hasGit = (dir) => fs.existsSync(path.join(dir, '.git')); // a folder, or a file (worktree, submodule)
  let dir = path.resolve(cwd);
  if (dir === root) return { place: 'here' };
  if (dir === aiDir || dir.startsWith(aiDir + path.sep)) return { place: 'subfolder' };
  for (; dir !== root; dir = path.dirname(dir)) if (hasGit(dir)) return { place: 'new-repo', repo: dir };
  for (;; dir = path.dirname(dir)) {
    if (hasGit(dir)) return { place: 'subfolder' };
    if (dir === path.dirname(dir)) return { place: 'unclear' };
  }
}

function placeInfo({ place, repo }, aiDir) {
  if (place === 'here') return [];
  const lines = [`showing results for ${aiDir}`];
  if (place === 'new-repo') lines.unshift(`this repo has no .ai/ of its own — run 'dot-ai init' in ${repo} to add one`);
  if (place === 'unclear') lines.unshift("no .ai/ in this folder — run 'dot-ai init' here if it is a new project");
  return lines;
}

// The sync command to suggest. sync works in the current folder, so elsewhere it
// needs a location.
function syncCommand(place, aiDir) {
  return place === 'here' ? "'dot-ai sync'" : `'dot-ai sync' in ${path.dirname(aiDir)}`;
}

// The same for the user-level rules. sync --global also syncs the current folder, so
// where that would scaffold a new .ai/, or fill a plans-only one, it needs a location.
function syncGlobalCommand(place, aiDir) {
  const where = place === 'here' && !plansOnly(aiDir) ? '' : ' from a folder that has its own .ai/';
  return `'dot-ai sync --global'${where}`;
}

function housekeeping(aiDir) {
  const now = today();
  const todo = [];
  let past = 0;
  try { past = expired(path.join(aiDir, 'archive'), DEFAULT_DAYS, now).length; } catch { /* missing, unreadable */ }
  if (past) todo.push(`${past} archive file(s) past ${DEFAULT_DAYS} days — run 'dot-ai prune' to preview`);
  const lessons = oldLessons(aiDir, now);
  if (lessons) todo.push(`${lessons} lesson(s) older than ${LESSON_DAYS} days — promote or delete`);
  return todo;
}

// Everything doctor knows about the project `cwd` is in, without printing or
// exiting; null if there is no .ai/ at or above it. Problems are faults, todo is
// unfinished work, info is neither. Global config files are not covered (globalRules).
// opts: { cwd, templateAiDir, instructionsPath }
function inspect(opts) {
  const { cwd } = opts;
  const aiDir = findRoot(cwd);
  if (!aiDir) return null;

  const chain = cascadeChain(cwd);
  const layers = chain.includes(aiDir) ? chain : [aiDir, ...chain];
  const strays = layers.map((ai) => ({ ai, info: plansOnly(ai) })).filter((s) => s.info);
  const location = locate(cwd, aiDir);
  const { place } = location;
  const target = linkTarget(aiDir);
  const result = { aiDir, chain, problems: [], info: placeInfo(location, aiDir), todo: [], rules: 'none', newer: null, place };

  if (target !== null) result.info.push(`.ai/ is a link to ${target} — it is only updated from there`);
  if (!strays.some((s) => s.ai === aiDir)) { // a plans-only layer has no scaffold to check
    const ignore = diagnoseIgnore(aiDir);
    const indexes = diagnoseIndexes(aiDir);
    const project = projectRules(path.dirname(aiDir), opts, syncCommand(place, aiDir));
    const waiting = incomingWaiting(aiDir);
    result.rules = project.rules;
    result.newer = project.newer;
    // After every check that asks git: what one found doesn't count if another hung.
    const hung = gaveUp(aiDir);
    if (!hung) result.info.push(...ignore.notes);
    result.todo.push(...project.todo, ...housekeeping(aiDir), ...indexes.todo);
    if (waiting) result.todo.push(`${waiting} item(s) waiting in ${INCOMING}/`);
    result.problems.push(...diagnose(aiDir, opts.templateAiDir), ...ignore.problems.map(problem('git')), ...indexes.problems);
    if (!hung) result.problems.push(...ignore.unchecked.map(hand));
    else result.problems.push(hand(`${NO_ANSWER} — could not verify that private files are ignored; check the .gitignore files in this project`));
  }
  result.problems.push(...strays.map((s) => plansOnlyProblem(s.ai, s.info)).map(hand));
  return result;
}

// One hint per kind of fix the problems need.
function hints({ problems, place, aiDir, rules }) {
  const text = {
    sync: `${rules === 'newer' ? 'Upgrade dot-ai, then run' : 'Run'} ${syncCommand(place, aiDir)} to restore folders, READMEs, and the .gitignore rule.`,
    git: "Ignore problems above need a git fix (e.g. 'git rm --cached <path>').",
    index: "Fix those rows in the README named above; sync doesn't change index rows.",
  };
  if (isLink(aiDir)) delete text.sync; // it would change nothing: see scaffold.skipLinked
  return Object.keys(text).filter((fix) => problems.some((p) => p.fix === fix)).map((fix) => text[fix]);
}

// opts: { cwd, templateAiDir, instructionsPath }
async function run(opts) {
  const result = inspect(opts);
  if (!result) { log('doctor: no .ai/ directory found at or above the current directory.'); process.exit(2); }
  const { aiDir, chain, problems, info, place } = result;
  const user = globalState({ ...opts, syncGlobal: syncGlobalCommand(place, aiDir) });
  // One upgrade line for project and global files together, with the highest version.
  const newer = compareVersions(user.newer, result.newer) > 0 ? user.newer : result.newer;
  const todo = [...result.todo.filter((l) => l !== newerLine(result.newer)), ...user.todo];
  if (newer) todo.unshift(newerLine(newer));

  log(`dot-ai doctor — ${path.relative(opts.cwd, aiDir) || '.ai'}`);
  if (chain.length > 1) {
    log('  cascade (broad → specific):');
    [...chain].reverse().forEach((ai) => log(`    - ${ai}`));
  }
  for (const line of [...info, ...todo]) log(`  · ${line}`);
  if (problems.length === 0) {
    log(todo.length ? `  ✓ structure is fine — ${todo.length} thing(s) to tidy up` : '  ✓ no problems found');
  } else {
    for (const p of problems) log(`  ✗ ${p.text}`);
    log('');
    log(`${problems.length} problem(s) found.`);
    for (const h of hints(result)) log(`  ${h}`);
  }
  // Asked for after the local checks: they block, so a timer started before them
  // could expire before the reply is read. Last line; never changes the exit code.
  const notice = await require('../lib/update-check').releaseNotice();
  if (notice) log(notice);
  process.exit(problems.length ? 1 : 0);
}

// Verify the _* local-prefix rule is actually IN FORCE, rather than merely
// present as a line in .ai/.gitignore. Reading the line answers "is the rule
// written down"; the convention's promise is "is this path ignored", and those
// differ whenever there is no repo, a later line in .ai/.gitignore negates the
// rule, or a _-prefixed file was force-added before the rule existed.
//
// Returns { problems, notes, unchecked }, each a string[]: `notes` are states worth
// reporting that are not faults (no repo, no git), `problems` are cases where the promise
// is broken, `unchecked` are ones where a repo is there but git can't tell.
function diagnoseIgnore(aiDir) {
  const problems = [];
  const notes = [];
  const unchecked = [];

  const inside = git(['rev-parse', '--is-inside-work-tree'], aiDir);
  if (!inside.ok) {
    notes.push(`${inside.timedOut ? NO_ANSWER : 'git not on PATH'} — could not verify the _* rule is in force`);
    return { problems, notes, unchecked };
  }
  // There is a .git, so files may be at stake whatever the reason git fails.
  if (inside.status !== 0 && inRepo(aiDir)) {
    unchecked.push(`could not check the _* rule (git rev-parse failed${firstLine(inside)})`);
    return { problems, notes, unchecked };
  }
  // Only git's own "not a git repository (or any of the parent directories)" (or
  // being inside .git/, where there is no work tree) means no repo. Any other
  // failure — a bad GIT_DIR ("not a git repository: '<path>'"), a safe.directory
  // refusal, a corrupt repo — leaves the question unanswered, and must not be
  // reported as the all-clear "nothing can be committed".
  const noRepo = (inside.status === 0 && inside.out === 'false')
    || (inside.status !== 0 && /not a git repository \(or any (of the )?parent/i.test(inside.err));
  if (noRepo) {
    notes.push('not a git repository — the _* rule is inert here (nothing can be committed either)');
    return { problems, notes, unchecked };
  }
  if (inside.status !== 0 || inside.out !== 'true') {
    notes.push(`could not verify the _* rule (git rev-parse failed${firstLine(inside)})`);
    return { problems, notes, unchecked };
  }

  // check-ignore matches rules, not files, so the probes need not exist — and a
  // path that does not exist cannot be tracked, keeping this independent of the
  // index check below. Any folder can have a .gitignore of its own, so each is
  // probed, shipped or not. Not a linked one (git refuses paths beyond a link), one
  // that is a repo of its own (this repo's rules don't count there), nor a private one,
  // which the rule covers as a whole. ./ keeps git from reading a leading
  // ':' as syntax.
  const folders = ['', ...readDir(aiDir)
    .filter((f) => (f === INCOMING || !f.startsWith('_')) && fs.lstatSync(path.join(aiDir, f)).isDirectory()
      && !hasOwnGit(path.join(aiDir, f)))
    .map((f) => `${f}/`).sort()];
  const probe = (folder) => `./${folder}_dot-ai-doctor-probe.md`;
  const ask = (some) => {
    const r = git(['check-ignore', '-z', '--stdin'], aiDir, some.map((f) => `${probe(f)}\0`).join(''));
    if (r.status !== 0 && r.status !== 1) return { why: `git check-ignore failed${firstLine(r)}` };
    const ignored = new Set(r.out.split('\0'));
    return { open: some.filter((f) => !ignored.has(probe(f))) };
  };
  const name = (f) => f || '.ai/';
  // One path that git refuses (in a submodule that isn't checked out) fails the whole
  // call, so then ask for each folder alone.
  const together = ask(folders);
  const answers = together.open ? [together] : folders.map((f) => ({ f, ...ask([f]) }));
  const open = answers.flatMap((a) => a.open || []);
  const failed = answers.filter((a) => !a.open);
  if (open.length) {
    problems.push(`the _* rule is NOT in force — git does not ignore _-prefixed paths in ${open.map(name).join(', ')} `
      + '(check for a later negating line in .ai/.gitignore or the folder\'s own, or a missing/unreadable .ai/.gitignore)');
  }
  if (failed.length) unchecked.push(`could not check the _* rule in ${failed.map((a) => name(a.f)).join(', ')} (${failed[0].why})`);
  if (!open.length && !failed.length) notes.push('_* rule verified in force (git ignores _-prefixed paths under .ai/)');

  // A tracked _-prefixed path is ignored by nothing: gitignore does not apply to
  // files already in the index, so the rule silently fails for exactly the files
  // it was added to protect.
  const ls = git(['ls-files', '-z'], aiDir);
  if (ls.status !== 0) unchecked.push(`could not check for tracked _-prefixed files (git ls-files failed${firstLine(ls)})`);
  else if (ls.out) {
    const tracked = ls.out.split('\0').filter(Boolean)
      .filter((f) => f.split('/').some((seg) => seg.startsWith('_')));
    for (const t of tracked.slice(0, 5)) {
      problems.push(`_-prefixed path is tracked by git, so the _* rule does not apply to it: ${t} — if it should be private, 'git rm --cached' it`);
    }
    if (tracked.length > 5) {
      problems.push(`...and ${tracked.length - 5} more tracked _-prefixed path(s)`);
    }
  }

  return { problems, notes, unchecked };
}

module.exports = { run, inspect, globalRules, plansOnly, diagnose, diagnoseIgnore, diagnoseIndexes, incomingWaiting };
