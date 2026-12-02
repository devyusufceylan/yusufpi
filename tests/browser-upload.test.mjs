import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveUploadPaths } from "../agent/scripts/browser-session-runner.mjs";
import { registerBrowserSession } from "../agent/extensions/lib/browser-session.ts";

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "pi-upload-test-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const cwd = path.join(parent, "work");
  const temp = path.join(parent, "temp");
  await fs.mkdir(cwd);
  await fs.mkdir(temp);
  return { parent, cwd, temp, roots: [cwd, temp] };
}

function rejectsFile(promise, file, reason) {
  return assert.rejects(promise, error => {
    assert.ok(error.message.includes(JSON.stringify(file)), error.message);
    assert.match(error.message, reason);
    return true;
  });
}

test("resolves an absolute temp file and a workspace-relative file", async t => {
  const { cwd, temp, roots } = await fixture(t);
  const tempFile = path.join(temp, "attachment.txt");
  const workFile = path.join(cwd, "report.txt");
  await fs.writeFile(tempFile, "attachment");
  await fs.writeFile(workFile, "report");
  assert.deepEqual(await resolveUploadPaths([tempFile, "report.txt"], roots), [
    await fs.realpath(tempFile), await fs.realpath(workFile),
  ]);
});

test("refuses a file outside both roots and a symlink to it", async t => {
  const { parent, cwd, roots } = await fixture(t);
  const outside = path.join(parent, "outside.txt");
  const link = path.join(cwd, "attachment.txt");
  await fs.writeFile(outside, "outside");
  await fs.symlink(outside, link);
  await rejectsFile(resolveUploadPaths([outside], roots), outside, /outside the session's working directory and temp folder/);
  await rejectsFile(resolveUploadPaths([link], roots), link, /outside the session's working directory and temp folder/);
});

test("refuses directories, missing files, and files larger than 50 MB", async t => {
  const { cwd, roots } = await fixture(t);
  const missing = path.join(cwd, "missing.txt");
  const large = path.join(cwd, "large.bin");
  await fs.writeFile(large, "");
  await fs.truncate(large, 51 * 1024 * 1024);
  await rejectsFile(resolveUploadPaths([cwd], roots), cwd, /not a regular file/);
  await rejectsFile(resolveUploadPaths([missing], roots), missing, /no such file/);
  await rejectsFile(resolveUploadPaths([large], roots), large, /larger than 52428800 bytes/);
});

test("refuses invalid file counts, non-string entries, and paths over 1024 characters", async () => {
  const longPath = "a".repeat(1025);
  for (const files of [undefined, [], Array(6).fill("report.txt")]) {
    await assert.rejects(resolveUploadPaths(files, []), /requires 1–5 local file paths/);
  }
  await assert.rejects(resolveUploadPaths([42], []), /file 1 must be a path string/);
  await rejectsFile(resolveUploadPaths([longPath], []), longPath, /1024 characters/);
});

test("browser_session attaches files directly and in a batch through a label", { timeout: 90000 }, async t => {
  const { cwd, temp } = await fixture(t);
  const tempFile = path.join(temp, "temporary.txt");
  await fs.writeFile(path.join(cwd, "input.html"), '<!doctype html><label for=attachment>Attachment</label><input id=attachment type=file><button>Continue</button>');
  await fs.writeFile(path.join(cwd, "workspace.txt"), "workspace");
  await fs.writeFile(tempFile, "temporary");
  let tool;
  const hooks = {};
  registerBrowserSession({ registerTool: value => tool = value, on: (name, fn) => hooks[name] = fn });
  let session;
  const call = p => tool.execute("fixture", { session, ...p }, undefined, undefined, { cwd });
  const assertOk = result => assert.equal(result.details.ok, true, JSON.stringify(result.details));
  const verifyFile = name => ({ action: "verify", kind: "function", script: `return document.querySelector('#attachment').files[0]?.name === ${JSON.stringify(name)}` });
  try {
    let opened;
    try { opened = await call({ action: "open", url: "input.html" }); }
    catch (error) {
      if (process.env.PI_BROWSER_REQUIRE === "1") throw error;
      t.skip("Chromium unavailable; set PI_BROWSER_REQUIRE=1 to require it");
      return;
    }
    assertOk(opened);
    session = opened.details.session;
    const wrongTarget = await call({ action: "upload", selector: "button", files: [tempFile] });
    assert.equal(wrongTarget.isError, true);
    assert.match(wrongTarget.details.failure.reason, /file input itself or its label/);
    assertOk(await call({ action: "upload", selector: "#attachment", files: ["workspace.txt"] }));
    assert.equal((await call(verifyFile("workspace.txt"))).details.verification.matches, true);
    const batch = await call({ action: "batch", steps: [
      { action: "upload", selector: "label", files: [tempFile] },
      verifyFile("temporary.txt"),
    ] });
    assertOk(batch);
    assert.equal(batch.details.batch.stepResults[1].matches, true);
  } finally {
    await hooks.session_shutdown();
  }
});
