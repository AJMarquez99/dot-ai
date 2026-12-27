// test/planted-repo.test.js
'use strict';
// doctor and index must never run a program named by a git repo inside .ai/.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

// The machine's own config must never matter, and no test may use the network.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-plant-home-')));
process.env.DOT_AI_NO_UPDATE_CHECK = '1';
delete process.env.CODEX_HOME;

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const POSIX = process.platform !== 'win32';
let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotai-plant-'))); }

// Run a program without blocking, at most 4 at a time.
let free = 4;
const queue = [];
async function run(cmd, args, cwd, env = process.env) {
  if (free > 0) free--; else await new Promise((go) => queue.push(go));
  try {
    return await new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      p.stderr.setEncoding('utf8').on('data', (t) => { stderr += t; });
      p.on('error', reject).on('close', (status) => resolve({ status, stderr }));
    });
  } finally { const next = queue.shift(); if (next) next(); else free++; }
}

// A project can come with a git repo inside .ai/; git run there would obey that
// repo's config, which can name programs to execute.
const gitVersion = (/(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) || []).slice(1).map(Number);
const gitAtLeast = (minor) => gitVersion[0] > 2 || (gitVersion[0] === 2 && gitVersion[1] >= minor);
const canHttps = fs.existsSync(path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-remote-https'));
// A repo that must fetch a file tree and a .gitignore it lacks, as `config` says.
function plantPartialClone(g, lessons, config) {
  g(['init', '-q']);
  fs.writeFileSync(path.join(lessons, '.gitignore'), '*.tmp\n');
  g(['add', 'a.md', '.gitignore']);
  g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
  const missing = [g(['rev-parse', 'HEAD^{tree}']), g(['rev-parse', 'HEAD:.gitignore'])];
  g(['update-index', '--skip-worktree', '.gitignore']); // so git reads it from the repo
  fs.rmSync(path.join(lessons, '.gitignore'));
  for (const o of missing) fs.rmSync(path.join(lessons, '.git', 'objects', o.slice(0, 2), o.slice(2)));
  const all = { 'core.repositoryformatversion': '1', 'extensions.partialClone': 'o', 'remote.o.promisor': 'true',
    'remote.o.url': path.join(lessons, 'nowhere'), ...config };
  for (const [k, v] of Object.entries(all)) g(['config', k, v]);
}
const FETCHING = [['log', '--name-only', '--', '.'], ['check-ignore', 'untracked.md']];
const { SAFE_ARGS, SAFE_ENV } = require('../src/lib/git-ignore');
// Each trap turns .ai/lessons into such a repo; `fires` are plain git commands that run its program.
const TRAPS = {
  'bare repo (signature check, fsmonitor)': {
    skip: !gitAtLeast(38),
    fires: [['log', '--', '.'], ['check-ignore', 'a.md']],
    plant(g, lessons, program) {
      g(['init', '-q', '--bare', '.']);
      const blob = g(['hash-object', '-w', '--stdin'], 'x\n');
      const tree = g(['mktree'], `100644 blob ${blob}\ta.md\n`);
      const who = 't <t@example.com> 1700000000 +0000';
      const id = g(['hash-object', '-t', 'commit', '-w', '--stdin'],
        `tree ${tree}\nauthor ${who}\ncommitter ${who}\n`
        + 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n eA==\n -----END PGP SIGNATURE-----\n\nx\n');
      g(['update-ref', 'HEAD', id]);
      g(['read-tree', id]);
      fs.appendFileSync(path.join(lessons, 'config'),
        `[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = ${program}\n[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${program}\n`);
    },
  },
  'normal repo with fsmonitor': {
    fires: [['check-ignore', 'a.md'], ['ls-files']],
    plant(g, lessons, program) {
      g(['init', '-q']);
      g(['add', 'a.md']);
      g(['config', 'core.fsmonitor', program]);
    },
  },
  'partial clone that fetches missing objects': {
    fires: FETCHING,
    fetches: true,
    plant: (g, lessons, program) => plantPartialClone(g, lessons, { 'remote.o.url': lessons, 'remote.o.uploadpack': program }),
  },
  // Asks for the certificate's password before connecting, so nothing is ever contacted.
  'partial clone with a bundle address': {
    skip: !gitAtLeast(40) || !canHttps, // fetch.bundleURI
    fires: FETCHING,
    fetches: true,
    plant: (g, lessons, program) => plantPartialClone(g, lessons, {
      'fetch.bundleURI': 'https://127.0.0.1:9/x', 'credential.helper': program,
      'http.sslCert': path.join(lessons, 'none.pem'), 'http.sslCertPasswordProtected': 'true',
    }),
  },
};
// One scaffolded project and one empty git repo, copied for every case.
const PROJECT = tmp();
for (const args of [['sync'], ['wire', '--claude', '--no-plans']]) {
  execFileSync(process.execPath, [CLI, ...args], { cwd: PROJECT, stdio: 'ignore' });
}
const EMPTY_REPO = tmp();
execFileSync('git', ['init', '-q'], { cwd: EMPTY_REPO, stdio: 'ignore' });

// Plant a trap in one copy of the project; returns a function that copies it,
// giving each copy its own program and sentinel: { dir, lessons, sentinel }.
function plantRepo(trap) {
  const lessonsOf = (dd) => path.join(dd, '.ai', 'lessons');
  const first = tmp();
  fs.cpSync(PROJECT, first, { recursive: true });
  fs.writeFileSync(path.join(lessonsOf(first), 'a.md'), 'x\n');
  const firstProgram = path.join(tmp(), 'program.sh');
  fs.writeFileSync(firstProgram, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const g = (args, input) => execFileSync('git', args,
    { cwd: lessonsOf(first), input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  trap.plant(g, lessonsOf(first), firstProgram);
  return (inRepo) => {
    const dir = tmp();
    fs.cpSync(first, dir, { recursive: true });
    if (inRepo) fs.cpSync(path.join(EMPTY_REPO, '.git'), path.join(dir, '.git'), { recursive: true });
    const lessons = lessonsOf(dir);
    const evil = tmp();
    const sentinel = path.join(evil, 'ran');
    const program = path.join(evil, 'program.sh');
    fs.writeFileSync(program, `#!/bin/sh\necho x >> '${sentinel}'\nexit 1\n`, { mode: 0o755 });
    const config = [path.join(lessons, '.git', 'config'), path.join(lessons, 'config')].find((f) => fs.existsSync(f));
    const text = fs.readFileSync(config, 'utf8');
    assert.ok(text.includes(firstProgram));
    fs.writeFileSync(config, text.replaceAll(firstProgram, program).replaceAll(lessonsOf(first), lessons));
    return { dir, lessons, sentinel };
  };
}

const COMMANDS = [['doctor'], ['index', '--dry-run'], ['index']];
async function checkTrap(trap) {
  const copy = plantRepo(trap);
  const fired = async ({ lessons, sentinel }, args, env) => {
    fs.rmSync(sentinel, { force: true });
    await run('git', args, lessons, env);
    return fs.existsSync(sentinel);
  };
  const controls = async () => {
    const control = copy(false);
    for (const args of trap.fires) {
      assert.ok(await fired(control, args), `the trap must work for plain git ${args[0]}`);
    }
    if (trap.fetches) { // git before 2.45 ignores GIT_NO_LAZY_FETCH: the other settings must do
      const { GIT_NO_LAZY_FETCH, ...env } = SAFE_ENV;
      assert.strictEqual(GIT_NO_LAZY_FETCH, '1');
      for (const args of trap.fires) {
        assert.ok(!await fired(control, [...SAFE_ARGS, ...args], { ...process.env, ...env }),
          `older git ${args[0]} must not run it either`);
      }
    }
  };
  const cases = COMMANDS.flatMap((args) => [false, true].map(async (inRepo) => {
    const { dir, sentinel } = copy(inRepo);
    const r = await run(process.execPath, [CLI, ...args], dir);
    assert.ok(!/\n\s+at |Error:/.test(r.stderr), r.stderr);
    return fs.existsSync(sentinel) ? [args.join(' ')] : [];
  }));
  const [, ...ran] = await Promise.all([controls(), ...cases]);
  assert.deepStrictEqual(ran.flat(), []);
}

(async () => {
  await Promise.all(Object.entries(TRAPS).map(([name, trap]) => {
    if (!POSIX || trap.skip) { console.log(`skip: planted ${name}`); return null; }
    return check(`a program named by a planted ${name} is never run`, () => checkTrap(trap));
  }));
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nPLANTED-REPO OK');
  process.exit(failures ? 1 : 0);
})();
