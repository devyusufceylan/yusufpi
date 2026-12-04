import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { shellInvocation } from "../agent/extensions/pi-background-tasks/src/core/common.ts";
import { forceWindowsProcessTree } from "../agent/extensions/pi-background-tasks/src/core/windows-taskkill.ts";
import { handleManagementAction } from "../agent/extensions/pi-subagents/src/agents/agent-management.ts";
import { createOwnedProcessTreeController } from "../agent/extensions/pi-subagents/src/runs/background/owned-process-tree.ts";
import { guardedVerifyShell } from "../agent/extensions/pi-subagents/src/runs/shared/acceptance.ts";
import { externalCliSpawners } from "../agent/extensions/pi-subagents/src/runs/shared/external-cli-preflight.ts";
import { resolvePluginPath } from "../agent/extensions/pi-subagents/src/runs/shared/mcp-config-sources.ts";
import { whereLine } from "../agent/extensions/session-facts.ts";

const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
const gitBash = () => ({ shell: bash, args: ["-c"] });

test("Windows acceptance and host commands pass Bash argv through the guard", () => {
  const command = "printf '%s' 'a & b'";
  const invocation = guardedVerifyShell(command, os.tmpdir(), "win32", gitBash);
  assert.equal(invocation.command, bash);
  assert.deepEqual(invocation.args, ["-c", command]);
  assert.equal(invocation.shell, false);
});

test("Windows background commands default to the resolved Bash and honor explicit cmd", () => {
  const command = "printf '%s' hi";
  const result = shellInvocation(command, "win32", {}, gitBash);
  assert.equal(result.shell, bash);
  assert.deepEqual(result.args, ["-c", command]);
  const explicit = shellInvocation(command, "win32", { PI_BG_SHELL: "cmd", ComSpec: "C:\\Windows\\cmd.exe" }, () => assert.fail("must not resolve Bash"));
  assert.equal(explicit.shell, "C:\\Windows\\cmd.exe");
  assert.equal(explicit.dialect, "cmd");
});

test("Windows external CLI uses the existing shim-aware spawners", () => {
  assert.equal(externalCliSpawners("linux").spawn, spawn);
  assert.equal(externalCliSpawners("linux").spawnSync, spawnSync);
  const windows = externalCliSpawners("win32");
  assert.notEqual(windows.spawn, spawn);
  assert.equal(windows.spawnSync, windows.spawn.sync);
});

test("owned Windows trees are observed only after a successful taskkill", async () => {
  let calls = 0;
  const tree = createOwnedProcessTreeController(123, { platform: "win32", taskkill: async (pid) => {
    calls++;
    assert.equal(pid, 123);
  } });
  assert.equal((await tree.finishAfterWriterClose()).state, "unknown");
  assert.equal(calls, 0);
  const result = await tree.terminate();
  assert.equal((await tree.finishAfterWriterClose()), result);
  assert.equal(result.state, "observed");
  assert.equal(result.mechanism, "windows-taskkill");
  assert.equal(calls, 1);
  const failing = createOwnedProcessTreeController(123, { platform: "win32", taskkill: async () => { throw new Error("access denied"); } });
  assert.deepEqual(await failing.terminate(), { state: "unknown", reason: "signal-failed", diagnostic: "access denied" });
});

test("taskkill uses System32, requests the whole tree, and retains nonzero failures", async () => {
  await assert.rejects(forceWindowsProcessTree(123, { env: { SystemRoot: "C:\\Windows" }, spawn(exe, args, options) {
    assert.equal(exe, "C:\\Windows\\System32\\taskkill.exe");
    assert.deepEqual(args, ["/PID", "123", "/T", "/F"]);
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => { child.stderr.emit("data", "access denied"); child.emit("close", 1, null); });
    return child;
  } }), /access denied/);
});

test("renderer entry point reads parameters larger than the Windows argv limit from stdin", () => {
  const script = fileURLToPath(new URL("../agent/scripts/render-capture.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [script, "unused.png"], {
    input: `"${"x".repeat(40_000)}" trailing`,
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.match(child.stderr, /after JSON at position 40003/);
});

test("MCP plugin paths accept a backslash after tilde", () => {
  const home = os.homedir();
  assert.equal(resolvePluginPath("~", os.tmpdir()), home);
  assert.equal(resolvePluginPath("~/plugin", os.tmpdir()), path.join(home, "plugin"));
  assert.equal(resolvePluginPath("~\\plugin", os.tmpdir()), path.join(home, "plugin"));
});

test("Windows device names cannot become agent files", () => {
  for (const name of ["CoN", "PRN", "aux", "nul", "com9", "lpt1"]) {
    const result = handleManagementAction("create", { config: { name, description: "fixture" } }, { cwd: os.tmpdir() });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /reserved Windows device name/i);
  }
});

test("session location abbreviates only paths under the home directory", () => {
  const home = path.join(os.tmpdir(), "profile");
  assert.match(whereLine(path.join(home, "nested", "repo"), home), /^Where: ~\/nested\/repo /);
  assert.doesNotMatch(whereLine(`${home}-other`, home), /^Where: ~/);
});
