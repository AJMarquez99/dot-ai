// test/update-check.test.js
'use strict';
// doctor's new-release notice. Every request goes to a server on this machine.
const assert = require('assert');
const dgram = require('dgram');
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
  long: latest(`${'9'.repeat(400)}.0.0`),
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

// Run node without blocking (the servers are in this process), at most 4 at a time,
// so that a timed child never runs beside more than 3 others.
let free = 4;
const queue = [];
async function node(args, cwd, env) {
  if (free > 0) free--; else await new Promise((go) => queue.push(go));
  const full = { ...process.env };
  delete full.CI;
  delete full.DOT_AI_NO_UPDATE_CHECK;
  Object.assign(full, env);
  assert.ok(full.DOT_AI_REGISTRY !== undefined, 'a test without DOT_AI_REGISTRY would contact npm');
  try {
    return await new Promise((resolve, reject) => {
      const started = Date.now();
      const child = spawn(process.execPath, args, { cwd, env: full, timeout: 20000 });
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
const cli = (args, cwd, env, nodeArgs = []) => node([...nodeArgs, CLI, ...args], cwd, env);

// latestVersion in its own process, to see that nothing keeps that process alive.
// dns.lookup is replaced: getaddrinfo can't be cancelled, so it must never be used.
const CHILD = `require('dns').lookup = (host, options, callback) => {
  process.stdout.write('GETADDRINFO ');
  callback(new Error('no getaddrinfo'));
};
const [file, options, exit] = process.argv.slice(1);
require(file).latestVersion(JSON.parse(options)).then((version) => {
  process.stdout.write(String(version));
  if (exit) process.exit(0);
});`;
const ask = (registry, options, exit = '') => node(
  ['-e', CHILD, path.join(__dirname, '..', 'src', 'lib', 'update-check.js'), JSON.stringify(options), exit],
  tmp(), { DOT_AI_REGISTRY: registry });

// A DNS server on this machine that knows one address of one type (1: A, 28: AAAA).
async function dnsServer(type, address) {
  const socket = dgram.createSocket('udp4');
  const asked = [];
  socket.on('message', (query, from) => {
    let end = 12;
    while (query[end]) end += query[end] + 1;
    const question = query.subarray(12, end + 5); // name, type, class
    const wanted = query.readUInt16BE(end + 1);
    asked.push(wanted);
    if (!address) return; // never answers
    const header = Buffer.from([query[0], query[1], 0x81, 0x80, 0, 1, 0, wanted === type ? 1 : 0, 0, 0, 0, 0]);
    const answer = wanted === type
      ? Buffer.from([0xc0, 12, 0, type, 0, 1, 0, 0, 0, 0, 0, address.length, ...address]) : Buffer.alloc(0);
    socket.send(Buffer.concat([header, question, answer]), from.port, from.address);
  });
  await new Promise((go) => socket.bind(0, '127.0.0.1', go));
  return { asked, socket, options: { dnsServers: [`127.0.0.1:${socket.address().port}`] } };
}

function project() { const d = tmp(); scaffold(d); return d; }
const lines = (r) => r.out.replace(/\n$/, '').split('\n');

async function main() {
  const base = await listen(server);
  const closed = http.createServer();
  const closedUrl = await listen(closed);
  await new Promise((go) => closed.close(go));

  const server6 = http.createServer((req, res) => latest('99.0.0')(res));
  await new Promise((go) => server6.listen(0, '::1', go));
  const four = await dnsServer(1, [127, 0, 0, 1]);
  const six = await dnsServer(28, [...Array(15).fill(0), 1]);
  const mute = await dnsServer(1, null);
  const named = (s) => `http://registry.test:${s.address().port}/newer`;
  // The version is printed, nothing else, and the process ends by itself or when told.
  const answers = (name, registry, options, version, exit) => check(name, async () => {
    const r = await ask(registry, options, exit);
    assert.strictEqual(r.out, version);
    assert.strictEqual(r.code, 0);
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  });

  // After a success nothing may linger: a timer left running would break the time bound.
  const long = { timeoutMs: 10000 };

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
    answers('a hostname: resolved over DNS, the version returned', named(server), { ...four.options, ...long }, '99.0.0'),
    answers('a hostname with only an IPv6 address', named(server6), { ...six.options, ...long }, '99.0.0'),
    answers('an IP address needs no resolver', `${base}/newer`, { ...mute.options, ...long }, '99.0.0'),
    answers('a DNS server that never answers: null, and process.exit is not held', named(server), mute.options, 'null', 'exit'),
    answers('a DNS server that never answers: the process ends by itself', named(server), mute.options, 'null'),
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
    ...['same', 'older', 'not-found', 'invalid', 'null', 'array', 'prerelease', 'trailing', 'escape', 'long', 'huge',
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
M._load = function (id) { if (/^(node:)?(https?|dns)$/.test(id)) process.stderr.write('LOADED ' + id + '\\n'); return load.apply(this, arguments); };\n`);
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

  await check('the resolver was used: IPv4 first, then IPv6', async () => {
    assert.deepStrictEqual(four.asked, [1]);
    assert.deepStrictEqual(six.asked, [1, 28]);
    assert.ok(mute.asked.length && mute.asked.every((type) => type === 1), String(mute.asked));
  });

  await check('latestVersion resolves and never rejects', async () => {
    const { latestVersion } = require('../src/lib/update-check');
    delete process.env.CI;
    delete process.env.DOT_AI_NO_UPDATE_CHECK;
    const ask = (url, options) => { process.env.DOT_AI_REGISTRY = url; return latestVersion(options); };
    assert.strictEqual(await ask(`${base}/newer/`), '99.0.0');
    assert.strictEqual(await ask('not a url'), null);
    assert.strictEqual(await ask(`${base}/newer`, null), '99.0.0');
    assert.strictEqual(await ask('http://[', {}), null);
    const started = Date.now();
    assert.strictEqual(await ask(`${base}/silent`, { timeoutMs: 100 }), null);
    assert.ok(Date.now() - started < 1000);
    process.env.DOT_AI_NO_UPDATE_CHECK = '1';
  });

  for (const s of [server, server6]) { s.closeAllConnections(); s.close(); }
  for (const { socket } of [four, six, mute]) socket.close();
  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nall update-check tests passed');
}
main();
