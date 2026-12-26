#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const TEMPLATE_AI = path.join(ROOT, 'template', '.ai');
const INSTRUCTIONS = path.join(ROOT, 'agent-instructions.md');

const wiring = require('../src/lib/wiring');
const initCmd = require('../src/commands/init');
const wireCmd = require('../src/commands/wire');
const syncCmd = require('../src/commands/sync');
const archiveCmd = require('../src/commands/archive');
const pruneCmd = require('../src/commands/prune');
const doctorCmd = require('../src/commands/doctor');
const contextCmd = require('../src/commands/context');
const promoteCmd = require('../src/commands/promote');
const indexCmd = require('../src/commands/index');
const recursiveCmd = require('../src/commands/recursive');
const { printable } = require('../src/lib/log');
const { watchWrites, failureText, isFileError } = require('../src/lib/failure');

const SUBCOMMANDS = new Set(['init', 'wire', 'sync', 'archive', 'prune', 'doctor', 'context', 'resolve', 'promote', 'index']);

function usage() {
  console.log(`Usage: dot-ai [command] [options]

Commands:
  init           Scaffold .ai/ and optionally wire agent config (default)
  wire           Inject/update the convention block into agent config only
  sync           Re-apply the latest .ai/ scaffold, refresh folder README blocks, prune stale folders, and resync convention blocks
  doctor         Diagnose the .ai/ structure (read-only)
  context        Print the effective .ai/ cascade (alias: resolve)
  archive        Move a file into archive/ with a YYYY-MM-DD_ prefix
  prune          Delete archive/ entries past the retention window (dry-run by default)
  promote        Copy/move a file to another cascade layer (up|down|global|path)
  index          Add missing rows to folders' ## Index tables (never edits existing rows)

Tool targets (init/wire):
  --claude       Wire CLAUDE.md
  --gemini       Wire GEMINI.md
  --codex        Wire AGENTS.md
  --all          All of the above

Options:
  --global       Write the convention block to user-level config (~/.claude, ~/.gemini, ~/.codex);
                 with sync, update the rules there where they are already present
  --no-md        (init) Scaffold only: create .ai/ + READMEs, no MD or settings
  --no-plans     Don't set plansDirectory to .ai/plans
  --dry-run      Preview all changes without writing anything
  --recursive    (sync, doctor) Cover every project in or below the current folder
  --yes          (sync --recursive) Update without asking
  --retain       (archive) Mark the archived file _retain (exempt from prune)
  --force        (prune) Actually delete (prune previews by default)
  --days N       (prune) Retention window in days (default 90)
  --move, -m     (promote) Move instead of copy
  --overwrite, -o  (promote) Replace an existing destination
  --private      (index) Also index _ files into the folder's gitignored _README.md
  -h, --help     Show this help and exit
  -V, --version  Show version and exit

doctor checks npm for a newer release; DOT_AI_NO_UPDATE_CHECK=1 turns that off.
With no command and a TTY, runs 'init' interactively.`);
}

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((res) => rl.question(q, (a) => { rl.close(); res(a); }));
}

// Parse the shared flag set used by init/wire (and ignored extras for sync).
function parseFlags(args) {
  const want = { claude: false, gemini: false, codex: false, global: false };
  let anyFlag = false, noPlans = false, noMd = false, dryRun = false;
  for (const a of args) {
    if (a === '--all') { want.claude = want.gemini = want.codex = true; anyFlag = true; }
    else if (a === '--claude') { want.claude = true; anyFlag = true; }
    else if (a === '--gemini') { want.gemini = true; anyFlag = true; }
    else if (a === '--codex') { want.codex = true; anyFlag = true; }
    else if (a === '--global') { want.global = true; anyFlag = true; } // --global counts as a flag: suppresses the interactive prompt, matching legacy behavior
    else if (a === '--no-md') { noMd = true; anyFlag = true; }
    else if (a === '--no-plans') { noPlans = true; }
    else if (a === '--dry-run') { dryRun = true; }
    else { console.error(`Unknown option: ${a}`); process.exit(2); }
  }
  return { want, anyFlag, noPlans, noMd, dryRun };
}

// Interactive tool/scope selection (only when no tool flags were given on a TTY).
async function promptForWiring(want) {
  const global = {
    claude: wiring.conventionInstalled(wiring.globalConfigFile('claude')),
    gemini: wiring.conventionInstalled(wiring.globalConfigFile('gemini')),
    codex: wiring.conventionInstalled(wiring.globalConfigFile('codex')),
  };
  const tag = (t) => (global[t] ? ' (already global)' : '');
  if (global.claude || global.gemini || global.codex) {
    console.error('\nTools marked "(already global)" already load the convention from your user config —');
    console.error('local wiring is only needed to commit it into a shared/public repo.');
  }
  const ans = await ask(
    '\nWire the convention into which agent config files?\n' +
    `  [1] CLAUDE.md${tag('claude')}  [2] GEMINI.md${tag('gemini')}  [3] AGENTS.md${tag('codex')}  [a] all  [n] none\n` +
    'Select (e.g. "1 3" or "a"): '
  );
  if (/a/i.test(ans)) { want.claude = want.gemini = want.codex = true; }
  if (/1/.test(ans)) want.claude = true;
  if (/2/.test(ans)) want.gemini = true;
  if (/3/.test(ans)) want.codex = true;
  if (want.claude || want.gemini || want.codex) {
    const g = await ask('\nWrite to local or global config? [l] local  [g] global: ');
    if (/^\s*g/i.test(g)) want.global = true;
  }
}

// Running init/sync from inside a .ai/ layer (e.g. ~/.ai) would scaffold a nested
// .ai/.ai/. Refuse; the parent directory is where the layer's scaffold belongs.
// Checks both the physical cwd (process.cwd(), symlinks resolved) and the logical
// cwd ($PWD, as the shell sees it) so a symlink in either direction can't sneak
// past the guard. $PWD is only trusted when it actually names the current
// directory (realpath(PWD) === realpath(cwd())) — a process spawned with a `cwd`
// option inherits its parent's stale $PWD, which must not cause a false refusal.
function refuseInsideAiLayer() {
  const candidates = [process.cwd()];
  if (process.env.PWD) {
    try {
      if (fs.realpathSync(process.env.PWD) === fs.realpathSync(process.cwd())) {
        candidates.push(process.env.PWD);
      }
    } catch (e) { /* ignore an unresolvable $PWD */ }
  }
  if (!candidates.some((c) => path.basename(c) === '.ai')) return;
  console.error("Error: you're inside a .ai/ layer — run from its parent directory (for ~/.ai: cd ~).");
  process.exit(2);
}

async function runInit(args) {
  const { want, anyFlag, noPlans, noMd, dryRun } = parseFlags(args);

  if (noMd && (want.claude || want.gemini || want.codex || want.global)) {
    console.error('Error: --no-md cannot be combined with --claude/--gemini/--codex/--all/--global.');
    process.exit(2);
  }

  // install.sh refuses only after option parsing and the --no-md contradiction
  // check, so an unknown option or a contradictory flag combo inside .ai/ must
  // report that error — not the inside-.ai/ message — in both runners.
  refuseInsideAiLayer();

  // Interactive wiring selection when no tool flags and a TTY.
  if (!anyFlag && !noMd && process.stdin.isTTY) {
    await promptForWiring(want);
  } else if (!anyFlag && !noMd) {
    console.error('No tty and no flags — scaffolding only; re-run with --claude/--gemini/--codex/--all to wire config.');
  }

  if (want.global && !want.claude && !want.gemini && !want.codex) {
    console.error('Note: --global has no effect without a tool flag (--claude/--gemini/--codex/--all).');
    console.error('Re-run with a tool flag to write to the global config.');
  }

  // Plans setting: default-yes for flagged/non-interactive; prompt on interactive.
  let wantPlans;
  if (noPlans) wantPlans = false;
  else if (!anyFlag && process.stdin.isTTY && (want.claude || want.gemini || want.codex)) {
    const a = await ask('\nAlso set plansDirectory to .ai/plans in local settings? [Y/n]: ');
    wantPlans = !/^\s*n/i.test(a);
  } else wantPlans = true;

  initCmd.run({
    cwd: process.cwd(), templateAiDir: TEMPLATE_AI, instructionsPath: INSTRUCTIONS,
    dry: dryRun, noMd, want, wantPlans,
  });
}

async function runWire(args) {
  const { want, noPlans, dryRun } = parseFlags(args);
  if (!want.claude && !want.gemini && !want.codex) {
    if (process.stdin.isTTY) await promptForWiring(want);
    if (!want.claude && !want.gemini && !want.codex) {
      console.error('wire: nothing to do — pass --claude/--gemini/--codex/--all.');
      process.exit(2);
    }
  }
  const wantPlans = !noPlans;
  wireCmd.run({
    want, instructionsPath: INSTRUCTIONS, dry: dryRun, wantPlans,
  });
  console.error('Done.');
}

async function runSync(args) {
  let dryRun = false, isGlobal = false, recursive = false, yes = false;
  for (const a of args) {
    if (a === '--dry-run') dryRun = true;
    else if (a === '--global') isGlobal = true;
    else if (a === '--recursive') recursive = true;
    else if (a === '--yes') yes = true;
    else { console.error(`Unknown option: ${a}`); process.exit(2); }
  }
  if (yes && !recursive) { console.error('--yes only applies to sync --recursive'); process.exit(2); }
  refuseInsideAiLayer();
  if (recursive) {
    process.exitCode = await recursiveCmd.sync({
      cwd: process.cwd(), templateAiDir: TEMPLATE_AI, instructionsPath: INSTRUCTIONS,
      dry: dryRun, yes, global: isGlobal, isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    });
    return;
  }
  const { status } = syncCmd.run({
    cwd: process.cwd(), templateAiDir: TEMPLATE_AI, instructionsPath: INSTRUCTIONS,
    dry: dryRun, global: isGlobal,
  });
  if (status === 'newer') { process.exitCode = 1; return; }
  console.error('Done.');
}

async function runArchive(args) {
  let retain = false, dryRun = false, target = null;
  for (const a of args) {
    if (a === '--retain') retain = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a.startsWith('-')) { console.error(`Unknown option: ${a}`); process.exit(2); }
    else if (target === null) target = a;
    else { console.error(`archive: unexpected extra argument: ${a}`); process.exit(2); }
  }
  archiveCmd.run({ cwd: process.cwd(), target, retain, dry: dryRun });
}

async function runPrune(args) {
  let force = false, dryRun = false, days = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--force' || a === '--yes') force = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--days') {
      const v = args[++i];
      if (v === undefined || !/^\d+$/.test(v)) { console.error('prune: --days needs a non-negative integer.'); process.exit(2); }
      days = parseInt(v, 10);
    } else { console.error(`Unknown option: ${a}`); process.exit(2); }
  }
  // --dry-run is the default; passing it explicitly just reaffirms non-destructive mode.
  pruneCmd.run({ cwd: process.cwd(), force: force && !dryRun, days, dry: !force || dryRun });
}

async function runDoctor(args) {
  let recursive = false;
  for (const a of args) {
    if (a === '--recursive') recursive = true;
    else { console.error(`Unknown option: ${a}`); process.exit(2); }
  }
  const opts = { cwd: process.cwd(), templateAiDir: TEMPLATE_AI, instructionsPath: INSTRUCTIONS };
  if (recursive) process.exit(await recursiveCmd.doctor(opts));
  await doctorCmd.run(opts);
}

async function runContext(args) {
  for (const a of args) { console.error(`Unknown option: ${a}`); process.exit(2); }
  contextCmd.run({ cwd: process.cwd() });
}

async function runPromote(args) {
  let move = false, overwrite = false;
  const positional = [];
  for (const a of args) {
    if (a === '--move' || a === '-m') move = true;
    else if (a === '--overwrite' || a === '-o') overwrite = true;
    else if (a.startsWith('--') || (a.startsWith('-') && a.length === 2 && !['-u', '-d', '-g'].includes(a))) {
      console.error(`Unknown option: ${a}`); process.exit(2);
    } else positional.push(a);
  }
  const [file, target] = positional;
  promoteCmd.run({ cwd: process.cwd(), file, target, move, overwrite });
}

async function runIndex(args) {
  let dryRun = false, priv = false, folder = null;
  for (const a of args) {
    if (a === '--dry-run') dryRun = true;
    else if (a === '--private') priv = true;
    else if (a.startsWith('-')) { console.error(`Unknown option: ${a}`); process.exit(2); }
    else if (folder === null) folder = a;
    else { console.error(`index: unexpected extra argument: ${a}`); process.exit(2); }
  }
  indexCmd.run({ cwd: process.cwd(), templateAiDir: TEMPLATE_AI, folder, private: priv, dry: dryRun });
}

// Run init, wire or sync; a file-system error is one line and exit 1, not a stack trace.
async function orFail(command, run, args) {
  let wrote = () => false;
  try {
    const cwd = process.cwd();
    const settings = [wiring.CLAUDE_SETTINGS, wiring.GEMINI_SETTINGS].map((f) => path.join(cwd, f));
    wrote = watchWrites([...syncCmd.localConfigFiles(cwd), ...syncCmd.globalConfigFiles(), ...settings], path.join(cwd, '.ai'));
    await run(args);
  } catch (e) {
    if (!isFileError(e)) throw e;
    console.error(printable(`${command}: ${failureText(e.message, wrote())}`));
    process.exitCode = 1;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) { usage(); return; }
  if (argv.includes('-V') || argv.includes('--version')) { console.log(pkg.version); return; }

  // First non-flag token is the subcommand, if present.
  const first = argv[0];
  if (first && SUBCOMMANDS.has(first)) {
    const rest = argv.slice(1);
    if (first === 'init') return orFail('init', runInit, rest);
    else if (first === 'wire') return orFail('wire', runWire, rest);
    else if (first === 'sync') return orFail('sync', runSync, rest);
    else if (first === 'archive') return runArchive(rest);
    else if (first === 'prune') return runPrune(rest);
    else if (first === 'doctor') return runDoctor(rest);
    else if (first === 'context' || first === 'resolve') return runContext(rest);
    else if (first === 'promote') return runPromote(rest);
    else if (first === 'index') return runIndex(rest);
  }
  if (first && !first.startsWith('-')) {
    console.error(`Unknown command: ${first}`);
    process.exit(2);
  }
  // No subcommand: legacy/bare behavior → init.
  return orFail('init', runInit, argv);
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  // Preserve the module API the tests depend on.
  module.exports = {
    conventionInstalled: wiring.conventionInstalled,
    globalConfigFile: wiring.globalConfigFile,
  };
}
