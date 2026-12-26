// src/lib/projects.js
'use strict';
const fs = require('fs');
const path = require('path');
const { homeDir } = require('./cascade');
const { unusable, readProjectFile } = require('./project-file');

// Folders that hold copies, not projects.
const NOT_ENTERED = ['node_modules', '.git', '.ai', 'template', 'templates', 'fixtures', '__fixtures__'];
const NOT_ENTERED_IN_HOME = ['Library', '.Trash'];

// A layer holding nothing but plans/ — typically created by a relative
// plansDirectory in user-level agent settings when a session starts in a
// directory with no scaffold. Returns null, or { files } in plans/.
function plansOnly(aiDir) {
  let entries;
  try { entries = fs.readdirSync(aiDir).filter((e) => e !== '.DS_Store'); } catch { return null; }
  if (entries.length !== 1 || entries[0] !== 'plans') return null;
  const plans = path.join(aiDir, 'plans');
  try {
    if (!fs.statSync(plans).isDirectory()) return null;
    return { files: fs.readdirSync(plans).filter((e) => e !== '.DS_Store').length };
  } catch { return null; }
}

// Is `dir` a linked git worktree: a second checkout of a repo that lives elsewhere?
function isLinkedWorktree(dir) {
  const dotGit = path.join(dir, '.git');
  let target;
  try {
    if (!fs.lstatSync(dotGit).isFile()) return false;
    target = /^gitdir: (.+)/.exec(readProjectFile(dotGit));
  } catch { return false; }
  if (!target || !/[\\/]worktrees[\\/]/.test(target[1])) return false;
  // A submodule's path can contain /worktrees/ too, but only a worktree has `commondir`.
  const gitDir = path.resolve(dir, target[1]);
  return !fs.existsSync(gitDir) || fs.existsSync(path.join(gitDir, 'commondir'));
}

// What the .ai/ directly in `dir` is: null (there is none), 'project', or why it
// is not treated as one.
function layerState(dir) {
  const aiDir = path.join(dir, '.ai');
  try {
    const st = fs.lstatSync(aiDir, { throwIfNoEntry: false });
    if (!st) return null;
    if (st.isSymbolicLink()) return 'symlinked .ai/';
    if (!st.isDirectory()) return null;
    fs.readdirSync(aiDir);
  } catch { return 'unreadable'; }
  return plansOnly(aiDir) ? 'only plans/' : 'project';
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Every project at or below root: { projects: [dir], skipped: [{ dir, reason }] },
// sorted. root itself counts even if it is a linked worktree.
function findProjects(root) {
  const home = real(homeDir());
  const projects = [], skipped = [];
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {
      skipped.push({ dir, reason: 'unreadable' });
      return;
    }
    const state = layerState(dir);
    if (dir !== root && unusable(path.join(dir, '.git')) === 'too large') { // can't tell if it is a worktree
      if (state) skipped.push({ dir, reason: '.git is too large' });
      return;
    }
    if (dir !== root && isLinkedWorktree(dir)) {
      if (state) skipped.push({ dir, reason: 'linked worktree' });
      return;
    }
    if (state === 'project') projects.push(dir);
    else if (state) skipped.push({ dir, reason: state });
    const inHome = real(dir) === home;
    for (const entry of entries) {
      if (!entry.isDirectory() || NOT_ENTERED.includes(entry.name)) continue; // a symlink is no directory here
      if (inHome && NOT_ENTERED_IN_HOME.includes(entry.name)) continue;
      visit(path.join(dir, entry.name));
    }
  };
  visit(root);
  projects.sort();
  skipped.sort((a, b) => (a.dir < b.dir ? -1 : 1));
  return { projects, skipped };
}

module.exports = { plansOnly, layerState, findProjects };
