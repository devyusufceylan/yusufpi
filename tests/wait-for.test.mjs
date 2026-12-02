import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import dns from 'node:dns';
import fsp from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const {default: register} = await import(pathToFileURL(path.join(root, 'agent/extensions/lib/small-tools.ts')));
const tools = new Map();
register({registerTool(tool) { tools.set(tool.name, tool); }, on() {}});
const waitFor = tools.get('wait_for');
assert.ok(waitFor, 'wait_for is registered by small-tools.ts');

const execute = (params, {cwd = process.cwd(), signal} = {}) => waitFor.execute('call', params, signal, undefined, {cwd});
const textOf = result => result.content.map(part => part.text).join('\n');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

function startHttp(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
const urlOf = server => `http://127.0.0.1:${server.address().port}/`;
const closeServer = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });

test('waits for a port that starts accepting after 300 ms', async t => {
  const port = await freePort();
  const server = net.createServer(socket => socket.end());
  const timer = setTimeout(() => server.listen(port, '127.0.0.1'), 300);
  t.after(() => { clearTimeout(timer); server.close(); });
  const result = await execute({kind: 'port', port, timeoutSeconds: 5});
  assert.ok(!result.isError, textOf(result));
  assert.match(textOf(result), new RegExp(`^ready after [\\d.]+ s: port ${port} accepts connections$`));
  assert.ok(result.details.elapsedMs >= 200, 'waited for the listener');
  assert.ok(result.details.attempts >= 2, 'retried after the first refusal');
  assert.deepEqual(Object.keys(result.details).sort(), ['attempts', 'elapsedMs', 'kind', 'ready']);
});

test('a port that never opens returns the last probe reason at the timeout', async t => {
  const port = await freePort();
  const result = await execute({kind: 'port', port, timeoutSeconds: 1});
  assert.equal(result.isError, true);
  assert.match(textOf(result), /^not ready after 1 s: connection refused \(last probe\)$/);
  assert.equal(result.details.ready, false);
  assert.equal(result.details.kind, 'port');
  assert.ok(result.details.attempts >= 1);
  assert.ok(result.details.elapsedMs >= 1000 && result.details.elapsedMs < 3000, `elapsed ${result.details.elapsedMs}`);
});

test('url waits through a 503 until the endpoint answers 200', async t => {
  const started = Date.now();
  let calls = 0;
  const server = await startHttp((_req, res) => {
    calls += 1;
    const code = Date.now() - started < 400 ? 503 : 200;
    res.writeHead(code, {'content-type': 'text/plain'});
    res.end(code === 200 ? 'ok' : 'starting');
  });
  t.after(() => closeServer(server));
  const result = await execute({kind: 'url', url: urlOf(server), timeoutSeconds: 5});
  assert.ok(!result.isError, textOf(result));
  assert.match(textOf(result), new RegExp(`^ready after [\\d.]+ s: url ${urlOf(server).replace(/\./g, '\\.')} answered 200$`));
  assert.ok(calls >= 2, `probed ${calls} times`);
});

test('url contains matches the first 64 KB and reports a miss', async t => {
  const server = await startHttp((_req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.end('hello\nlistening on 3000\nbye');
  });
  t.after(() => closeServer(server));
  const hit = await execute({kind: 'url', url: urlOf(server), contains: 'listening on', timeoutSeconds: 3});
  assert.ok(!hit.isError, textOf(hit));
  const miss = await execute({kind: 'url', url: urlOf(server), contains: 'not-there', timeoutSeconds: 1});
  assert.equal(miss.isError, true);
  assert.match(textOf(miss), /status 200 but the body does not contain "not-there"/);
});

test('url status mismatch names the observed status', async t => {
  const server = await startHttp((_req, res) => { res.writeHead(503); res.end('down'); });
  t.after(() => closeServer(server));
  const result = await execute({kind: 'url', url: urlOf(server), status: 200, timeoutSeconds: 1});
  assert.equal(result.isError, true);
  assert.match(textOf(result), /not ready after [\d.]+ s: status 503 \(last probe\)/);
});

test('file appears, then text appears later with the matching line and next lines', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-file-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const out = path.join(cwd, 'out.log');

  const create = setTimeout(() => fs.writeFileSync(out, 'starting\n'), 300);
  t.after(() => clearTimeout(create));
  const appeared = await execute({kind: 'file', path: 'out.log', timeoutSeconds: 3}, {cwd});
  assert.ok(!appeared.isError, textOf(appeared));
  assert.match(textOf(appeared), /^ready after [\d.]+ s: file out\.log exists$/);

  fs.writeFileSync(out, '');
  const append = setTimeout(() => fs.appendFileSync(out, 'booting\nlistening on 3000\nready\n'), 300);
  t.after(() => clearTimeout(append));
  const text = await execute({kind: 'text', path: 'out.log', contains: 'listening on', timeoutSeconds: 3}, {cwd});
  assert.ok(!text.isError, textOf(text));
  assert.match(textOf(text), /^ready after [\d.]+ s: text out\.log has the text "listening on"/);
  assert.match(textOf(text), /listening on 3000\nready/);
});

test('existing file without the text times out with text not found', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-text-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  fs.writeFileSync(path.join(cwd, 'out.log'), 'nothing useful\n');
  const result = await execute({kind: 'file', path: 'out.log', contains: 'listening', timeoutSeconds: 1}, {cwd});
  assert.equal(result.isError, true);
  assert.match(textOf(result), /not ready after [\d.]+ s: text not found \(last probe\)/);
});

test('refuses a path outside the working directory, including through a symlink', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-cwd-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const link = path.join(cwd, 'outside.log');
  fs.symlinkSync('/etc/hostname', link);
  for (const requested of ['/etc/hostname', link]) {
    const result = await execute({kind: 'file', path: requested, timeoutSeconds: 1}, {cwd});
    assert.equal(result.isError, true, requested);
    assert.match(textOf(result), /invalid parameters: path must be inside the working directory or the temp directory/);
    assert.deepEqual(result.details, {kind: 'file', ready: false, elapsedMs: 0, attempts: 0});
  }
});

test('refuses non-loopback port hosts and URLs without probing', async () => {
  for (const params of [
    {kind: 'port', port: 3000, host: '203.0.113.10', timeoutSeconds: 1},
    {kind: 'port', port: 3000, host: 'example.com', timeoutSeconds: 1},
    {kind: 'url', url: 'http://example.com/', timeoutSeconds: 1},
    {kind: 'url', url: 'http://203.0.113.10:3000/', timeoutSeconds: 1},
  ]) {
    const result = await execute(params);
    assert.equal(result.isError, true, JSON.stringify(params));
    assert.match(textOf(result), /only local services may be waited on/, JSON.stringify(params));
    assert.equal(result.details.elapsedMs, 0, 'refused before the first probe');
  }
});

test('an abort ends the wait promptly and leaves no timers behind', async () => {
  const port = await freePort();
  const controller = new AbortController();
  const timers = () => process.getActiveResourcesInfo().filter(name => name === 'Timeout').length;
  const before = timers();
  const abort = setTimeout(() => controller.abort(), 150);
  const started = Date.now();
  const result = await execute({kind: 'port', port, timeoutSeconds: 30}, {signal: controller.signal});
  const elapsed = Date.now() - started;
  clearTimeout(abort);
  assert.equal(result.isError, true);
  assert.match(textOf(result), /^cancelled after [\d.]+ s: waiting stopped by the caller$/);
  assert.ok(elapsed < 1500, `abort took ${elapsed} ms`);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(timers() <= before, `timers before ${before}, after ${timers()}`);
});

test('invalid parameters name the field', async () => {
  const cases = [
    [{kind: 'port', port: 0}, 'port'],
    [{kind: 'port', port: 3000, timeoutSeconds: 121}, 'timeoutSeconds'],
    [{kind: 'url', url: 'ftp://127.0.0.1/x'}, 'url'],
    [{kind: 'url', url: 'http://127.0.0.1:1/', status: 42}, 'status'],
    [{kind: 'file'}, 'path'],
    [{kind: 'text', path: 'out.log'}, 'contains'],
    [{kind: 'text', path: 'out.log', contains: 'x', timeoutSeconds: 0}, 'timeoutSeconds'],
    [{kind: 'nope'}, 'kind'],
  ];
  for (const [params, field] of cases) {
    const result = await execute(params);
    assert.equal(result.isError, true, JSON.stringify(params));
    const text = textOf(result);
    assert.match(text, new RegExp(`invalid parameters: .*\\b${field}\\b`), `${JSON.stringify(params)}: ${text}`);
  }
});

/** Listen on one loopback family; resolves undefined when the host has no such address. */
function listenOn(address, handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.once('error', () => resolve(undefined));
    server.listen(0, address, () => resolve(server));
  });
}

test('localhost never reaches the OS resolver: 127.0.0.1 first, ::1 second, Host header kept', async t => {
  const looked = [];
  const realLookup = dns.lookup;
  dns.lookup = function (host, ...rest) { looked.push(host); return realLookup.call(this, host, ...rest); };
  t.after(() => { dns.lookup = realLookup; });
  const hosts = [];
  for (const address of ['127.0.0.1', '::1']) {
    const server = await listenOn(address, (req, res) => { hosts.push(req.headers.host); res.writeHead(200); res.end('up'); });
    if (!server) { if (address === '127.0.0.1') assert.fail('no IPv4 loopback'); continue; }
    t.after(() => closeServer(server));
    const port = server.address().port;
    const portResult = await execute({kind: 'port', port, host: 'localhost', timeoutSeconds: 3});
    assert.ok(!portResult.isError, `${address}: ${textOf(portResult)}`);
    const urlResult = await execute({kind: 'url', url: `http://localhost:${port}/`, contains: 'up', timeoutSeconds: 3});
    assert.ok(!urlResult.isError, `${address}: ${textOf(urlResult)}`);
    assert.match(textOf(urlResult), new RegExp(`answered 200$`));
    assert.ok(hosts.includes(`localhost:${port}`), `${address}: Host header was ${hosts}`);
  }
  assert.ok(!looked.some(host => /^localhost\.?$/i.test(host)), `resolver asked for ${looked}`);
});

test('a port nobody listens on still reads as refused through localhost', async () => {
  const port = await freePort();
  const result = await execute({kind: 'port', port, host: 'localhost', timeoutSeconds: 1});
  assert.equal(result.isError, true);
  assert.match(textOf(result), /^not ready after [\d.]+ s: connection refused \(last probe\)$/);
});

test('url contains resolves on a body that spans two chunks and never ends', async t => {
  const server = await startHttp((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    if (req.url === '/first') { res.write('boot\nlistening on 3000\n'); return; }
    res.write('boot\nlistening o');
    setTimeout(() => res.write('n 3000\n'), 150);
  });
  t.after(() => closeServer(server));
  for (const route of ['first', 'split']) {
    const result = await execute({kind: 'url', url: `${urlOf(server)}${route}`, contains: 'listening on 3000', timeoutSeconds: 3});
    assert.ok(!result.isError, `${route}: ${textOf(result)}`);
    assert.ok(result.details.elapsedMs < 1500, `${route}: resolved after ${result.details.elapsedMs} ms, not at the end of the stream`);
  }
});

test('a probe never runs past the deadline: a slow answer is a timeout', async t => {
  const server = await startHttp((_req, res) => {
    const timer = setTimeout(() => { res.writeHead(200); res.end('late'); }, 1500);
    res.on('close', () => clearTimeout(timer));
  });
  t.after(() => closeServer(server));
  const result = await execute({kind: 'url', url: urlOf(server), timeoutSeconds: 1});
  assert.equal(result.isError, true, textOf(result));
  assert.match(textOf(result), /^not ready after [\d.]+ s: probe timed out \(last probe\)$/);
  assert.ok(result.details.elapsedMs < 1400, `waited ${result.details.elapsedMs} ms for a 1 s deadline`);
});

test('a probe that only finishes after the deadline counts as a timeout, not a success', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-late-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  fs.writeFileSync(path.join(cwd, 'out.log'), 'ready\n');
  const realOpen = fsp.open;
  fsp.open = async (...args) => { await new Promise(resolve => setTimeout(resolve, 1300)); return realOpen.apply(fsp, args); };
  t.after(() => { fsp.open = realOpen; });
  const result = await execute({kind: 'file', path: 'out.log', timeoutSeconds: 1}, {cwd});
  assert.equal(result.isError, true, textOf(result));
  assert.match(textOf(result), /^not ready after [\d.]+ s: probe timed out \(last probe\)$/);
});

test('a parent directory swapped after the path check cannot redirect the read outside the roots', {skip: !fs.existsSync('/proc/self/fd')}, async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-swap-')));
  const cwd = path.join(base, 'work'), outside = path.join(base, 'outside'), tmpRoot = path.join(base, 'tmp');
  for (const dir of [cwd, outside, tmpRoot, path.join(cwd, 'sub')]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(cwd, 'sub', 'out.log'), 'inside\n');
  fs.writeFileSync(path.join(outside, 'out.log'), 'secret listening\n');
  const realTmp = process.env.TMPDIR, realOpen = fsp.open;
  process.env.TMPDIR = tmpRoot; // the temp root no longer covers the outside directory
  let swapped = false;
  fsp.open = async (file, ...rest) => {
    if (!swapped && file === path.join(cwd, 'sub', 'out.log')) {
      swapped = true;
      fs.renameSync(path.join(cwd, 'sub'), path.join(cwd, 'sub.real'));
      fs.symlinkSync(outside, path.join(cwd, 'sub'));
    }
    return realOpen.call(fsp, file, ...rest);
  };
  t.after(() => {
    fsp.open = realOpen;
    if (realTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = realTmp;
    fs.rmSync(base, {recursive: true, force: true});
  });
  const result = await execute({kind: 'text', path: 'sub/out.log', contains: 'secret', timeoutSeconds: 2}, {cwd});
  assert.ok(swapped, 'the swap ran between the path check and the open');
  assert.equal(result.isError, true, textOf(result));
  assert.match(textOf(result), /invalid parameters: path must be inside the working directory or the temp directory/);
  assert.deepEqual(result.details, {kind: 'text', ready: false, elapsedMs: 0, attempts: 0});
});
