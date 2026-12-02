#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { SessionStore } from '../desktop/session-store.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const rendererErrors = new Set();
const timeout = new Error('Overall timeout after 60 seconds.');
let scratch, dataDir, electron, timer, result, failure;
let check = 'arguments';

const recordConsole = message => {
  if (message.type() === 'error') rendererErrors.add(`console: ${message.text()}`);
};
const recordPageError = error => rendererErrors.add(`uncaught: ${error.message}`);

function collectEarlyErrors() {
  // Electron records these before navigation, including errors before Playwright attaches.
  if (!dataDir) return;
  for (const file of ['diagnostics.log.1', 'diagnostics.log']) {
    let log;
    try { log = fs.readFileSync(path.join(dataDir, file), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const line of log.split('\n')) {
      const [, kind, detail] = line.split('\t');
      if (['renderer-error', 'preload-error', 'render-process-gone', 'did-fail-load'].includes(kind)) rendererErrors.add(`${kind}: ${detail}`);
    }
  }
}

async function probe() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--screenshot' || !args[1].trim() || args[1].startsWith('--'))) {
    throw new Error('Usage: node scripts/desktop-boot-probe.mjs [--screenshot <file>]');
  }
  const screenshot = args[1];

  check = 'isolated workspace';
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-desktop-boot-'));
  dataDir = path.join(scratch, 'desktop');
  const agentDir = path.join(scratch, 'agent'), home = path.join(scratch, 'home'), project = path.join(scratch, 'project');
  for (const directory of [path.join(agentDir, 'extensions'), home, project]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ packages: [], skills: [] }));
  const store = new SessionStore(dataDir);
  store.activate(store.create(store.addProject(project).id).id);

  // Keep OS/display variables but do not pass the caller's provider credentials or home.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|DISPLAY|XAUTHORITY|LANG|LC_.*|LD_LIBRARY_PATH)$/i.test(key)));
  Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1',
    YUNUSPI_DESKTOP_DATA: dataDir, YUNUSPI_NODE_BINARY: process.execPath });

  check = 'main window and title';
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  electron = await _electron.launch({ args: ['--disable-background-networking', path.join(repo, 'desktop/main.mjs')], env, timeout: 30_000 });
  const page = await electron.firstWindow();
  page.on('pageerror', recordPageError);
  page.on('console', recordConsole);
  page.on('crash', () => rendererErrors.add('Renderer crashed.'));
  const window = await electron.browserWindow(page);
  const title = await window.evaluate(async native => {
    if (!native.isVisible()) await new Promise(resolve => native.once('show', resolve));
    return native.getTitle();
  });
  assert.ok(title.trim(), 'Main window title is empty.');

  check = 'renderer ready and dock message box';
  await page.waitForSelector('#welcome h1');
  const bootMs = elapsed();
  await page.waitForFunction(() => {
    const prompt = document.getElementById('prompt');
    return prompt instanceof HTMLTextAreaElement && !prompt.matches(':disabled');
  });
  const readyMs = elapsed();

  check = 'workspace snapshot';
  const snapshot = await page.evaluate(() => window.yunuspi.snapshot());
  assert.ok(snapshot && Array.isArray(snapshot.projects) && Array.isArray(snapshot.sessions), 'Snapshot must contain projects and sessions arrays.');
  assert.ok(Array.isArray(snapshot.runtime) && snapshot.runtime.length === 0, 'Boot must not start a worker.');

  check = 'stylesheets';
  await page.waitForLoadState('load');
  const styles = await page.evaluate(() => {
    const sheets = [...document.styleSheets];
    const links = [...document.querySelectorAll('link[rel~=stylesheet]')];
    return { count: links.length, failed: links.filter(link => !sheets.some(sheet => {
      try { return sheet.ownerNode === link && sheet.cssRules.length > 0; }
      catch { return false; }
    })).map(link => link.getAttribute('href')) };
  });
  assert.ok(styles.count, 'Document has no stylesheet links.');
  assert.equal(styles.failed.length, 0, `Stylesheet links without loaded rules: ${styles.failed.join(', ')}`);

  if (screenshot) {
    check = 'screenshot';
    await page.screenshot({ path: screenshot, type: 'png' });
  }

  check = 'renderer errors';
  (await page.pageErrors()).forEach(recordPageError);
  (await page.consoleMessages()).forEach(recordConsole);
  collectEarlyErrors();
  assert.equal(rendererErrors.size, 0, 'Renderer logged errors during boot.');
  return { bootMs, readyMs, platform: process.platform, title, checks: 5 };
}

const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(timeout), 60_000); });
try {
  result = await Promise.race([probe(), deadline]);
} catch (error) {
  failure = `${check}: ${error.message}`;
} finally {
  try {
    if (electron) await Promise.race([electron.close(), deadline]);
  } catch (error) {
    // Node implements this forced termination on Windows as well as Unix.
    electron.process().kill('SIGKILL');
    failure = [failure, `close Electron: ${error.message}`].filter(Boolean).join('\n');
  }
  try {
    if (failure) collectEarlyErrors();
  } catch (error) {
    failure += `\nread renderer diagnostics: ${error.message}`;
  } finally {
    try { if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    catch (error) { failure = [failure, `remove scratch folder: ${error.message}`].filter(Boolean).join('\n'); }
    clearTimeout(timer);
  }
}

if (failure) {
  fs.writeSync(2, `Desktop boot probe failed (${failure})\nRenderer errors: ${[...rendererErrors].join('\n') || '(none)'}\n`);
  process.exit(1);
}
console.log(JSON.stringify(result));
