// The desktop approval is cached per session. A confirmation that resolves after the
// session was reset must not release the calls that were already waiting on it.
// No desktop, provider or network is touched: the harness hooks run against a fake dialog.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const template = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agent = [path.join(template, "agent"), path.resolve(template, "..")].find(
  (p) => fs.existsSync(path.join(p, "extensions/filesystem-safety.ts")),
);
const url = (file) => pathToFileURL(path.join(agent, "extensions", file)).href;
async function load(file, replacements = []) {
  let source = fs.readFileSync(path.join(agent, "extensions", file), "utf8");
  for (const [from, to] of replacements) source = source.replace(from, to);
  source = source.replace(/from "(\.\/?[^"\n]+)"/g, (_, ref) => `from ${JSON.stringify(new URL(ref, url(file)).href)}`);
  return import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64"));
}
const safety = await load("filesystem-safety.ts", [
  [/import \{\s*getAgentDir,[\s\S]*?from "@yunuspi\/coding-agent";/, `const getAgentDir=()=>${JSON.stringify(agent)};`],
]);

/** A fresh extension instance with a dialog the test answers by hand. */
function harness() {
  const hooks = new Map();
  safety.default({ on: (name, fn) => hooks.set(name, [...(hooks.get(name) ?? []), fn]), appendEntry() {} });
  const dialogs = [];
  const ctx = {
    cwd: process.cwd(), hasUI: true,
    ui: { notify() {}, confirm: () => new Promise((resolve) => dialogs.push(resolve)) },
  };
  const click = (context = ctx) => (async () => {
    for (const hook of hooks.get("tool_call")) {
      const result = await hook({ toolName: "computer_use", input: { action: "click" } }, context);
      if (result?.block) return result;
    }
  })();
  const fire = (name) => Promise.all((hooks.get(name) ?? []).map((hook) => hook({}, ctx)));
  return { ctx, dialogs, click, fire };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("one approval covers parallel calls and later ones", { timeout: 5000 }, async () => {
  const { dialogs, click } = harness();
  const first = click(), second = click();
  await tick();
  assert.equal(dialogs.length, 1, "parallel calls share one dialog");
  dialogs[0](true);
  assert.equal(await first, undefined);
  assert.equal(await second, undefined);
  assert.equal(await click(), undefined, "approved for the rest of the session");
  assert.equal(dialogs.length, 1);
});

test("a call waiting when the session resets is not released by the late approval", { timeout: 5000 }, async () => {
  const { dialogs, click, fire } = harness();
  const waiting = click();
  await tick();
  await fire("session_start");
  dialogs[0](true);
  const result = await waiting;
  assert.equal(result?.block, true);
  assert.match(result.reason, /declined desktop access/);
  const fresh = click();
  await tick();
  assert.equal(dialogs.length, 2, "a call after the reset asks again");
  dialogs[1](true);
  assert.equal(await fresh, undefined);
});

test("a refusal that arrives after a reset does not erase the new session approval", { timeout: 5000 }, async () => {
  const { dialogs, click, fire } = harness();
  const stale = click();
  await tick();
  await fire("session_shutdown");
  const current = click();
  await tick();
  assert.equal(dialogs.length, 2);
  dialogs[0](false);
  assert.equal((await stale)?.block, true);
  dialogs[1](true);
  assert.equal(await current, undefined);
  assert.equal(await click(), undefined, "the current approval is still cached");
  assert.equal(dialogs.length, 2, "no third dialog");
});

test("a call aborted while the dialog is open stays blocked after the approval", { timeout: 5000 }, async () => {
  const { ctx, dialogs, click } = harness();
  const controller = new AbortController();
  const aborting = click({ ...ctx, signal: controller.signal });
  await tick();
  controller.abort();
  dialogs[0](true);
  assert.equal((await aborting)?.block, true);
});
