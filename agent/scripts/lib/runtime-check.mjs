#!/usr/bin/env node
/**
 * Runtime proof that YunusPi's customizations are in force.
 *
 * Syntax and inventory checks cannot tell whether the built core still carries
 * the owner rule, whether an update silently dropped a hook, or whether dist is
 * the current build. This module answers those questions against a given tree
 * (an installed ~/.pi layout or a reviewed checkout) and reports one state per
 * item: "ok", "problem" or "not checked". A problem is a failure; "not checked"
 * is coverage that could not be proven here (network/TTY at import, no source).
 *
 * Run through verify-harness.mjs, which spawns it in a child process with a 30 s
 * limit. It writes only inside a temporary directory it creates and removes.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RUNTIME_CHECK_TIMEOUT_MS = 60_000;

/**
 * Retired hook names whose behavior now arrives as another event. A legacy
 * registration is harmless only when the same extension also listens to the
 * current event; on its own it is a dead hook.
 */
export const LEGACY_EVENTS = {
  session_switch: "session_start",
  session_fork: "session_start",
};

export const OK = "ok";
export const PROBLEM = "problem";
export const NOT_CHECKED = "not checked";

const NETWORK_OR_TTY =
  /\b(?:network|offline|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|getaddrinfo|fetch failed|socket hang up|not a tty|inappropriate ioctl for device|TTY|terminal is not|stdin is not a tty)\b/i;

/** First line of a thrown value, without a stack trace. */
export function firstLine(error) {
  const text = String(error?.message ?? error ?? "");
  return (text.split("\n")[0] || "unknown error").slice(0, 300);
}

function newItem(id, label) {
  return { id, label, state: OK, summary: "", problems: [], notes: [] };
}

function addProblem(item, detail) {
  item.state = PROBLEM;
  item.problems.push(detail);
}

function addNotChecked(item, detail) {
  if (item.state !== PROBLEM) item.state = NOT_CHECKED;
  item.notes.push(detail);
}

function finish(item, summary) {
  item.summary = summary;
  return item;
}

function exists(file) {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Resolve the agent directory and owned core for the tree being checked. */
export function resolveTree({ core, agentDir } = {}) {
  const agent = path.resolve(
    agentDir || process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"),
  );
  let coreDir = core ? path.resolve(core) : null;
  if (!coreDir) {
    const candidates = [
      process.env.YUNUSPI_CORE_ROOT,
      path.join(agent, "runtime", "core", "coding-agent"),
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../core/coding-agent"),
    ].filter(Boolean);
    for (const candidate of candidates) {
      const manifest = path.join(candidate, "package.json");
      if (!exists(manifest)) continue;
      if (readJson(manifest).name !== "@yunuspi/coding-agent") continue;
      coreDir = fs.realpathSync(candidate);
      break;
    }
  }
  if (!coreDir) throw Error("YunusPi-owned core is missing; install or build the YunusPi source checkout");
  const manifest = path.join(coreDir, "package.json");
  if (!exists(manifest)) throw Error(`core package.json missing at ${coreDir}`);
  if (readJson(manifest).name !== "@yunuspi/coding-agent")
    throw Error(`unowned core at ${coreDir}: ${readJson(manifest).name}`);
  return { agentDir: agent, coreDir, coreRoot: path.dirname(coreDir) };
}

/** The built core's system prompt must carry the owner rule in every mode. */
async function checkCorePrompt(item, coreDir) {
  const dist = path.join(coreDir, "dist");
  const ruleFile = path.join(dist, "core", "owner-rule.js");
  const promptFile = path.join(dist, "core", "system-prompt.js");
  if (!exists(ruleFile) || !exists(promptFile)) {
    addProblem(
      item,
      `built core files missing (${path.relative(coreDir, exists(ruleFile) ? promptFile : ruleFile)}) — run npm run build:core`,
    );
    return;
  }
  let rules, promptModule;
  try {
    rules = await import(pathToFileURL(ruleFile).href);
  } catch (error) {
    addProblem(item, `built core owner-rule.js does not import: ${firstLine(error)} — run npm run build:core`);
    return;
  }
  try {
    promptModule = await import(pathToFileURL(promptFile).href);
  } catch (error) {
    addProblem(item, `built core system-prompt.js does not import: ${firstLine(error)} — run npm run build:core`);
    return;
  }
  const build = promptModule.buildSystemPrompt;
  if (typeof build !== "function") {
    addProblem(item, "built core does not export buildSystemPrompt");
    return;
  }
  const rule = String(rules.OWNER_RULE ?? "");
  const first = rule.split("\n")[0]?.trim();
  const last = rule.split("\n").filter(Boolean).at(-1)?.trim();
  if (!first || !last) {
    addProblem(item, "built owner-rule.js has no OWNER_RULE text");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yunuspi-runtime-prompt-"));
  const plain = path.join(root, "plain");
  const notes = path.join(root, "notes");
  fs.mkdirSync(plain, { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  const NOTES_SENTINEL = "Personal working notes sentinel: the user's own NOTES.md replaces the built-in notes.";
  fs.writeFileSync(path.join(notes, "NOTES.md"), NOTES_SENTINEL);
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousChild = process.env.PI_SUBAGENT_CHILD;
  try {
    const buildPrompt = (agentDir, extra = {}) => {
      process.env.PI_CODING_AGENT_DIR = agentDir;
      return build({
        cwd: root,
        selectedTools: [],
        promptGuidelines: [],
        contextFiles: [],
        skills: [],
        ...extra,
      });
    };
    delete process.env.PI_SUBAGENT_CHILD;
    const main = buildPrompt(plain);
    if (!main.includes(first) || !main.includes(last))
      addProblem(item, "main session system prompt does not contain the owner rule (first and last line)");

    process.env.PI_SUBAGENT_CHILD = "1";
    const child = buildPrompt(plain, { customPrompt: "You are a delegated worker. Follow the brief." });
    delete process.env.PI_SUBAGENT_CHILD;
    if (!child.includes(first) || !child.includes(last))
      addProblem(item, "delegated child (PI_SUBAGENT_CHILD=1) system prompt does not contain the owner rule");

    const noted = buildPrompt(notes);
    if (!noted.includes(NOTES_SENTINEL))
      addProblem(item, "a NOTES.md in the agent directory is not used; the replacement-note case was not exercised");
    if (!noted.includes(first) || !noted.includes(last))
      addProblem(item, "system prompt with a NOTES.md replacement does not contain the owner rule");
    finish(item, "owner rule present in main, child and NOTES.md system prompts");
  } finally {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    if (previousChild === undefined) delete process.env.PI_SUBAGENT_CHILD;
    else process.env.PI_SUBAGENT_CHILD = previousChild;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** advisor.ts builds its own system text; the package index must export the rule. */
async function checkAdvisor(item, coreDir, agentDir) {
  const file = path.join(agentDir, "extensions", "advisor.ts");
  if (!exists(file)) {
    addProblem(item, "extensions/advisor.ts is missing");
    return;
  }
  const source = fs.readFileSync(file, "utf8");
  if (!/import\s*\{[^}]*\bOWNER_RULE\b[^}]*\}\s*from\s*["']@yunuspi\/coding-agent["']/.test(source))
    addProblem(item, 'advisor.ts does not import OWNER_RULE from "@yunuspi/coding-agent"');
  const system = source.match(/(?:const|let|var)\s+SYSTEM\s*=\s*([\s\S]*?);/)?.[1] ?? "";
  if (!/\bOWNER_RULE\b/.test(system))
    addProblem(item, "advisor.ts SYSTEM text does not include OWNER_RULE");
  const pkg = readJson(path.join(coreDir, "package.json"));
  const entry =
    (typeof pkg.exports?.["."] === "object" ? pkg.exports["."].import : pkg.exports?.["."]) ??
    pkg.module ??
    pkg.main;
  if (!entry) {
    addProblem(item, "core package.json has no importable index entry");
    return;
  }
  let index;
  try {
    index = await import(pathToFileURL(path.resolve(coreDir, entry)).href);
  } catch (error) {
    addProblem(item, `package index ${entry} does not import: ${firstLine(error)}`);
    return;
  }
  for (const name of ["OWNER_RULE", "ITERATE_RULE"]) {
    if (typeof index[name] !== "string" || index[name].length === 0)
      addProblem(item, `package index does not export ${name}`);
  }
  finish(item, "advisor SYSTEM references OWNER_RULE; package index exports both rule constants");
}

/** A permissive ExtensionAPI stub, in the shape the repository tests use. */
function createPiStub(recordEvent) {
  const tools = new Map();
  const noop = () => {};
  const ui = new Proxy({}, { get: (target, key) => (key in target ? target[key] : noop) });
  const base = {
    cwd: process.cwd(),
    ui,
    commands: [],
    tools: [],
    model: null,
    session: {},
    registerTool(tool) {
      if (tool?.name) tools.set(tool.name, tool);
    },
    on(name, handler) {
      if (typeof name === "string") recordEvent(name);
      return handler;
    },
    events: { on: noop, off: noop, emit: noop },
    registerCommand: noop,
    registerShortcut: noop,
    registerFlag: noop,
    getFlag: () => undefined,
    registerMessageRenderer: noop,
    registerMarkdownTransformer: noop,
    registerEntryRenderer: noop,
    sendMessage: async () => {},
    sendUserMessage: async () => {},
    appendEntry: noop,
    setSessionName: noop,
    getSessionName: () => undefined,
    setLabel: noop,
    exec: async () => ({ stdout: "", stderr: "", code: 0 }),
    getActiveTools: () => [],
    getAllTools: () => [...tools.values()],
    setActiveTools: noop,
    getCommands: () => [],
    setModel: async () => true,
    getThinkingLevel: () => "medium",
    setThinkingLevel: noop,
    registerProvider: noop,
    unregisterProvider: noop,
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      return noop;
    },
  });
}

/** jiti, resolved from the tree's own extensions, so .js imports find .ts sources. */
function extensionLoader(agentDir) {
  try {
    const require = createRequire(path.join(agentDir, "extensions", "manifest.json"));
    const { createJiti } = require("jiti");
    return createJiti(path.join(agentDir, "extensions"));
  } catch {
    return null;
  }
}

async function importExtension(file, jiti) {
  try {
    return { module: await import(pathToFileURL(file).href), error: null };
  } catch (nativeError) {
    if (!jiti) return { module: null, error: nativeError };
    try {
      return { module: await jiti.import(file), error: null };
    } catch (error) {
      return { module: null, error, nativeError };
    }
  }
}

/** Every extension in the inventory must import and export a factory that runs. */
async function checkExtensions(item, agentDir) {
  const extDir = path.join(agentDir, "extensions");
  const manifestPath = path.join(extDir, "manifest.json");
  if (!exists(manifestPath)) {
    addProblem(item, `canonical manifest missing: ${manifestPath}`);
    return { registered: new Map(), total: 0, loaded: 0 };
  }
  let manifest;
  try {
    manifest = readJson(manifestPath);
  } catch (error) {
    addProblem(item, `canonical manifest corrupt: ${firstLine(error)}`);
    return { registered: new Map(), total: 0, loaded: 0 };
  }
  if (!Array.isArray(manifest.extensions)) {
    addProblem(item, "manifest extensions[] is not an array");
    return { registered: new Map(), total: 0, loaded: 0 };
  }
  const registered = new Map();
  const jiti = extensionLoader(agentDir);
  const unverified = [];
  let loaded = 0;
  for (const name of manifest.extensions) {
    const file = path.join(extDir, name);
    if (!exists(file)) {
      addProblem(item, `${name}: file is missing`);
      continue;
    }
    const { module, error, nativeError } = await importExtension(file, jiti);
    if (error) {
      const detail = firstLine(error);
      if (NETWORK_OR_TTY.test(detail) || NETWORK_OR_TTY.test(firstLine(nativeError))) {
        unverified.push(name);
        continue;
      }
      addProblem(item, `${name}: ${detail}`);
      continue;
    }
    const factory = module?.default;
    if (typeof factory !== "function") {
      addProblem(item, `${name}: default export is ${typeof factory}, not a function`);
      continue;
    }
    try {
      await factory(
        createPiStub((event) => {
          if (!registered.has(event)) registered.set(event, new Set());
          registered.get(event).add(name);
        }),
      );
      loaded++;
    } catch (error) {
      const detail = firstLine(error);
      if (NETWORK_OR_TTY.test(detail)) unverified.push(name);
      else addProblem(item, `${name}: ${detail}`);
    }
  }
  for (const name of unverified)
    addNotChecked(item, `${name}: import needs the network or a TTY, so loading cannot be proven here`);
  const total = manifest.extensions.length;
  finish(
    item,
    `${loaded}/${total} extensions import and export a callable factory` +
      (unverified.length ? `; ${unverified.length} not checked (network/TTY)` : ""),
  );
  return { registered, total, loaded };
}

/** The names read from the core's ExtensionAPI.on overloads. */
export function readCoreEventNames(coreDir) {
  const candidates = [
    path.join(coreDir, "src", "core", "extensions", "types.d.ts"),
    path.join(coreDir, "dist", "core", "extensions", "types.d.ts"),
  ];
  const file = candidates.find(exists);
  if (!file) return { names: null, file: null };
  const text = fs.readFileSync(file, "utf8");
  const names = new Set();
  for (const match of text.matchAll(/on\(\s*event:\s*"([a-z0-9_]+)"/g)) names.add(match[1]);
  return { names, file };
}

/** A registered hook that the core does not know is silently dead. */
function checkHookEvents(item, coreDir, registration) {
  const { registered, total, loaded } = registration;
  if (registered.size === 0) {
    if (total > loaded && total > 0)
      addNotChecked(item, "extensions failed to load, so their hook registrations could not be read");
    finish(item, total === 0 ? "no extensions registered" : "no hook events registered");
    return;
  }
  const { names, file } = readCoreEventNames(coreDir);
  if (!names || names.size === 0) {
    addProblem(item, `core event list not found (looked for ${path.join(coreDir, "src|dist", "core/extensions/types.d.ts")})`);
    return;
  }
  let valid = 0;
  for (const [event, owners] of [...registered].sort(([a], [b]) => a.localeCompare(b))) {
    if (names.has(event)) {
      valid++;
      continue;
    }
    const replacement = LEGACY_EVENTS[event];
    if (replacement) {
      // The same extension must also listen to the current event; otherwise the
      // legacy registration is the only hook and it never fires.
      const dead = [...owners].filter((owner) => !registered.get(replacement)?.has(owner));
      if (dead.length === 0) {
        valid++;
        continue;
      }
      addProblem(
        item,
        `${event} (registered by ${dead.join(", ")}) is a legacy alias of ${replacement}, and that extension does not register ${replacement} — the hook is dead`,
      );
      continue;
    }
    addProblem(
      item,
      `${event} (registered by ${[...owners].join(", ")}) is not in the core event list — a renamed upstream event silently disables this hook`,
    );
  }
  if (valid === registered.size)
    finish(item, `${valid} registered hook event name(s) are valid in ${path.basename(file)} (legacy aliases covered by the current event)`);
  else finish(item, `${valid}/${registered.size} registered hook event names are valid in ${path.basename(file)}`);
}

function hashFile(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** DFS in the same order build-core.mjs walks a source tree. */
function hashSourceTree(dir, packageName, hash) {
  let count = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw Error(`symlink in core source: ${file}`);
      if (entry.isDirectory()) {
        walk(file);
        continue;
      }
      if (!entry.isFile()) throw Error(`special file in core source: ${file}`);
      const data = fs.readFileSync(file);
      hash.update(`${packageName}/${path.relative(dir, file)}\0`).update(data);
      count++;
    }
  };
  walk(dir);
  return count;
}

export function coreSourceDigest(coreRoot) {
  const packages = fs
    .readdirSync(coreRoot)
    .filter((name) => exists(path.join(coreRoot, name, "package.json")))
    .sort();
  const hash = createHash("sha256");
  let files = 0;
  for (const name of packages) {
    const dir = path.join(coreRoot, name);
    hash.update(`${name}/package.json\0`).update(fs.readFileSync(path.join(dir, "package.json")));
    const source = path.join(dir, "src");
    if (exists(source)) files += hashSourceTree(source, name, hash);
  }
  return { digest: hash.digest("hex"), files, packages: packages.length };
}

function collectFiles(dir, rel = "", output = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const key = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) {
      output.set(key, "symlink");
      continue;
    }
    if (entry.isDirectory()) collectFiles(file, key, output);
    else if (entry.isFile()) output.set(key, hashFile(file));
  }
  return output;
}

/** dist must be the current build of src; the build stamp records what was built. */
function checkDistBuild(item, coreRoot) {
  const packages = fs
    .readdirSync(coreRoot)
    .filter((name) => exists(path.join(coreRoot, name, "package.json")));
  const withSource = packages.filter((name) => exists(path.join(coreRoot, name, "src")));
  const receiptPath = path.join(coreRoot, "build.json");
  const receipt = exists(receiptPath) ? readJson(receiptPath) : null;
  if (withSource.length === 0) {
    if (!receipt) {
      addNotChecked(item, "no core source and no build stamp; dist freshness cannot be compared");
      return finish(item, "not comparable");
    }
    let distFiles = 0;
    for (const name of packages) {
      const dist = path.join(coreRoot, name, "dist");
      if (exists(dist)) distFiles += collectFiles(dist).size;
    }
    if (receipt.files !== distFiles) {
      addProblem(item, `dist has ${distFiles} files but the build stamp records ${receipt.files} — run npm run build:core`);
      return finish(item, "dist does not match the build stamp");
    }
    return finish(item, "dist matches the build stamp (source not shipped)");
  }
  const differences = [];
  for (const name of withSource) {
    const src = path.join(coreRoot, name, "src");
    const dist = path.join(coreRoot, name, "dist");
    if (!exists(dist)) {
      differences.push(`${name}: dist is missing`);
      continue;
    }
    const source = collectFiles(src);
    const built = collectFiles(dist);
    for (const [file, hash] of source) {
      if (!built.has(file)) differences.push(`${name}/dist/${file} missing`);
      else if (built.get(file) !== hash) differences.push(`${name}/dist/${file} differs from src`);
    }
    for (const file of built.keys()) if (!source.has(file)) differences.push(`${name}/dist/${file} has no source`);
  }
  if (differences.length) {
    addProblem(
      item,
      `${differences.length} dist file(s) do not match src (${differences.slice(0, 3).join("; ")}${differences.length > 3 ? "; …" : ""}) — run npm run build:core`,
    );
    return finish(item, "dist is stale");
  }
  if (receipt) {
    try {
      const computed = coreSourceDigest(coreRoot);
      if (computed.digest !== receipt.sourceDigest)
        addProblem(item, "source changed after the build stamp was written — run npm run build:core");
      else if (computed.files !== receipt.files)
        addProblem(item, `source file count ${computed.files} differs from the build stamp ${receipt.files} — run npm run build:core`);
      else return finish(item, "src and dist match the recorded build");
    } catch (error) {
      addProblem(item, `cannot hash the core source: ${firstLine(error)}`);
      return finish(item, "source hash failed");
    }
  }
  return finish(item, differences.length ? "dist is stale" : "src and dist match (no build stamp)");
}

/** Node must satisfy the engines ranges the tree ships. */
function checkNodeEngines(item, coreDir, coreRoot, agentDir, version) {
  const files = [
    path.join(coreDir, "package.json"),
    path.join(agentDir, "package.json"),
    path.join(coreRoot, "..", "package.json"),
  ].filter(exists);
  let semver = null;
  try {
    semver = createRequire(path.join(coreDir, "package.json"))("semver");
  } catch {
    /* fall back below */
  }
  let checked = 0;
  for (const file of [...new Set(files)]) {
    let pkg;
    try {
      pkg = readJson(file);
    } catch {
      continue;
    }
    const range = pkg.engines?.node;
    if (!range) continue;
    checked++;
    let satisfies;
    if (semver?.satisfies) satisfies = semver.satisfies(version, range, { includePrerelease: true });
    else if (/^>=\s*\d+\.\d+\.\d+/.test(range)) {
      const min = range.match(/>=\s*(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
      const now = version.split(".").map(Number);
      satisfies = now[0] > min[0] || (now[0] === min[0] && (now[1] > min[1] || (now[1] === min[1] && now[2] >= min[2])));
    } else {
      addNotChecked(item, `cannot evaluate engines.node "${range}" in ${file} without semver`);
      continue;
    }
    if (!satisfies)
      addProblem(item, `Node ${version} does not satisfy ${path.relative(coreRoot, file) || file} engines.node "${range}"`);
  }
  if (checked === 0) addNotChecked(item, "no engines.node range declared");
  finish(item, checked ? `Node ${version} checked against ${checked} engines range(s)` : "no engines declared");
}

export async function runRuntimeCheck({ core, agentDir, nodeVersion } = {}) {
  const tree = resolveTree({ core, agentDir });
  const version = nodeVersion || process.versions.node;
  const items = [];
  const corePrompt = newItem("core-prompt", "core system prompt");
  await checkCorePrompt(corePrompt, tree.coreDir);
  items.push(corePrompt);

  const advisor = newItem("advisor-system", "advisor system prompt");
  await checkAdvisor(advisor, tree.coreDir, tree.agentDir);
  items.push(advisor);

  const extensions = newItem("extensions-load", "extension loading");
  const registration = await checkExtensions(extensions, tree.agentDir);
  items.push(extensions);

  const hooks = newItem("hook-events", "hook event names");
  checkHookEvents(hooks, tree.coreDir, registration);
  items.push(hooks);

  const dist = newItem("dist-build", "dist build");
  try {
    checkDistBuild(dist, tree.coreRoot);
  } catch (error) {
    addProblem(dist, `dist comparison failed: ${firstLine(error)}`);
    finish(dist, "dist comparison failed");
  }
  items.push(dist);

  const engines = newItem("node-engines", "Node engines");
  try {
    checkNodeEngines(engines, tree.coreDir, tree.coreRoot, tree.agentDir, version);
  } catch (error) {
    addProblem(engines, `engine check failed: ${firstLine(error)}`);
    finish(engines, "engine check failed");
  }
  items.push(engines);

  const problems = items.flatMap((item) => item.problems.map((detail) => ({ item: item.id, label: item.label, detail })));
  return { items, problems, coreDir: tree.coreDir, agentDir: tree.agentDir };
}

/**
 * Spawn the check in a child process with a hard limit. Used by verify-harness;
 * SIGKILL is deliberate because a stuck import can ignore a graceful signal.
 */
export function runRuntimeCheckChild({
  script,
  coreDir,
  agentDir,
  timeoutMs = RUNTIME_CHECK_TIMEOUT_MS,
  env = {},
} = {}) {
  return new Promise((resolve) => {
    const args = [script, "--json"];
    if (coreDir) args.push("--core", coreDir);
    if (agentDir) args.push("--agent-dir", agentDir);
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-1_000_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-200_000);
    });
    child.on("error", (error) =>
      finish({ timedOut: false, code: null, signal: null, error, stdout, stderr }),
    );
    child.on("close", (code, signal) =>
      finish({ timedOut: false, code, signal, error: null, stdout, stderr }),
    );
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ timedOut: true, code: null, signal: "SIGKILL", error: null, stdout, stderr });
    }, timeoutMs);
  });
}

function parseArgs(argv) {
  const options = { json: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--core") options.core = argv[++index];
    else if (arg === "--agent-dir") options.agentDir = argv[++index];
    else if (arg === "--node-version") options.nodeVersion = argv[++index];
    else if (arg === "--timeout-ms") options.timeoutMs = Number(argv[++index]);
    else throw Error(`Unknown runtime-check option: ${arg}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const limit = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : RUNTIME_CHECK_TIMEOUT_MS;
  let done = false;
  // A stuck async import keeps the event loop alive; this timer is the in-process
  // guard. A synchronous endless loop cannot be interrupted here — the parent's
  // SIGKILL after 30 s is the outer guard.
  const watchdog = setTimeout(() => {
    if (done) return;
    done = true;
    const item = newItem("runtime", "runtime check");
    addProblem(item, `time limit exceeded (${limit} ms)`);
    finish(item, "time limit exceeded");
    const report = { items: [item], problems: [{ item: "runtime", label: item.label, detail: item.problems[0] }] };
    process.stdout.write(JSON.stringify(report) + "\n");
    process.exit(3);
  }, limit);
  try {
    const report = await runRuntimeCheck(options);
    if (done) return;
    done = true;
    clearTimeout(watchdog);
    process.stdout.write(JSON.stringify(report) + "\n");
    process.exitCode = report.problems.length ? 2 : 0;
  } catch (error) {
    if (done) return;
    done = true;
    clearTimeout(watchdog);
    const item = newItem("runtime", "runtime check");
    addProblem(item, firstLine(error));
    finish(item, "runtime check failed");
    process.stdout.write(JSON.stringify({ items: [item], problems: [{ item: "runtime", label: item.label, detail: item.problems[0] }] }) + "\n");
    process.exitCode = 2;
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
