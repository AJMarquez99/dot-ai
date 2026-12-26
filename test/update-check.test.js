// test/update-check.test.js
'use strict';
// doctor's new-release notice. Every request goes to a server on this machine.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { CLI, tmp, scaffold } = require('./doctor-fixtures');
const pkg = require('../package.json');

const DIST_TAGS = '/-/package/@ajmarquez99%2fdot-ai/dist-tags';
const NOTICE = `dot-ai 99.0.0 is available (you have ${pkg.version})`;

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}\n  ${e.message}`); failures++; }
}

const latest = (v) => (res) => res.end(JSON.stringify({ latest: v }));
const status = (code, headers) => (res) => { res.writeHead(code, headers); res.end('{"latest":"99.0.0"}'); };
// One server; the first part of the path picks the reply.
const REPLIES = {
  newer: latest('99.0.0'),
  same: latest(pkg.version),
  older: latest('0.0.1'),
  'not-found': status(404),
  redirect: status(302, { location: `/newer${DIST_TAGS}` }),
  invalid: (res) => res.end('{"latest":'),
  null: (res) => res.end('null'),
  array: latest(['99.0.0']),
  prerelease: latest('99.0.0-beta.1'),
  trailing: latest('99.0.0\n'),
  escape: latest('\u001b[31m9.9.9'),
  huge: (res) => res.end(JSON.stringify({ latest: '99.0.0', pad: 'x'.repeat(1 << 20) })),
  cut: (res) => { res.writeHead(200, { 'content-length': 100 }); res.write('{', () => res.destroy()); },
  silent: () => {},
  drip: (res) => { // never idle, never done
    const timer = setInterval(() => res.write(' '), 100);
    res.on('close', () => clearInterval(timer));
  },
};
const requests = [];
const server = http.createServer((req, res) => {
  requests.push({ url: req.url, headers: req.headers });
  res.on('error', () => {});
  (REPLIES[req.url.split('/')[1]] || latest('99.0.0'))(res);
});
const listen = (s) => new Promise((go) => s.listen(0, '127.0.0.1', () => go(`http://127.0.0.1:${s.address().port}`)));
const hits = (name) => requests.filter((r) => r.url.startsWith(`/${name}/`)).length;

// Run dot-ai without blocking (the server is in this process), at most 4 at a time.
let free = 4;
const queue = [];
async function cli(args, cwd, env, nodeArgs = []) {
  if (free > 0) free--; else await new Promise((go) => queue.push(go));
  const full = { ...process.env };
  delete full.CI;
  delete full.DOT_AI_NO_UPDATE_CHECK;
  Object.assign(full, env);
  assert.ok(full.DOT_AI_REGISTRY !== undefined, 'a test without DOT_AI_REGISTRY would contact npm');
  try {
    return await new Promise((resolve, reject) => {
      const started = Date.now();
      const child = spawn(process.execPath, [...nodeArgs, CLI, ...args], { cwd, env: full, timeout: 20000 });
      let out = '';
      child.stdout.on('data', (c) => { out += c; });
      child.stderr.on('data', (c) => { out += c; });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, ms: Date.now() - started }));
    });
  } finally {
    if (queue.length) queue.shift()(); else free++;
  }
}

function project() { const d = tmp(); scaffold(d); return d; }
const lines = (r) => r.out.replace(/\n$/, '').split('\n');

async function main() {
  const base = await listen(server);
  const closed = http.createServer();
  const closedUrl = await listen(closed);
  await new Promise((go) => closed.close(go));

  const clean = project();
  const broken = project();
  fs.rmSync(path.join(broken, '.ai', 'lessons'), { recursive: true });
  const untidy = project();
  fs.mkdirSync(path.join(untidy, '.ai', '_incoming'), { recursive: true });
  fs.writeFileSync(path.join(untidy, '.ai', '_incoming', 'a.txt'), 'x\n');

  const registry = (name) => ({ DOT_AI_REGISTRY: `${base}/${name}` });
  const doctor = (cwd, env) => cli(['doctor'], cwd, env);
  // What doctor prints and returns when it doesn't check.
  const plain = (cwd) => doctor(cwd, { ...registry('unused'), DOT_AI_NO_UPDATE_CHECK: '1' });
  const [onClean, onBroken, onUntidy] = await Promise.all([clean, broken, untidy].map(plain));

  const noticed = (name, cwd, without, code) => check(name, async () => {
    const id = `newer-${code}-${requests.length}-${path.basename(cwd)}`;
    const r = await doctor(cwd, registry(id));
    assert.strictEqual(without.code, code, without.out);
    assert.strictEqual(r.code, code, r.out);
    assert.strictEqual(lines(r).pop(), NOTICE, r.out);
    assert.strictEqual(r.out, `${without.out}${NOTICE}\n`);
  });

  const silent = (name, env) => check(`${name}: no notice, same result, quickly`, async () => {
    const r = await doctor(clean, env);
    assert.strictEqual(r.out, onClean.out);
    assert.strictEqual(r.code, onClean.code);
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  });

  const off = (name, env) => check(`${name}: no request`, async () => {
    const id = `off-${name}`.replace(/[^a-z0-9]+/gi, '-');
    const r = await doctor(clean, { ...registry(id), ...env });
    assert.strictEqual(r.out, onClean.out);
    assert.strictEqual(hits(id), 0);
  });

  const on = (name, env) => check(`${name}: still checks`, async () => {
    const id = `on-${name}`.replace(/[^a-z0-9]+/gi, '-');
    const r = await doctor(clean, { ...registry(id), ...env });
    assert.strictEqual(lines(r).pop(), NOTICE, r.out);
    assert.strictEqual(hits(id), 1);
  });

  await Promise.all([
    noticed('newer release: notice is the last line', clean, onClean, 0),
    noticed('newer release with problems: after the hints, still exit 1', broken, onBroken, 1),
    noticed('newer release with to-dos: the count is unchanged', untidy, onUntidy, 0),
    check('the request: exact path, nothing identifying', async () => {
      const r = await doctor(clean, { DOT_AI_REGISTRY: base });
      assert.strictEqual(lines(r).pop(), NOTICE, r.out);
      const sent = requests.filter((q) => q.url === DIST_TAGS);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual(Object.keys(sent[0].headers).sort(), ['connection', 'host']);
    }),
    ...['same', 'older', 'not-found', 'invalid', 'null', 'array', 'prerelease', 'trailing', 'escape', 'huge',
      'cut', 'silent', 'drip'].map((name) => silent(name, registry(name))),
    silent('redirect', registry('redirect')),
    silent('closed port', { DOT_AI_REGISTRY: closedUrl }),
    ...['not a url', 'ftp://127.0.0.1', 'http://127.0.0.1:99999'].map((url) =>
      silent(`registry '${url}'`, { DOT_AI_REGISTRY: url })),
    off('DOT_AI_NO_UPDATE_CHECK=1', { DOT_AI_NO_UPDATE_CHECK: '1' }),
    off('CI=true', { CI: 'true' }),
    off('CI=1', { CI: '1' }),
    on('DOT_AI_NO_UPDATE_CHECK=0', { DOT_AI_NO_UPDATE_CHECK: '0' }),
    on('empty DOT_AI_NO_UPDATE_CHECK', { DOT_AI_NO_UPDATE_CHECK: '' }),
    on('CI=false', { CI: 'false' }),
    on('CI=0', { CI: '0' }),
    check('no .ai/: exit 2 and no request', async () => {
      const r = await doctor(tmp(), registry('nowhere'));
      assert.strictEqual(r.code, 2, r.out);
      assert.strictEqual(hits('nowhere'), 0);
    }),
    check('other commands load no network module and send nothing', async () => {
      const d = project();
      fs.writeFileSync(path.join(d, '.ai', 'notes', 'old.md'), 'x\n');
      const spy = path.join(tmp(), 'spy.js');
      fs.writeFileSync(spy, `const M = require('module'); const load = M._load;
M._load = function (id) { if (/^(node:)?https?$/.test(id)) process.stderr.write('LOADED ' + id + '\\n'); return load.apply(this, arguments); };\n`);
      const run = (args) => cli(args, d, registry('other'), ['-r', spy]);
      for (const args of [['sync'], ['init', '--no-md'], ['context'], ['index'], ['archive', '.ai/notes/old.md'], ['prune']]) {
        const r = await run(args);
        assert.strictEqual(r.code, 0, `${args.join(' ')}: ${r.out}`);
        assert.ok(!r.out.includes('LOADED'), `${args.join(' ')}: ${r.out}`);
      }
      assert.strictEqual(hits('other'), 0);
      const seen = await run(['doctor']); // the spy does see them
      assert.ok(seen.out.includes('LOADED http'), seen.out);
    }),
  ]);

  await check('latestVersion resolves and never rejects', async () => {
    const { latestVersion } = require('../src/lib/update-check');
    delete process.env.CI;
    delete process.env.DOT_AI_NO_UPDATE_CHECK;
    const ask = (url, options) => { process.env.DOT_AI_REGISTRY = url; return latestVersion(options); };
    assert.strictEqual(await ask(`${base}/newer/`), '99.0.0');
    assert.strictEqual(await ask('not a url'), null);
    assert.strictEqual(await ask('http://[', {}), null);
    const started = Date.now();
    assert.strictEqual(await ask(`${base}/silent`, { timeoutMs: 100 }), null);
    assert.ok(Date.now() - started < 1000);
    process.env.DOT_AI_NO_UPDATE_CHECK = '1';
  });

  server.closeAllConnections();
  server.close();
  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nall update-check tests passed');
}
main();
