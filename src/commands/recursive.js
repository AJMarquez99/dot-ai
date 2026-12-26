// src/commands/recursive.js
'use strict';
// sync and doctor for every project at or below the current folder.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const syncCmd = require('./sync');
const doctorCmd = require('./doctor');
const { log, quietly } = require('../lib/log');
const { findProjects, layerState } = require('../lib/projects');

// Names and messages can hold anything a folder name can, so no control characters.
const say = (line) => log(line.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?'));

const nameOf = (cwd, dir) => path.relative(cwd, dir) || '.';
// Text with the paths below cwd made relative, and dot-ai's own template named as such.
function shorten({ cwd, templateAiDir }, text) {
  const out = text.split(templateAiDir).join(path.join('template', '.ai'));
  return cwd === path.parse(cwd).root ? out : out.split(cwd + path.sep).join('');
}

function saySkipped(cwd, skipped) {
  if (!skipped.length) return;
  say('Skipped:');
  for (const { dir, reason } of skipped) say(`  ${nameOf(cwd, dir)} (${reason})`);
}

// findProjects, or null after saying that there are none.
function findOrSay(command, cwd) {
  const found = findProjects(cwd);
  if (found.projects.length) return found;
  say(`${command}: no .ai/ to work on in or below the current folder.`);
  saySkipped(cwd, found.skipped);
  return null;
}

// The answer to a question on the terminal; '' if the input ends (Ctrl-D, Ctrl-C).
function ask(question, input = process.stdin, output = process.stderr) {
  const rl = readline.createInterface({ input, output });
  return new Promise((resolve) => {
    let answered = false;
    rl.on('close', () => { if (!answered) output.write('\n'); resolve(''); });
    rl.question(question, (answer) => { answered = true; resolve(answer); rl.close(); });
  });
}

// A config file's name, with its real path if it is a link to outside the project.
function configName(file, dir) {
  const name = path.basename(file);
  let target, root;
  try { target = fs.realpathSync(file); root = fs.realpathSync(dir); } catch { return name; }
  return target.startsWith(root + path.sep) ? name : `${name} -> ${target}`;
}

// "add 2, update CLAUDE.md, 13 folder READMEs, remove oldfolder/". dir is the
// project's folder; the global config has none.
function describe({ changes, dir }) {
  const names = (kind) => changes.filter((c) => c.kind === kind).map((c) => path.basename(c.path));
  const added = names('add').length;
  const updates = changes.filter((c) => c.kind === 'update').map((c) => c.path);
  const configs = updates.filter((f) => path.basename(f) !== 'README.md');
  const readmes = updates.length - configs.length;
  const updated = configs.map((f) => (dir ? configName(f, dir) : path.basename(f)));
  if (readmes) updated.push(`${readmes} folder README${readmes === 1 ? '' : 's'}`);
  const removed = names('remove').map((n) => `${n}/`);
  return [
    added && `add ${added}`,
    updated.length && `update ${updated.join(', ')}`,
    removed.length && `remove ${removed.join(', ')}`,
  ].filter(Boolean).join(', ');
}

// The state of everything sync can write in a project (or of `files`), to tell
// whether a run that failed had written something. Two levels of .ai/ are enough.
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

// Sync one target ({ name, run, state }), never throwing: the target with
// { changes, lines, newer, error, partial } added.
function attempt(target, dry) {
  const before = dry ? null : target.state();
  try {
    const { result, lines } = quietly(() => target.run(dry));
    return { ...target, changes: result.changes, lines, newer: result.newer, error: null, partial: false };
  } catch (e) {
    const partial = !dry && target.state() !== before;
    return { ...target, changes: [], lines: [], newer: null, error: e.message, partial };
  }
}

// The lines of a run that --dry-run shows: changes, and what was left alone for a reason.
const DRY_LINES = /^  (would |warning: |skip \(link\): |skip: .* has newer rules |newer rules )/;

const failed = (o) => Boolean(o.error || o.newer);

// What to say about an outcome; `changed` describes its changes.
function outcomeText(o, changed) {
  if (o.error) return `failed${o.partial ? ' part-way' : ''} — ${o.error}`;
  const newer = o.newer && `skipped — newer rules (${o.newer}), upgrade dot-ai`;
  return [o.changes.length && changed, newer].filter(Boolean).join('; ') || 'unchanged';
}

// A file reached from two projects (through a symlink) is only changed once, so
// a preview counts it once.
function dropRepeats(outcomes) {
  const seen = new Set();
  const isNew = ({ path: file }) => {
    let key = file;
    try { key = fs.realpathSync(file); } catch { /* still to be added */ }
    return !seen.has(key) && Boolean(seen.add(key));
  };
  return outcomes.map((o) => ({ ...o, changes: o.changes.filter(isNew) }));
}

// opts: { cwd, templateAiDir, instructionsPath, dry, yes, global, isTTY, ask }
// Returns the exit code. Writes only after `yes` or an explicit yes to the question.
async function sync(opts) {
  const { cwd, templateAiDir, instructionsPath, dry, yes, global: isGlobal, isTTY } = opts;
  const found = findOrSay('sync', cwd);
  if (!found) return 2;
  const sayOutcome = (o, changed) => say(`  ${o.name}: ${shorten(opts, outcomeText(o, changed))}`);

  const targets = found.projects.map((dir) => ({
    name: nameOf(cwd, dir),
    dir,
    state: () => stateOf(syncCmd.localConfigFiles(dir), path.join(dir, '.ai')),
    run: (dryRun) => {
      // It may have gone since it was found, and sync would scaffold it again.
      if (layerState(dir) !== 'project') throw new Error('its .ai/ is gone or was replaced');
      return syncCmd.run({ cwd: dir, templateAiDir, instructionsPath, dry: dryRun });
    },
  }));
  // Last, so that it runs once, after the projects.
  if (isGlobal) {
    targets.push({
      name: 'global config', isGlobal, state: () => stateOf(syncCmd.globalConfigFiles()),
      run: (dryRun) => syncCmd.syncGlobal({ instructionsPath, dry: dryRun }),
    });
  }

  say(`${found.projects.length} project(s) found, ${found.skipped.length} skipped`);
  const preview = dropRepeats(targets.map((t) => attempt(t, true)));
  for (const o of preview) {
    sayOutcome(o, describe(o));
    const shown = o.lines.filter((l) => (dry ? DRY_LINES : /^  warning: /).test(l));
    for (const l of shown) say(`  ${shorten(opts, l)}`);
  }
  saySkipped(cwd, found.skipped);

  const previewCode = preview.some(failed) ? 1 : 0;
  const pending = preview.filter((o) => o.changes.length);
  if (!pending.length) { say(previewCode ? 'Nothing else to update.' : 'Everything is up to date.'); return previewCode; }
  if (dry) { say('Dry run: nothing was changed.'); return previewCode; }
  if (!yes) {
    if (!isTTY) { say('Preview only — re-run with --yes to update.'); return previewCode; }
    const count = pending.filter((o) => !o.isGlobal).length;
    const andGlobal = pending.some((o) => o.isGlobal) ? ' and global config' : '';
    const answer = await (opts.ask || ask)(`Update ${count} project(s)${andGlobal}? [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) { say('Nothing was changed.'); return previewCode; }
  }

  // Only what was shown as changing is updated, and each is checked again.
  const results = preview.map((o) => (pending.includes(o) ? attempt(o, false) : o));
  results.forEach((o, i) => { if (pending.includes(preview[i]) || failed(o)) sayOutcome(o, 'updated'); });

  const projects = results.filter((o) => !o.isGlobal);
  const updated = projects.filter((o) => o.changes.length && !failed(o)).length;
  const unchanged = projects.filter((o) => !o.changes.length && !failed(o)).length;
  const failures = results.filter(failed).length;
  const andGlobal = results.some((o) => o.isGlobal && o.changes.length) ? ' and global config' : '';
  say(`Updated ${updated}${andGlobal}, unchanged ${unchanged}, failed ${failures}. Nothing was committed.`);
  return failures ? 1 : 0;
}

const RULES = { old: () => 'rules out of date', newer: (version) => `newer rules (${version})` };

// opts: { cwd, templateAiDir, instructionsPath }. Returns the exit code.
async function doctor(opts) {
  const { cwd } = opts;
  const found = findOrSay('doctor', cwd);
  if (!found) return 2;
  let withProblems = 0, withTodo = 0, anyOld = false;
  for (const dir of found.projects) {
    const name = nameOf(cwd, dir);
    let r;
    try {
      r = doctorCmd.inspect({ ...opts, cwd: dir });
      if (!r) throw new Error('its .ai/ is gone');
    } catch (e) {
      withProblems++;
      say(`  ${name}: failed — ${shorten(opts, e.message)}`);
      continue;
    }
    if (r.problems.length) withProblems++;
    if (r.todo.length) withTodo++;
    if (r.rules === 'old') anyOld = true;
    const parts = [
      r.problems.length && `${r.problems.length} problem(s)`,
      r.todo.length && `${r.todo.length} to tidy`,
      RULES[r.rules] && RULES[r.rules](r.newer),
    ].filter(Boolean);
    say(`  ${name}: ${parts.join(', ') || 'ok'}`);
  }

  // The suggested sync --global also syncs the current folder: see globalRules.
  const place = layerState(cwd) ? 'here' : 'subfolder';
  const rules = doctorCmd.globalRules({ ...opts, place });
  if (rules.length) say('  global config:');
  for (const line of rules) say(`    · ${line}`);
  saySkipped(cwd, found.skipped);
  say(`${withProblems} of ${found.projects.length} project(s) with problems, ${withTodo} with things to tidy. `
    + `Run 'dot-ai doctor' in a project for details.${anyOld ? " Run 'dot-ai sync --recursive' to update old rules." : ''}`);

  // Last, and after the local checks: see doctor's run.
  const notice = await require('../lib/update-check').releaseNotice();
  if (notice) say(notice);
  return withProblems ? 1 : 0;
}

module.exports = { sync, doctor, ask };
