import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CHECK = path.resolve(import.meta.dirname, "../agent/scripts/lib/runtime-check.mjs");
const check = await import(pathToFileURL(CHECK).href);
const { runRuntimeCheckChild } = check;

function temp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

const RULE = "OWNER FIRST LINE\nOWNER LAST LINE";
const GOOD_PROMPT = `import fs from 'node:fs';
import path from 'node:path';
import { OWNER_RULE } from './owner-rule.js';
export function buildSystemPrompt(options) {
  let notes = '';
  try { notes = fs.readFileSync(path.join(process.env.PI_CODING_AGENT_DIR, 'NOTES.md'), 'utf8').trim(); } catch {}
  return [options.customPrompt ?? '', notes, OWNER_RULE].filter(Boolean).join('\\n');
}`;

const EVENTS = `export interface ExtensionAPI {
    on(event: "session_start", handler: unknown): void;
    on(event: "tool_call", handler: unknown): void;
}`;

/** A small fixture tree: <root>/core/coding-agent and <root>/agent. */
function fixture({
  rule = RULE,
  prompt = GOOD_PROMPT,
  engines = ">=0.0.0",
  events = EVENTS,
  extensions = {},
  inventory = [],
  source,
} = {}) {
  const root = temp("yunuspi-runtime-fixture-");
  const core = path.join(root, "core");
  const coreDir = path.join(core, "coding-agent");
  const agentDir = path.join(root, "agent");
  writeTree(coreDir, {
    "package.json": {
      name: "@yunuspi/coding-agent",
      version: "0.0.0",
      type: "module",
      main: "./dist/index.js",
      exports: { ".": { import: "./dist/index.js" } },
      engines: { node: engines },
    },
    "dist/index.js": "export { OWNER_RULE, ITERATE_RULE } from './core/owner-rule.js';\n",
    "dist/core/owner-rule.js": `export const OWNER_RULE = ${JSON.stringify(rule)};\nexport const ITERATE_RULE = 'ITERATE';\n`,
    "dist/core/system-prompt.js": prompt,
    "dist/core/extensions/types.d.ts": events,
  });
  writeTree(agentDir, {
    "extensions/manifest.json": {
      extensions: inventory,
      lib: [],
      forks: {},
      foldedMarkers: [],
      npmPackages: [],
      vendoredDeps: [],
      retired: [],
    },
    "extensions/advisor.ts": `import { OWNER_RULE } from "@yunuspi/coding-agent";\nconst SYSTEM = \`Advisor.\n\n\${OWNER_RULE}\`;\nexport default function advisor() { return SYSTEM; }\n`,
  });
  for (const [relative, content] of Object.entries(extensions))
    writeTree(agentDir, { [path.join("extensions", relative)]: content });
  if (source) writeTree(coreDir, source);
  return { root, core, coreDir, agentDir };
}

function runCli(tree, extra = []) {
  const result = spawnSync(
    process.execPath,
    [CHECK, "--json", "--core", tree.coreDir, "--agent-dir", tree.agentDir, ...extra],
    { encoding: "utf8", timeout: 20_000 },
  );
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {}
  const item = (id) => report?.items.find((entry) => entry.id === id);
  return { code: result.status, report, item, stdout: result.stdout, stderr: result.stderr };
}

function clean(t, tree) {
  t.after(() => fs.rmSync(tree.root, { recursive: true, force: true }));
}

test("a healthy tree reports every item ok", (t) => {
  const tree = fixture();
  // A healthy build has src that matches dist exactly.
  fs.cpSync(path.join(tree.coreDir, "dist"), path.join(tree.coreDir, "src"), { recursive: true });
  t.after(() => fs.rmSync(tree.root, { recursive: true, force: true }));
  const { code, item } = runCli(tree);
  assert.equal(code, 0);
  for (const id of ["core-prompt", "advisor-system", "extensions-load", "hook-events", "dist-build", "node-engines"])
    assert.equal(item(id)?.state, "ok", `${id}: ${JSON.stringify(item(id))}`);
});

test("a built prompt that lost the owner rule is a problem", (t) => {
  const tree = fixture({ prompt: "export function buildSystemPrompt() { return 'no rule here'; }\n" });
  clean(t, tree);
  const { code, item } = runCli(tree);
  assert.equal(code, 2);
  assert.equal(item("core-prompt").state, "problem");
  assert.ok(item("core-prompt").problems.some((line) => /owner rule/.test(line)));
});

test("an extension that throws is a problem naming it and the first error line", (t) => {
  const tree = fixture({
    inventory: ["boom.ts"],
    extensions: { "boom.ts": "throw new Error('boom first line\\nsecond line');\nexport default function () {}\n" },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("extensions-load").state, "problem");
  assert.ok(item("extensions-load").problems.some((line) => line === "boom.ts: boom first line"));
});

test("a factory that throws after import is also a problem", (t) => {
  const tree = fixture({
    inventory: ["factory.ts"],
    extensions: { "factory.ts": "export default function () { throw new Error('factory refused'); }\n" },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.ok(item("extensions-load").problems.some((line) => line === "factory.ts: factory refused"));
});

test("an import that needs the network or a TTY is not checked, never ok", (t) => {
  const tree = fixture({
    inventory: ["net.ts"],
    extensions: { "net.ts": "throw new Error('getaddrinfo ENOTFOUND registry.example');\nexport default function () {}\n" },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("extensions-load").state, "not checked");
  assert.notEqual(item("extensions-load").state, "ok");
});

test("a hook event the core does not know is a problem", (t) => {
  const tree = fixture({
    inventory: ["hooks.ts"],
    events: `export interface ExtensionAPI {\n    on(event: "session_start", handler: unknown): void;\n}`,
    extensions: {
      "hooks.ts": "export default function (pi) { pi.on('bogus_event', () => {}); pi.on('session_start', () => {}); }\n",
    },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("hook-events").state, "problem");
  assert.ok(item("hook-events").problems.some((line) => /bogus_event/.test(line)));
  assert.ok(!item("hook-events").problems.some((line) => /session_start/.test(line)));
});

test("a legacy hook name is ok when the same extension registers the current event", (t) => {
  const tree = fixture({
    inventory: ["legacy.ts"],
    events: `export interface ExtensionAPI {\n    on(event: "session_start", handler: unknown): void;\n}`,
    extensions: {
      "legacy.ts": "export default function (pi) { pi.on('session_start', () => {}); pi.on('session_switch', () => {}); pi.on('session_fork', () => {}); }\n",
    },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("hook-events").state, "ok", JSON.stringify(item("hook-events")));
  assert.equal(item("hook-events").problems.length, 0);
});

test("a legacy hook name on its own is a dead-hook problem naming the extension", (t) => {
  const tree = fixture({
    inventory: ["only-legacy.ts"],
    events: `export interface ExtensionAPI {\n    on(event: "session_start", handler: unknown): void;\n}`,
    extensions: {
      "only-legacy.ts": "export default function (pi) { pi.on('session_switch', () => {}); }\n",
    },
  });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("hook-events").state, "problem");
  assert.ok(
    item("hook-events").problems.some(
      (line) => /only-legacy\.ts/.test(line) && /session_switch/.test(line) && /dead/.test(line),
    ),
  );
});

test("dist that differs from src is a problem with the rebuild command", (t) => {
  const tree = fixture({ source: { "src/core/thing.js": "export const value = 'new';\n" } });
  writeTree(tree.coreDir, { "dist/core/thing.js": "export const value = 'old';\n" });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("dist-build").state, "problem");
  assert.ok(item("dist-build").problems.some((line) => /npm run build:core/.test(line)));
});

test("a build stamp that no longer matches src is a problem", (t) => {
  const tree = fixture();
  fs.cpSync(path.join(tree.coreDir, "dist"), path.join(tree.coreDir, "src"), { recursive: true });
  const receipt = check.coreSourceDigest(tree.core);
  writeTree(tree.core, { "build.json": { ...receipt, sourceDigest: "0".repeat(64) } });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("dist-build").state, "problem");
  assert.ok(item("dist-build").problems.some((line) => /build stamp/.test(line)));
});

test("a Node version outside engines is a problem", (t) => {
  const tree = fixture({ engines: ">=99.0.0" });
  clean(t, tree);
  const { item } = runCli(tree);
  assert.equal(item("node-engines").state, "problem");
  assert.ok(item("node-engines").problems.some((line) => /does not satisfy/.test(line)));
});

test("a hanging factory hits the time limit instead of hanging verification", (t) => {
  const tree = fixture({
    inventory: ["hang.ts"],
    extensions: { "hang.ts": "export default async function () { await new Promise(() => {}); }\n" },
  });
  clean(t, tree);
  const { code, item } = runCli(tree, ["--timeout-ms", "800"]);
  assert.equal(code, 3);
  assert.equal(item("runtime").state, "problem");
  assert.match(item("runtime").problems[0], /time limit exceeded/);
});

test("the parent SIGKILLs a child that cannot finish", async (t) => {
  const dir = temp("yunuspi-runtime-child-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, "hang.mjs");
  fs.writeFileSync(script, "setInterval(() => {}, 1000);\n");
  const result = await runRuntimeCheckChild({ script, timeoutMs: 500 });
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, "SIGKILL");
});
