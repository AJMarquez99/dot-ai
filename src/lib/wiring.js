'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const markers = require('./markers');
const { log } = require('./log');
const { unusable, skipLine, readProjectFile } = require('./project-file');
const { newerThan } = require('./version-line');

const BEGIN = '<!-- BEGIN .ai-convention -->';
const END = '<!-- END .ai-convention -->';
const PLANS_DIR = '.ai/plans';
const CLAUDE_SETTINGS = path.join('.claude', 'settings.local.json');
const GEMINI_SETTINGS = path.join('.gemini', 'settings.json');

// Prefer $HOME so tests can redirect it; fall back to os.homedir() (Windows).
function homeDir() { return process.env.HOME || os.homedir(); }

// The managed block as written to disk; install.sh's printf in inject() must match it byte for byte.
function buildBlock(instructionsText) {
  return `${BEGIN}\n${instructionsText.trimEnd()}\n\n${END}`;
}

// Replace every BEGIN/END pair via the shared line-based state machine (markers.js), which install.sh mirrors in awk — never a regex against raw text, so the two runners can't diverge on where a line boundary falls.
// Returns 'updated' | 'unchanged' | 'appended' | 'malformed' | 'newer' | 'skipped'; a dry run returns what would happen.
function inject(target, block, dry) {
  const why = unusable(target);
  if (why) { log(`  ${skipLine(why, target)}`); return 'skipped'; }
  const cur = fs.existsSync(target) ? readProjectFile(target) : null;
  if (cur !== null && cur.includes(BEGIN)) {
    const r = markers.replaceBlocks(cur, BEGIN, END, block);
    if (r.status !== 'ok') {
      log(`  warning: ${target} has an incomplete or malformed convention block — not modified`);
      return 'malformed';
    }
    if (r.blocks > 1) log(`  warning: ${r.blocks} convention blocks in ${target} — remove the extras by hand`);
    const newer = newerThan(cur, block, BEGIN, END);
    if (newer) { log(`  skip: ${target} has newer rules (${newer}) — upgrade dot-ai`); return 'newer'; }
    if (r.text === cur) { log(`  unchanged: ${target}`); return 'unchanged'; }
    if (dry) { log(`  would inject convention block -> ${target}`); return 'updated'; }
    fs.writeFileSync(target, r.text);
    log(`  updated block in: ${target}`);
    return 'updated';
  }
  if (dry) { log(`  would inject convention block -> ${target}`); return 'appended'; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (cur !== null) fs.writeFileSync(target, cur.replace(/\n?$/, '\n') + '\n' + block + '\n');
  else fs.writeFileSync(target, block + '\n');
  log(`  appended block to: ${target}`);
  return 'appended';
}

function globalConfigFile(tool) {
  if (tool === 'claude') return path.join(homeDir(), '.claude', 'CLAUDE.md');
  if (tool === 'gemini') return path.join(homeDir(), '.gemini', 'GEMINI.md');
  if (tool === 'codex') return path.join(process.env.CODEX_HOME || path.join(homeDir(), '.codex'), 'AGENTS.md');
  return null;
}

// True if a config file already carries the installer-written block (BEGIN marker).
function conventionInstalled(file) {
  if (!file || !fs.existsSync(file) || unusable(file)) return false;
  return readProjectFile(file).includes(BEGIN);
}

function setDeep(obj, keyPath, value) {
  const keys = keyPath.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (typeof o[keys[i]] !== 'object' || o[keys[i]] === null) o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

function mergeJsonSetting(file, keyPath, value, dry) {
  const why = unusable(file);
  if (why) { log(`  ${skipLine(why, file)}`); return; }
  if (dry) { log(`  would set ${keyPath}=${value} in: ${file}`); return; }
  let data = {};
  if (fs.existsSync(file)) {
    const raw = readProjectFile(file).trim();
    if (raw) {
      try { data = JSON.parse(raw); }
      catch { log(`  skip (invalid JSON): ${file}`); return; }
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    log(`  skip (not a JSON object): ${file}`);
    return;
  }
  setDeep(data, keyPath, value);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  log(`  set ${keyPath}=${value} in: ${file}`);
}

// Point each selected tool's plan-mode output at .ai/plans (local-scoped).
function writePlansSetting(want, dry) {
  if (want.claude) {
    mergeJsonSetting(CLAUDE_SETTINGS, 'plansDirectory', PLANS_DIR, dry);
  }
  if (want.gemini) {
    mergeJsonSetting(GEMINI_SETTINGS, 'general.plan.directory', PLANS_DIR, dry);
    if (!dry) {
      log(`  note: Gemini also needs a policy allowing writes to ${PLANS_DIR} —`);
      log('        add a rule under ~/.gemini/policies (not done automatically).');
    }
  }
  if (want.codex) {
    log('  note: Codex has no plans-directory setting; skipping.');
  }
}

module.exports = {
  BEGIN, END, PLANS_DIR, CLAUDE_SETTINGS, GEMINI_SETTINGS, homeDir, buildBlock, inject,
  globalConfigFile, conventionInstalled, setDeep, mergeJsonSetting, writePlansSetting,
};
