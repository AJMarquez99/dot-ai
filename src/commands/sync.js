// src/commands/sync.js
'use strict';
const fs = require('fs');
const path = require('path');
const { copyTree, isLink, skipLinked } = require('../lib/scaffold');
const { indexed } = require('../lib/git-ignore');
const { log } = require('../lib/log');
const { isCanonical, INCOMING, INCOMING_MARKER } = require('../lib/structure');
const { BEGIN, END, buildBlock, inject, globalConfigFile, conventionInstalled } = require('../lib/wiring');
const { FOLDER_BEGIN, FOLDER_END, isPristine, refreshReadme } = require('../lib/folder-readme');
const { unusable, skipLine, readProjectFile } = require('../lib/project-file');
const { blockVersion, compareVersions } = require('../lib/version-line');

// The names in a folder that sync may remove: none, or a README.md and .gitignore
// that are just as dot-ai wrote them. Null if there is anything else in it, or if that
// can't be told: then somebody may have written it, and the folder stays.
function pristineFiles(dir, templateAiDir) {
  const read = (shipped) => fs.readFileSync(shipped, 'utf8');
  const readmes = [...folderTemplates(templateAiDir), path.join(templateAiDir, 'templates', 'folder-README.md')];
  const gitignores = ['', ...fs.readdirSync(templateAiDir)].map((name) => path.join(templateAiDir, name, 'gitignore'))
    .filter((shipped) => fs.existsSync(shipped));
  const checks = {
    'README.md': (text) => isPristine(text, readmes.map(read)),
    '.gitignore': (text) => ['', ...gitignores.map(read)].some((known) => known.trimEnd() === text.replace(/\r\n/g, '\n').trimEnd()),
  };
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const ours = entries.every((e) => e.isFile() && Object.hasOwn(checks, e.name)
      && checks[e.name](readProjectFile(path.join(dir, e.name))));
    return ours ? entries.map((e) => e.name) : null;
  } catch { return null; }
}

// Remove a folder that holds only `names`. Never recursive, so whatever was added
// to it in the meantime stays, and so does the folder: then false.
function removeFolder(dir, names) {
  for (const name of names) fs.unlinkSync(path.join(dir, name));
  try { fs.rmdirSync(dir); } catch (e) {
    if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST') return false;
    throw e;
  }
  return true;
}

// The non-manifest, non-_ folders that the template no longer defines and that nobody
// wrote anything in: { stale }. Never a canonical, _-prefixed or linked folder, nor a
// submodule (empty unless it is checked out). If git can't tell in a repo, they are
// `kept`, for `reason`. Git is only asked if there are any.
function staleFolders(aiDir, templateAiDir) {
  let names;
  try { names = fs.readdirSync(aiDir); } catch { return { stale: [], kept: [] }; }
  const found = names.filter((name) => {
    const full = path.join(aiDir, name);
    if (name.startsWith('_')) return false;      // user-owned; before stat (may be a dangling link)
    if (isCanonical(name)) return false;         // template-defined
    try { if (!fs.statSync(full).isDirectory() || isLink(full)) return false; } catch { return false; } // dangling link, unreadable
    return pristineFiles(full, templateAiDir) !== null;
  });
  if (!found.length) return { stale: [], kept: [] };
  const index = indexed(aiDir);
  if (index.state === 'unknown') return { stale: [], kept: found, reason: index.reason };
  // The file system may spell a name another way than git does.
  const plain = (name) => name.normalize('NFC').toLowerCase();
  const links = new Set([...(index.links || [])].map(plain));
  return { stale: found.filter((name) => !links.has(plain(name))), kept: [] };
}

// Remove the stale folders. Returns a 'remove' change per folder removed (dry: that would be).
function pruneStaleFolders(aiDir, templateAiDir, dry) {
  const changes = [];
  if (!fs.existsSync(aiDir)) return changes;
  for (const name of fs.readdirSync(aiDir)) {
    if (name.startsWith('_') || isCanonical(name) || isLink(path.join(aiDir, name))) continue;
    const readme = path.join(aiDir, name, 'README.md');
    const why = unusable(readme);
    if (why) log(`  ${skipLine(why, path.relative(process.cwd(), readme))}`);
  }
  const { stale, kept, reason } = staleFolders(aiDir, templateAiDir);
  if (kept.length) log(`  kept: ${kept.map((name) => `${name}/`).join(', ')} (${reason})`);
  for (const name of stale) {
    const full = path.join(aiDir, name);
    if (dry) log(`  would remove stale folder: ${name}`);
    else {
      const names = pristineFiles(full, templateAiDir); // again, right before the removal
      if (!names || !removeFolder(full, names)) { log(`  kept: ${name}/ (something was added to it)`); continue; }
      log(`  removed stale folder: ${name}`);
    }
    changes.push({ kind: 'remove', path: full });
  }
  return changes;
}

// Rewrite an existing convention block (only if present) to the latest instructions.
// (An unusable file goes to inject too, which only says that it is skipped.)
// The conventionInstalled guard guarantees the file exists AND has the block, so
// inject() takes its in-place replace branch — it never newly-wires a block-less file.
function resyncBlock(file, block, dry) {
  if (!unusable(file) && !conventionInstalled(file)) return undefined; // never newly-wires
  return inject(file, block, dry);                  // delegates the BEGIN..END replace to wiring.inject
}

// A user's own _incoming/README.md is left alone; only one carrying our marker is managed.
function isManagedIncoming(readme) {
  let text;
  try { text = readProjectFile(readme); } catch { return false; } // missing, unreadable
  return text.split('\n').some((l) => l.trim() === INCOMING_MARKER);
}

// The README.md templates of the shipped folders.
function folderTemplates(templateAiDir) {
  return fs.readdirSync(templateAiDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(templateAiDir, e.name, 'README.md'))
    .filter((tpl) => fs.existsSync(tpl));
}

// A linked folder, or a linked README in it, is the user's: see isLink.
const isLinked = (readme) => isLink(path.dirname(readme)) || isLink(readme);

// The shipped folder READMEs that sync manages, each with the project file it applies to.
function folderReadmes(templateAiDir, aiDir) {
  const out = [];
  for (const tpl of folderTemplates(templateAiDir)) {
    const folder = path.basename(path.dirname(tpl));
    const readme = path.join(aiDir, folder, 'README.md');
    if (isLinked(readme)) continue;
    if (folder === INCOMING && !unusable(readme) && !isManagedIncoming(readme)) continue;
    out.push({ folder, tpl, readme });
  }
  return out;
}

// Refresh the .ai-folder block in each existing folder README from the template
// (migrating unmodified v1.0.0 READMEs; customized ones are reported and skipped).
function refreshFolderReadmes(templateAiDir, aiDir, dry) {
  const changes = [];
  for (const { folder, tpl, readme } of folderReadmes(templateAiDir, aiDir)) {
    const action = refreshReadme(readme, tpl, folder, dry);
    if (action === 'updated' || action === 'migrated') changes.push({ kind: 'update', path: readme });
  }
  return changes;
}

// READMEs of the project's folders that this version doesn't ship: a newer dot-ai
// may have added them, and pruning would remove a README-only one.
function unshippedReadmes(templateAiDir, aiDir) {
  let names;
  try { names = fs.readdirSync(aiDir); } catch { return []; } // missing, unreadable
  return names
    .filter((name) => !name.startsWith('_') && !fs.existsSync(path.join(templateAiDir, name)))
    .map((name) => path.join(aiDir, name, 'README.md'))
    .filter((readme) => !isLinked(readme) && fs.existsSync(readme));
}

const localConfigFiles = (root) => ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md'].map((f) => path.join(root, f));
const globalConfigFiles = () => ['claude', 'gemini', 'codex'].map(globalConfigFile);

// The existing files of the project in `root` that may hold a managed block:
// { file, begin, end, shipped, folder, refreshed }. `shipped` is the version to
// compare with, `folder` is null for a config file, and `refreshed` is false
// for a README that sync never updates. A shipped file is compared with its own version.
// An unshipped folder is compared with the highest version in any shipped text,
// since users make their own from templates/folder-README.md.
function managedFiles(root, block, templateAiDir) {
  const aiDir = path.join(root, '.ai');
  const config = { begin: BEGIN, end: END, folder: null, refreshed: true };
  const readme = { begin: FOLDER_BEGIN, end: FOLDER_END };
  const shippedIn = (shipped) => blockVersion(fs.readFileSync(shipped, 'utf8'), FOLDER_BEGIN, FOLDER_END);
  const conventionVersion = blockVersion(block, BEGIN, END);
  const highest = [...folderTemplates(templateAiDir), path.join(templateAiDir, 'templates', 'folder-README.md')]
    .map(shippedIn)
    .reduce((a, b) => (compareVersions(b, a) > 0 ? b : a), conventionVersion);
  const configs = localConfigFiles(root).map((file) => ({ ...config, file, shipped: conventionVersion }));
  const readmes = isLink(aiDir) ? [] : [ // see skipLinked
    ...folderReadmes(templateAiDir, aiDir)
      .map((r) => ({ ...readme, file: r.readme, shipped: shippedIn(r.tpl), folder: r.folder, refreshed: true })),
    ...unshippedReadmes(templateAiDir, aiDir)
      .map((file) => ({ ...readme, file, shipped: highest, folder: path.basename(path.dirname(file)), refreshed: false })),
  ];
  return [...configs, ...readmes].filter((m) => fs.existsSync(m.file));
}

// The highest rules version among the project's managed blocks that is newer
// than what is shipped, or null.
function newerProjectRules(root, block, templateAiDir) {
  let found = null;
  for (const m of managedFiles(root, block, templateAiDir)) {
    if (unusable(m.file)) continue; // skipped, with a line, when its turn comes
    let text;
    try { text = readProjectFile(m.file); } catch (e) {
      if (m.refreshed) throw e; // sync would have to update it: stop before any write
      continue;                 // no version known (and its folder isn't pruned)
    }
    const version = blockVersion(text, m.begin, m.end);
    if (compareVersions(version, m.shipped) > 0 && compareVersions(version, found) > 0) found = version;
  }
  return found;
}

// Resync the blocks in the config files that have one: { changes, newer }, where
// newer is the highest version that was left alone for being newer, or null.
// updated holds the real paths already counted: a dry run must not count a
// symlinked file twice.
function resyncConfigs(files, block, dry, updated) {
  const changes = [];
  let newer = null;
  for (const f of files) {
    const result = resyncBlock(f, block, dry);
    if (result === 'newer') {
      const version = blockVersion(readProjectFile(f), BEGIN, END);
      if (compareVersions(version, newer) > 0) newer = version;
    }
    if (result !== 'updated') continue;
    const real = fs.realpathSync(f);
    if (!updated.has(real)) changes.push({ kind: 'update', path: f });
    updated.add(real);
  }
  return { changes, newer };
}

// run's result; `newer` is there only with status 'newer'.
const outcome = (changes, newer) => (newer ? { status: 'newer', changes, newer } : { status: 'ok', changes });

// The user-level config files only. opts: { instructionsPath, dry }; returns what run does.
function syncGlobal({ instructionsPath, dry }, updated = new Set()) {
  const block = buildBlock(fs.readFileSync(instructionsPath, 'utf8'));
  const { changes, newer } = resyncConfigs(globalConfigFiles(), block, dry, updated);
  return outcome(changes, newer);
}

// opts: { cwd, templateAiDir, instructionsPath, dry, global }
// Returns { status: 'ok' | 'newer', changes: [{ kind: 'add' | 'update' | 'remove', path }] },
// with the version in `newer` if some rules are newer (if the project's are, changes
// holds user-level files only); in a dry run, changes is what would happen.
function run(opts) {
  const { cwd, templateAiDir, instructionsPath, dry, global: isGlobal } = opts;
  const aiDir = path.join(cwd, '.ai');
  const block = buildBlock(fs.readFileSync(instructionsPath, 'utf8'));

  log('Syncing .ai/ scaffold…');
  // Checked before any write: a project with newer rules is left entirely alone.
  const newer = newerProjectRules(cwd, block, templateAiDir);
  if (newer) {
    log(`  newer rules (${newer}) — upgrade dot-ai; nothing changed in this project`);
    return outcome(isGlobal ? syncGlobal(opts).changes : [], newer);
  }
  const changes = skipLinked(aiDir) ? [] : [
    ...copyTree(templateAiDir, aiDir, dry, [INCOMING]), // additive
    ...refreshFolderReadmes(templateAiDir, aiDir, dry), // managed README blocks
    ...pruneStaleFolders(aiDir, templateAiDir, dry),    // reconcile (safe removals)
  ];

  // Resync existing convention blocks to the latest agent-instructions.md.
  const updated = new Set();
  const local = resyncConfigs(localConfigFiles(cwd), block, dry, updated);
  const user = isGlobal ? syncGlobal(opts, updated) : { changes: [] };
  // The project is done; the skipped user-level file was named above.
  if (user.newer) log('Done, except files with newer rules.');
  return outcome([...changes, ...local.changes, ...user.changes], local.newer || user.newer);
}

module.exports = {
  run, syncGlobal, staleFolders, managedFiles, localConfigFiles, globalConfigFiles,
};
