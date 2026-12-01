import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExtensionBundles, getExtensionBundleFallbacks, loadBundledExtension } from '../core/coding-agent/src/core/extensions/extension-bundles.js';

const MODULE_URL = new URL('../core/coding-agent/src/core/extensions/extension-bundles.js', import.meta.url).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let root;
before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-bundles-')));
});
after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const setup = (name) => {
  const dir = path.join(root, name);
  return { dir, ext: path.join(dir, 'ext'), cache: path.join(dir, 'cache') };
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const opts = (cacheDir, extra = {}) => ({ aliases: {}, version: '1.0.0', cacheDir, ...extra });
const stamp = (file) => {
  const info = fs.statSync(file);
  return { ino: info.ino, mtimeMs: info.mtimeMs };
};
const sidecarOf = (cache) => {
  const list = fs.readdirSync(cache).filter((name) => name.endsWith('.json'));
  assert.equal(list.length, 1, `expected one sidecar, found ${list.join(', ')}`);
  return path.join(cache, list[0]);
};
const recordOf = (cache) => JSON.parse(fs.readFileSync(sidecarOf(cache), 'utf8'));
const bundleOf = (cache) => path.join(cache, recordOf(cache).file);
const fakePi = () => {
  const registered = [];
  return { registered, register: (kind, value) => registered.push({ kind, value }) };
};
const probeEntry = (kind = 'probe') =>
  `import { label, next } from "./lib/state.ts";\nexport default function (pi) {\n  pi.register("${kind}", { label, count: next() });\n}\n`;
const stateLib = (label = 'one') => `let count = 0;\nexport const label = "${label}";\nexport function next() {\n  return ++count;\n}\n`;

/** A probe extension: entry.ts plus lib/state.ts, both under ext/. Returns the entry path. */
function probeExtension(ext, { kind, label } = {}) {
  write(path.join(ext, 'lib', 'state.ts'), stateLib(label));
  return write(path.join(ext, 'entry.ts'), probeEntry(kind));
}

async function coldBuild(name) {
  const ctx = setup(name);
  const entry = probeExtension(ctx.ext);
  const loaded = await loadBundledExtension(entry, opts(ctx.cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  return { ...ctx, entry };
}

async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('cold load builds a sidecar and bundle, and a repeat load in the same process rebuilds nothing', async () => {
  const { ext, cache } = setup('cold');
  const entry = probeExtension(ext);
  const first = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof first.factory, 'function', first.fallback);
  const bundle = bundleOf(cache);
  assert.match(path.basename(bundle), /\.mjs$/);
  const pi = fakePi();
  first.factory(pi);
  assert.deepEqual(pi.registered, [{ kind: 'probe', value: { label: 'one', count: 1 } }]);

  const sidecar = sidecarOf(cache);
  const seen = { sidecar: stamp(sidecar), bundle: stamp(bundle), files: fs.readdirSync(cache).sort() };
  const second = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof second.factory, 'function', second.fallback);
  assert.deepEqual(stamp(sidecar), seen.sidecar);
  assert.deepEqual(stamp(bundle), seen.bundle);
  assert.deepEqual(fs.readdirSync(cache).sort(), seen.files);
});

test('changing a lib file rebuilds the bundle and the factory shows the new behaviour', async () => {
  const { entry, ext, cache } = await coldBuild('lib-content');
  const oldBundle = recordOf(cache).file;
  write(path.join(ext, 'lib', 'state.ts'), stateLib('two'));
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notEqual(recordOf(cache).file, oldBundle);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [{ kind: 'probe', value: { label: 'two', count: 1 } }]);
});

test('changing only the entry rebuilds the bundle', async () => {
  const { entry, cache } = await coldBuild('entry-only');
  const oldBundle = recordOf(cache).file;
  write(entry, probeEntry('renamed'));
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notEqual(recordOf(cache).file, oldBundle);
  const pi = fakePi();
  loaded.factory(pi);
  assert.equal(pi.registered[0].kind, 'renamed');
});

test('changing the version option rebuilds the sidecar', async () => {
  const { entry, cache } = await coldBuild('version');
  const before = stamp(sidecarOf(cache));
  const loaded = await loadBundledExtension(entry, opts(cache, { version: '2.0.0' }));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.equal(recordOf(cache).version, '2.0.0');
  assert.notDeepEqual(stamp(sidecarOf(cache)), before);
});

test('changing the aliases option rebuilds the sidecar', async () => {
  const { entry, ext, cache } = await coldBuild('aliases');
  const before = stamp(sidecarOf(cache));
  const oldAliases = recordOf(cache).aliases;
  const loaded = await loadBundledExtension(entry, opts(cache, { aliases: { '@fixture/alias': path.join(ext, 'lib') } }));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notEqual(recordOf(cache).aliases, oldAliases);
  assert.notDeepEqual(stamp(sidecarOf(cache)), before);
});

test('rewriting a lib file with the same bytes does not rebuild', async () => {
  const { entry, ext, cache } = await coldBuild('touch');
  const sidecar = stamp(sidecarOf(cache));
  const bundle = bundleOf(cache);
  const bundleBefore = stamp(bundle);
  const lib = path.join(ext, 'lib', 'state.ts');
  fs.writeFileSync(lib, stateLib('one'));
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(lib, later, later);
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.deepEqual(stamp(sidecarOf(cache)), sidecar);
  assert.deepEqual(stamp(bundle), bundleBefore);
});

test('a corrupted bundle file is rebuilt once and the factory loads', async () => {
  const { entry, cache } = await coldBuild('corrupt');
  const bundle = bundleOf(cache);
  fs.writeFileSync(bundle, 'export default (');
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notEqual(fs.readFileSync(bundle, 'utf8'), 'export default (', 'the damaged bundle file was not rewritten');
  const pi = fakePi();
  loaded.factory(pi);
  assert.equal(pi.registered.length, 1);
});

test('a failed build falls back with the reason, reports once, and remembers the failure', async () => {
  const { ext, cache } = setup('build-fails');
  const entry = write(path.join(ext, 'entry.ts'), 'import { next } from "./lib/missing.ts";\nexport default function (pi) {\n  pi.register("probe", next());\n}\n');
  const reports = [];
  const onFallback = (file, reason) => reports.push({ file, reason });
  const first = await loadBundledExtension(entry, opts(cache, { onFallback }));
  assert.ok(first.fallback, 'expected a fallback');
  assert.match(first.fallback, /missing\.ts/);
  assert.deepEqual(reports, [{ file: entry, reason: first.fallback }]);
  assert.equal(recordOf(cache).failed, first.fallback);
  assert.ok(getExtensionBundleFallbacks().some((item) => item.entry === entry));

  const sidecar = stamp(sidecarOf(cache));
  const second = await loadBundledExtension(entry, opts(cache, { onFallback }));
  assert.equal(second.fallback, first.fallback);
  assert.equal(reports.length, 2);
  assert.deepEqual(stamp(sidecarOf(cache)), sidecar, 'a remembered failure must not trigger another build');

  write(entry, 'export default function (pi) {\n  pi.register("probe", 1);\n}\n');
  const fixed = await loadBundledExtension(entry, opts(cache, { onFallback }));
  assert.equal(typeof fixed.factory, 'function', fixed.fallback);
});

test('creating the missing file clears a remembered build failure', async () => {
  const { ext, cache } = setup('missing-file');
  const entry = write(path.join(ext, 'entry.ts'), 'import { next } from "./lib/missing.ts";\nexport default function (pi) {\n  pi.register("probe", next());\n}\n');
  const first = await loadBundledExtension(entry, opts(cache));
  assert.ok(first.fallback, 'expected a fallback');
  write(path.join(ext, 'lib', 'missing.ts'), stateLib());
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
});

test('import.meta.url, import.meta.dirname and a URL relative to it point at the original source file', async () => {
  const { ext, cache } = setup('import-meta');
  write(path.join(ext, 'data.txt'), 'payload');
  const entry = write(path.join(ext, 'entry.ts'), [
    'import { readFileSync } from "node:fs";',
    'export default function (pi) {',
    '  pi.register("where", {',
    '    url: import.meta.url,',
    '    dirname: import.meta.dirname,',
    '    data: readFileSync(new URL("./data.txt", import.meta.url), "utf8"),',
    '  });',
    '}',
    '',
  ].join('\n'));
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [
    { kind: 'where', value: { url: pathToFileURL(entry).href, dirname: path.dirname(entry), data: 'payload' } },
  ]);
});

test('createRequire(import.meta.url) resolves a package from the original source folder', async () => {
  const { ext, cache } = setup('require');
  const pkgFile = write(path.join(ext, 'node_modules', 'pkg', 'index.js'), 'exports.file = __filename;\n');
  const entry = write(path.join(ext, 'entry.ts'), [
    'import { createRequire } from "node:module";',
    'const require = createRequire(import.meta.url);',
    'export default function (pi) {',
    '  pi.register("pkg", require("pkg").file);',
    '}',
    '',
  ].join('\n'));
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [{ kind: 'pkg', value: fs.realpathSync(pkgFile) }]);
});

test('each extension keeps its own lib state while a bare package is shared between them', async () => {
  const { ext, cache } = setup('shared-state');
  write(path.join(ext, 'lib', 'state.ts'), stateLib());
  write(path.join(ext, 'node_modules', 'pkg', 'index.js'), 'let n = 0;\nexports.next = function next() {\n  return ++n;\n};\n');
  const body = [
    'import { next } from "./lib/state.ts";',
    'import { next as pkgNext } from "pkg";',
    'export default function (pi) {',
    '  pi.register("counts", { own: next(), shared: pkgNext() });',
    '}',
    '',
  ].join('\n');
  const one = write(path.join(ext, 'one.ts'), body);
  const two = write(path.join(ext, 'two.ts'), body);
  const a = await loadBundledExtension(one, opts(cache));
  const b = await loadBundledExtension(two, opts(cache));
  assert.equal(typeof a.factory, 'function', a.fallback);
  assert.equal(typeof b.factory, 'function', b.fallback);
  const piA = fakePi();
  const piB = fakePi();
  a.factory(piA);
  b.factory(piB);
  a.factory(piA);
  assert.deepEqual(piA.registered.map((item) => item.value), [{ own: 1, shared: 1 }, { own: 2, shared: 3 }]);
  assert.deepEqual(piB.registered.map((item) => item.value), [{ own: 1, shared: 2 }]);
});

test('a computed relative import(variable) falls back with a reason', async () => {
  const { ext, cache } = setup('computed-import');
  const entry = write(path.join(ext, 'entry.ts'), 'export default function (pi) {\n  const target = "./lib/state.ts";\n  import(target).then((m) => pi.register("loaded", typeof m.next));\n}\n');
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(loaded.factory, undefined);
  assert.match(loaded.fallback ?? '', /computed import\(target\)/);
});

test('a plain .js module in the extension closure falls back with a reason', async () => {
  const { ext, cache } = setup('plain-js');
  write(path.join(ext, 'plain.js'), 'export const x = 1;\n');
  const entry = write(path.join(ext, 'entry.ts'), 'import { x } from "./plain.js";\nexport default function (pi) {\n  pi.register("x", x);\n}\n');
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(loaded.factory, undefined);
  assert.match(loaded.fallback ?? '', /plain JavaScript/);
});

test('a computed require of an absolute path bundles and loads the file; a relative literal require falls back', async () => {
  const { ext, cache } = setup('computed-require');
  const helper = write(path.join(ext, 'helper.cjs'), 'module.exports = { name: "helper" };\n');
  const entry = write(path.join(ext, 'entry.ts'), [
    'import { createRequire } from "node:module";',
    `const target = ${JSON.stringify(helper)};`,
    'export default function (pi) {',
    '  pi.register("abs", createRequire(import.meta.url)(target).name);',
    '  pi.register("computed", require(target).name);',
    '}',
    '',
  ].join('\n'));
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered.map((item) => item.value), ['helper', 'helper']);

  const relative = write(path.join(ext, 'relative.ts'), 'export default function (pi) {\n  pi.register("x", require("./lib.ts"));\n}\n');
  const refused = await loadBundledExtension(relative, opts(cache));
  assert.equal(refused.factory, undefined);
  assert.match(refused.fallback ?? '', /require\("\.\/lib\.ts"\)/);
});

test('import.meta.resolve of a relative spec resolves from the original file location', async () => {
  const { ext, cache } = setup('meta-resolve');
  const target = write(path.join(ext, 'lib', 'state.ts'), stateLib());
  const entry = write(path.join(ext, 'entry.ts'), 'export default function (pi) {\n  pi.register("r", import.meta.resolve("./lib/state.ts"));\n}\n');
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [{ kind: 'r', value: pathToFileURL(target).href }]);
});

test('import.meta.resolve(spec) resolves aliases, builtins and node_modules packages', async () => {
  const { ext, cache } = setup('meta-resolve-works');
  const targetFile = write(path.join(ext, 'lib', 'target.ts'), 'export const value = 42;\n');
  const pkgFile = write(path.join(ext, 'node_modules', 'some-pkg', 'index.js'), 'module.exports = { name: "some-pkg" };\n');
  const entry = write(path.join(ext, 'entry.ts'), [
    'export default function (pi) {',
    '  pi.register("resolved", {',
    '    alias: import.meta.resolve("some-alias"),',
    '    subpath: import.meta.resolve("some-alias/deep/file.ts"),',
    '    builtin: import.meta.resolve("node:fs"),',
    '    package: import.meta.resolve("some-pkg"),',
    '  });',
    '}',
    '',
  ].join('\n'));
  const aliases = { 'some-alias': targetFile };
  const loaded = await loadBundledExtension(entry, opts(cache, { aliases }));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [
    {
      kind: 'resolved',
      value: {
        alias: pathToFileURL(targetFile).href,
        subpath: pathToFileURL(path.join(targetFile, 'deep', 'file.ts')).href,
        builtin: 'node:fs',
        package: pathToFileURL(pkgFile).href,
      },
    },
  ]);
});

test('four processes building the same entry at once all succeed and leave one clean cache', async () => {
  const { dir, ext, cache } = setup('concurrent');
  const entry = probeExtension(ext);
  const flag = path.join(dir, 'go');
  const childSource = [
    'import fs from "node:fs";',
    'import path from "node:path";',
    `import { buildExtensionBundles } from ${JSON.stringify(MODULE_URL)};`,
    'const [entry, cacheDir, readyDir, flag] = process.argv.slice(2);',
    'fs.writeFileSync(path.join(readyDir, `ready-${process.pid}`), "");',
    'while (!fs.existsSync(flag)) await new Promise((resolve) => setTimeout(resolve, 2));',
    'const summary = await buildExtensionBundles([entry], { aliases: {}, version: "1.0.0", cacheDir }, 1);',
    'if (summary.fallbacks.length) { console.error(JSON.stringify(summary.fallbacks)); process.exit(2); }',
    '',
  ].join('\n');
  const script = write(path.join(dir, 'child.mjs'), childSource);
  const runChild = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script, entry, cache, dir, flag], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60_000 });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (code, signal) => resolve({ code, signal, stderr }));
    });

  const running = Array.from({ length: 4 }, runChild);
  const readyCount = () => fs.readdirSync(dir).filter((name) => name.startsWith('ready-')).length;
  for (let waited = 0; readyCount() < 4; waited += 10) {
    assert.ok(waited < 30_000, 'children did not reach the start barrier');
    await sleep(10);
  }
  fs.writeFileSync(flag, '');
  const results = await Promise.all(running);
  assert.deepEqual(results.map((result) => result.code), [0, 0, 0, 0], results.map((result) => result.stderr).join('\n'));

  const files = fs.readdirSync(cache).sort();
  assert.equal(files.filter((name) => name.endsWith('.json')).length, 1, files.join(', '));
  assert.equal(files.filter((name) => name.endsWith('.mjs')).length, 1, files.join(', '));
  assert.equal(files.filter((name) => name.endsWith('.tmp')).length, 0, files.join(', '));

  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  const pi = fakePi();
  loaded.factory(pi);
  assert.equal(pi.registered.length, 1);
});

test('PI_EXTENSION_BUNDLES=0 disables bundles and writes nothing', async () => {
  const { ext, cache } = setup('disabled');
  const entry = probeExtension(ext);
  const result = await withEnv({ PI_EXTENSION_BUNDLES: '0' }, () => loadBundledExtension(entry, opts(cache)));
  assert.equal(result, undefined);
  assert.equal(fs.existsSync(cache), false);
});

test('PI_EXTENSION_BUNDLES=rebuild ignores a current entry', async () => {
  const { entry, cache } = await coldBuild('rebuild');
  const before = stamp(sidecarOf(cache));
  const loaded = await withEnv({ PI_EXTENSION_BUNDLES: 'rebuild' }, () => loadBundledExtension(entry, opts(cache)));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notDeepEqual(stamp(sidecarOf(cache)), before);
});

test('a changed file two imports deep invalidates the bundle', async () => {
  const { ext, cache } = setup('deep-import');
  write(path.join(ext, 'lib', 'c.ts'), 'export const value = "c1";\n');
  write(path.join(ext, 'lib', 'b.ts'), 'import { value } from "./c.ts";\nexport const wrapped = `b(${value})`;\n');
  write(path.join(ext, 'lib', 'a.ts'), 'import { wrapped } from "./b.ts";\nexport const outer = `a(${wrapped})`;\n');
  const entry = write(path.join(ext, 'entry.ts'), 'import { outer } from "./lib/a.ts";\nexport default function (pi) {\n  pi.register("deep", outer);\n}\n');
  const first = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof first.factory, 'function', first.fallback);
  const oldBundle = recordOf(cache).file;
  assert.ok(Object.keys(recordOf(cache).inputs).includes(path.join(ext, 'lib', 'c.ts')), 'the deepest file must be an input');
  write(path.join(ext, 'lib', 'c.ts'), 'export const value = "c2";\n');
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.notEqual(recordOf(cache).file, oldBundle);
  const pi = fakePi();
  loaded.factory(pi);
  assert.deepEqual(pi.registered, [{ kind: 'deep', value: 'a(b(c2))' }]);
});

test('a bundle that throws while importing is evaluated once, never rebuilt and retried, and its factory is never called', async () => {
  const { ext, cache } = setup('throws-on-import');
  const entry = write(path.join(ext, 'entry.ts'), [
    'const probe = (globalThis as any).__bundleImportProbe;',
    'if (probe) {',
    '  probe.evaluations++;',
    '  throw new Error("top-level failure after a side effect");',
    '}',
    'export default function (pi) {',
    '  (globalThis as any).__bundleFactoryCalled = true;',
    '  pi.register("probe", 1);',
    '}',
    '',
  ].join('\n'));
  const cold = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof cold.factory, 'function', cold.fallback);
  const probe = { evaluations: 0 };
  globalThis.__bundleImportProbe = probe;
  try {
    const failed = await loadBundledExtension(entry, opts(cache));
    assert.equal(failed.factory, undefined);
    assert.match(failed.fallback ?? '', /top-level failure/);
    assert.equal(probe.evaluations, 1, 'the extension module body ran more than once');
    assert.equal(globalThis.__bundleFactoryCalled, undefined, 'loading must never call the default function');
  } finally {
    delete globalThis.__bundleImportProbe;
  }
});

test('a sidecar that names a file outside the cache folder is rebuilt and the outside file never runs', async () => {
  const { dir, entry, cache } = await coldBuild('sidecar-escape');
  const outside = write(path.join(dir, 'outside.mjs'), 'globalThis.__bundleEscaped = true;\nexport default function () {}\n');
  const record = recordOf(cache);
  fs.writeFileSync(sidecarOf(cache), JSON.stringify({ ...record, file: path.relative(cache, outside) }));
  try {
    const loaded = await loadBundledExtension(entry, opts(cache));
    assert.equal(typeof loaded.factory, 'function', loaded.fallback);
    assert.equal(globalThis.__bundleEscaped, undefined, 'a file outside the cache folder was executed');
    assert.equal(path.basename(recordOf(cache).file), recordOf(cache).file);
  } finally {
    delete globalThis.__bundleEscaped;
  }
});

test('a bundle file replaced by other valid code is rebuilt, not executed', async () => {
  const { entry, cache } = await coldBuild('replaced-bundle');
  fs.writeFileSync(bundleOf(cache), 'globalThis.__bundleReplaced = true;\nexport default function () {}\n');
  try {
    const loaded = await loadBundledExtension(entry, opts(cache));
    assert.equal(typeof loaded.factory, 'function', loaded.fallback);
    assert.equal(globalThis.__bundleReplaced, undefined, 'tampered bundle content was executed');
    const pi = fakePi();
    loaded.factory(pi);
    assert.equal(pi.registered.length, 1);
  } finally {
    delete globalThis.__bundleReplaced;
  }
});

test('the cache folder is private to the user, and a wider existing folder is tightened', async () => {
  const { entry, cache } = await coldBuild('private-folder');
  const mode = (target) => fs.statSync(target).mode & 0o777;
  assert.equal(mode(cache), 0o700);
  assert.equal(mode(bundleOf(cache)), 0o600);
  assert.equal(mode(sidecarOf(cache)), 0o600);
  fs.chmodSync(cache, 0o755);
  const loaded = await loadBundledExtension(entry, opts(cache));
  assert.equal(typeof loaded.factory, 'function', loaded.fallback);
  assert.equal(mode(cache), 0o700);
});

test('an older bundle of the same entry is removed after the grace period, other entries are left alone', async () => {
  const { ext, entry, cache } = await coldBuild('prune');
  const other = write(path.join(ext, 'other.ts'), 'export default function (pi) {\n  pi.register("other", 1);\n}\n');
  const bundledOther = await loadBundledExtension(other, opts(cache));
  assert.equal(typeof bundledOther.factory, 'function', bundledOther.fallback);
  const sidecars = () => fs.readdirSync(cache).filter((name) => name.endsWith('.json'));
  const firstBundles = () => fs.readdirSync(cache).filter((name) => name.endsWith('.mjs'));
  const original = firstBundles().sort();
  assert.equal(original.length, 2);
  const oldBundle = recordOf_(cache, entry).file;
  write(path.join(ext, 'lib', 'state.ts'), stateLib('pruned'));
  await loadBundledExtension(entry, opts(cache));
  assert.ok(firstBundles().includes(oldBundle), 'the previous bundle stays for the grace period');
  const aged = new Date(Date.now() - 11 * 60_000);
  fs.utimesSync(path.join(cache, oldBundle), aged, aged);
  write(path.join(ext, 'lib', 'state.ts'), stateLib('pruned-again'));
  await loadBundledExtension(entry, opts(cache));
  assert.equal(firstBundles().includes(oldBundle), false, 'an aged older bundle of the same entry must be removed');
  assert.equal(firstBundles().length, 3, 'one aged file removed, the grace-period one and the other entry kept');
  assert.equal(sidecars().length, 2);
});

function recordOf_(cache, entry) {
  const name = fs.readdirSync(cache).find((file) => file.endsWith('.json') && JSON.parse(fs.readFileSync(path.join(cache, file), 'utf8')).entry === entry);
  return JSON.parse(fs.readFileSync(path.join(cache, name), 'utf8'));
}
