import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createJiti } from 'jiti';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { workerCommand, installedLauncher } from '../desktop/launch.mjs';
import { AgentWorker } from '../desktop/agent-worker.mjs';

const root = path.resolve(import.meta.dirname, '..');
const url = relative => pathToFileURL(path.join(root, relative)).href;
const guardUrl = url('agent/extensions/lib/self-mutation-guard.ts');
const { windowsHarnessReference } = await import(guardUrl);
const { getPiSpawnCommand } = await import(url('agent/extensions/pi-subagents/src/runs/shared/pi-spawn.ts'));
const { unsafeCoordinationFile } = await import(url('agent/extensions/lib/sibling-state.ts'));
const { isolatedBrowserEnvironment, stopBrowserTree } = await import(url('agent/extensions/lib/browser-session.ts'));
const { windowsFact, sessionFactsText } = await import(url('agent/extensions/session-facts.ts'));

const HOME = 'C:\\Users\\user';
const AGENT = `${HOME}\\.pi\\agent`;
const ROOTS = [AGENT, `${HOME}\\.pi`, `${HOME}\\.agents\\skills`];
const refers = (args, cwd = `${HOME}\\project`, command = 'cmd.exe') =>
  windowsHarnessReference({ command, args, cwd, roots: ROOTS, home: HOME, agent: AGENT });

test('a Windows command naming the harness folder is refused in every spelling', () => {
  for (const text of [
    `type ${AGENT}\\auth.json`,
    'type C:/Users/user/.pi/agent/auth.json',
    'type c:\\users\\user\\.PI\\Agent\\auth.json',
    'type C:\\Users\\user\\\\.pi\\\\agent',
    'type \\\\?\\C:\\Users\\user\\.pi\\agent\\auth.json',
    'type %USERPROFILE%\\.pi\\agent\\auth.json',
    'type %userprofile%/.pi/agent',
    'type %HOMEDRIVE%%HOMEPATH%\\.pi\\agent',
    'Get-Content $env:USERPROFILE\\.pi\\agent\\auth.json',
    'Get-Content ${env:USERPROFILE}\\.pi\\agent',
    'Remove-Item -Recurse "~/.pi/agent"',
    'cat ~/.pi/agent/auth.json',
    'cat $HOME/.pi/agent/auth.json',
    'cat ${HOME}/.pi/agent/auth.json',
    'copy x C:\\Users\\user\\project\\..\\.pi\\agent\\x',
    'type ..\\.pi\\agent\\auth.json',
    'type --file=..\\.pi\\agent\\auth.json',
    'del C:\\Users\\user\\.agents\\skills\\x\\SKILL.md',
  ]) assert.equal(refers(['/c', text]), true, text);
});

test('a Windows command that does not name the harness folder is allowed', () => {
  for (const text of [
    'git status',
    `dir ${HOME}\\project`,
    `type ${HOME}\\project\\.pi\\notes.txt`,
    'type C:\\Users\\user\\.pi-other\\agent-old',
    'type C:\\Users\\user\\.pis',
    'echo %USERPROFILE%\\Documents',
    'cat ~/notes.txt',
    'cd ..',
  ]) assert.equal(refers(['/c', text]), false, text);
});

test('the program and the working directory count as naming the harness folder', () => {
  assert.equal(refers([], `${HOME}\\project`, `${AGENT}\\bin\\yunuspi.cmd`), true);
  assert.equal(refers(['/c', 'dir'], AGENT.toUpperCase()), true);
  assert.equal(refers(['/c', 'dir'], `${AGENT}\\skills`.replace(/\\/g, '/')), true);
  assert.equal(refers(['/c', 'dir'], `${HOME}\\project`), false);
});

function inGuard(cwd, code, extra = {}) {
  const env = { ...process.env, ...extra };
  for (const name of ['PI_HARNESS_MUTATION_DENIED', 'PI_SUBAGENT_CHILD', 'NODE_TEST_CONTEXT']) delete env[name];
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e',
    `const g=await import(${JSON.stringify(guardUrl)});${code}`], { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('guardedCommand on win32 passes a harmless command through and refuses a harness path', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'yp-win-guard-'));
  try {
    const agent = path.join(root, 'agent');
    const run = (command, args, options = {}) => `
      try { console.log(JSON.stringify({ ok: g.guardedCommand(${JSON.stringify(command)}, ${JSON.stringify(args)}, ${JSON.stringify({ platform: 'win32', ...options })}) })); }
      catch (error) { console.log(JSON.stringify({ error: error.message })); }`;
    assert.deepEqual(inGuard(project, run('git', ['status', '-s'])), { ok: { command: 'git', args: ['status', '-s'] } });
    const refusal = 'This command names the YunusPi harness folder. On Windows commands run without the Linux sandbox, so the harness folder is off limits. No command was started.';
    assert.deepEqual(inGuard(project, run('cat', [path.join(agent, 'settings.json')])), { error: refusal });
    assert.deepEqual(inGuard(project, run('cat', [path.join(agent, 'settings.json').toUpperCase()])), { error: refusal });
    assert.deepEqual(inGuard(project, run('git', ['status'], { cwd: agent })), { error: refusal });
    assert.deepEqual(inGuard(project, run(path.join(agent, 'bin', 'yunuspi'), [])), { error: refusal });
    // The maintenance override is the launch directory: inside the harness the command is not wrapped or refused.
    assert.deepEqual(inGuard(root, run('cat', [path.join(agent, 'settings.json')])), { ok: { command: 'cat', args: [path.join(agent, 'settings.json')] } });
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('guardedCommand on Linux still wraps in bubblewrap and other platforms still throw', { skip: process.platform !== 'linux' }, () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'yp-win-guard-'));
  try {
    const wrapped = inGuard(project, `
      const out = g.guardedCommand('echo', ['hi'], { gpu: true });
      console.log(JSON.stringify({ out, root: g.HARNESS_ROOT, agent: g.AGENT_ROOT, protect: g.PROTECTED_MUTATION_ROOTS }));`);
    assert.deepEqual(wrapped.out, {
      command: '/usr/bin/python3',
      args: ['-I', path.join(wrapped.agent, 'scripts/harness-readonly-exec.py'), wrapped.root,
        ...wrapped.protect.filter(item => item !== wrapped.root).flatMap(item => ['--protect', item]),
        '--gpu', '--', 'echo', 'hi'],
    });
    const other = inGuard(project, `
      try { g.guardedCommand('echo', [], { platform: 'freebsd' }); console.log('{}'); }
      catch (error) { console.log(JSON.stringify({ error: error.message })); }`);
    assert.match(other.error, /requires Linux bubblewrap/);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('the session facts carry the Windows note on Windows only', () => {
  const note = `Windows: commands run without the Linux sandbox. Never change files under ${AGENT}.`;
  assert.equal(windowsFact('win32', AGENT), note);
  assert.equal(windowsFact('linux', AGENT), undefined);
  assert.equal(windowsFact('darwin', AGENT), undefined);
  const base = { now: new Date('2026-12-02T10:00:00Z'), zone: 'UTC' };
  assert.equal(sessionFactsText({ ...base, platformNote: undefined }), sessionFactsText(base));
  assert.ok(sessionFactsText({ ...base, platformNote: note }).split('\n').includes(note));
});

test('a coordination file is checked for ownership everywhere and for 0600 modes off Windows', () => {
  const file = (mode, uid = 1000) => ({ isFile: () => true, mode, uid });
  assert.equal(unsafeCoordinationFile(file(0o100600), 'linux', 1000), false);
  assert.equal(unsafeCoordinationFile(file(0o100644), 'linux', 1000), true);
  assert.equal(unsafeCoordinationFile(file(0o100600, 1), 'linux', 1000), true);
  assert.equal(unsafeCoordinationFile({ isFile: () => false, mode: 0o40700, uid: 1000 }, 'linux', 1000), true);
  assert.equal(unsafeCoordinationFile(file(0o100666, 0), 'win32', 1000), false);
  assert.equal(unsafeCoordinationFile({ isFile: () => false, mode: 0o40666, uid: 0 }, 'win32', 1000), true);
});

test('a subagent starts the Windows launcher through node, never a .cmd directly', () => {
  const launcher = `${AGENT}\\bin\\yunuspi.cmd`;
  const spawn = (env, platform = 'win32') => getPiSpawnCommand(['--mode', 'json'], { platform, execPath: 'C:\\node\\node.exe', env: { PI_SUBAGENT_PI_BINARY: launcher, ...env } });
  assert.deepEqual(spawn({}), {
    command: 'C:\\node\\node.exe',
    args: [`${AGENT}\\scripts\\pi-launch.mjs`, `${AGENT}\\runtime\\core\\coding-agent\\dist\\cli.js`, '--mode', 'json'],
  });
  assert.deepEqual(spawn({ YUNUSPI_CORE_ROOT: 'D:\\core' }).args.slice(0, 2), [`${AGENT}\\scripts\\pi-launch.mjs`, 'D:\\core\\dist\\cli.js']);
  assert.deepEqual(spawn({ PI_SUBAGENT_PI_BINARY: launcher.replace('.cmd', '.BAT') }).command, 'C:\\node\\node.exe');
  // Other binaries and other platforms are started as before.
  assert.deepEqual(spawn({ PI_SUBAGENT_PI_BINARY: 'C:\\tools\\yunuspi.exe' }), { command: 'C:\\tools\\yunuspi.exe', args: ['--mode', 'json'] });
  assert.deepEqual(spawn({ PI_SUBAGENT_PI_BINARY: 'C:\\x\\cli.js' }), { command: 'C:\\node\\node.exe', args: ['C:\\x\\cli.js', '--mode', 'json'] });
  assert.deepEqual(spawn({ PI_SUBAGENT_PI_BINARY: '/opt/pi/agent/bin/yunuspi' }, 'linux'), { command: '/opt/pi/agent/bin/yunuspi', args: ['--mode', 'json'] });
  assert.deepEqual(spawn({}, 'linux'), { command: launcher, args: ['--mode', 'json'] });
});

test('the desktop starts a worker through pi-launch.mjs on Windows and through bash elsewhere', () => {
  const args = ['C:\\core\\dist\\rpc-entry.js', '--session-id', 'a'];
  const present = () => true, absent = () => false;
  assert.deepEqual(workerCommand({ agentDir: AGENT, node: 'node', args, platform: 'win32', exists: present }),
    { command: 'node', args: [`${AGENT}\\scripts\\pi-launch.mjs`, ...args] });
  assert.deepEqual(workerCommand({ agentDir: AGENT, node: 'node', args, platform: 'win32', exists: absent }), { command: 'node', args });
  const posix = '/opt/pi/agent';
  assert.deepEqual(workerCommand({ agentDir: posix, node: '/usr/bin/node', args, platform: 'linux', exists: present }),
    { command: '/bin/bash', args: [`${posix}/scripts/pi-launch.sh`, '/usr/bin/node', ...args] });
  assert.deepEqual(workerCommand({ agentDir: posix, node: '/usr/bin/node', args, platform: 'linux', exists: absent }), { command: '/usr/bin/node', args });
  assert.equal(installedLauncher(AGENT, 'win32'), `${AGENT}\\bin\\yunuspi.cmd`);
  assert.equal(installedLauncher(posix, 'linux'), `${posix}/bin/yunuspi`);
});

test('the isolated browser keeps its Windows binaries and moves home and temp into the private folder', () => {
  const dir = 'C:\\Temp\\pi-browser-x';
  const source = { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', LOCALAPPDATA: `${HOME}\\AppData\\Local`, ProgramFiles: 'C:\\Program Files',
    USERPROFILE: HOME, NODE_OPTIONS: '--trace-warnings', GITHUB_TOKEN: 'secret', PI_RENDER_BROWSER_CHANNEL: 'chromium' };
  const env = isolatedBrowserEnvironment(dir, false, source, 'win32');
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, `${HOME}\\AppData\\Local\\ms-playwright`);
  assert.equal(env.Path, 'C:\\Windows');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.ProgramFiles, 'C:\\Program Files');
  assert.equal(env.PI_RENDER_BROWSER_CHANNEL, 'chromium');
  for (const name of ['USERPROFILE', 'HOME', 'TEMP', 'TMP', 'TMPDIR']) assert.equal(env[name], dir, name);
  assert.equal(env.APPDATA, `${dir}\\AppData\\Roaming`);
  for (const name of ['NODE_OPTIONS', 'GITHUB_TOKEN']) assert.ok(!(name in env), name);
  // A copied environment keeps the original spelling of its names.
  assert.equal(isolatedBrowserEnvironment(dir, false, { PATH: 'C:\\x', localappdata: 'D:\\L' }, 'win32').PLAYWRIGHT_BROWSERS_PATH, 'D:\\L\\ms-playwright');
  assert.equal(isolatedBrowserEnvironment(dir, false, { ...source, PLAYWRIGHT_BROWSERS_PATH: '0' }, 'win32').PLAYWRIGHT_BROWSERS_PATH, '0');
});

test('a Windows browser runner is stopped with its whole process tree', () => {
  const calls = [];
  const run = (...call) => { calls.push(call); return {}; };
  stopBrowserTree(4242, 'SIGTERM', 'win32', run);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'taskkill');
  assert.deepEqual(calls[0][1], ['/pid', '4242', '/T', '/F']);
  stopBrowserTree(undefined, 'SIGKILL', 'win32', run);
  assert.equal(calls.length, 1);
});

test('sandbox_run on Windows points to WSL2', async () => {
  const { default: register } = await createJiti(import.meta.dirname).import('../agent/extensions/sandbox.ts');
  const tools = [];
  const pi = new Proxy({ registerTool: tool => tools.push(tool), events: { on: () => () => {}, emit() {} } }, { get: (target, name) => target[name] ?? (() => {}) });
  register(pi);
  const tool = tools.find(item => item.name === 'sandbox_run');
  assert.ok(tool);
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const result = await tool.execute('id', { command: 'echo hi' }, undefined, undefined, { cwd: root });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).error, 'sandbox_run needs Linux. On Windows use WSL2 for the isolated runtime.');
  } finally { Object.defineProperty(process, 'platform', original); }
});

test('a background task starts the Windows launcher through node, never a .cmd directly', async () => {
  const { resolvePiLaunch, piLaunchArgv } = await createJiti(import.meta.dirname).import('../agent/extensions/pi-background-tasks/src/core/pi-launch.ts');
  const launcher = `${AGENT}\\bin\\yunuspi.cmd`;
  const launch = (env, platform = 'win32') => resolvePiLaunch({ platform, execPath: 'C:\\node\\node.exe', env: { PI_SUBAGENT_PI_BINARY: launcher, ...env } });
  assert.deepEqual(piLaunchArgv(launch({}), ['--mode', 'json']), [`${AGENT}\\scripts\\pi-launch.mjs`, `${AGENT}\\runtime\\core\\coding-agent\\dist\\cli.js`, '--mode', 'json']);
  assert.equal(launch({}).executable, 'C:\\node\\node.exe');
  assert.equal(launch({ YUNUSPI_CORE_ROOT: 'D:\\core' }).argvPrefix[1], 'D:\\core\\dist\\cli.js');
  assert.deepEqual(launch({}, 'linux'), { executable: launcher, argvPrefix: [], kind: 'path' });
  assert.deepEqual(launch({ PI_SUBAGENT_PI_BINARY: 'C:\\tools\\yunuspi.exe' }), { executable: 'C:\\tools\\yunuspi.exe', argvPrefix: [], kind: 'path' });
});

test('a desktop worker is stopped with taskkill on its whole tree on Windows and with signals elsewhere', () => {
  const worker = platform => {
    const calls = [], killed = [];
    const child = Object.assign(new EventEmitter(), { pid: 777, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: signal => killed.push(signal ?? 'default') });
    const spawnProcess = (...call) => { calls.push(call); return calls.length === 1 ? child : Object.assign(new EventEmitter(), { unref() {} }); };
    const instance = new AgentWorker({ command: 'fixture', args: [], spawnProcess, platform });
    return { instance, calls, killed, child };
  };
  const win = worker('win32');
  const systemRoot = process.env.SystemRoot;
  process.env.SystemRoot = 'C:\\Windows';
  try {
    win.instance.terminate('SIGTERM');
    win.instance.terminate('SIGKILL');
  } finally {
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
  }
  const taskkill = ['C:\\Windows\\System32\\taskkill.exe', ['/PID', '777', '/T', '/F']];
  assert.deepEqual(win.calls.slice(1).map(call => [call[0], call[1]]), [taskkill, taskkill]);
  assert.deepEqual(win.killed, []);
  const posix = worker('linux');
  // The group signal is recorded, never sent: pid 777 stands for the fake child only.
  const signals = [], original = process.kill;
  process.kill = (pid, signal) => { signals.push([pid, signal]); return true; };
  try {
    posix.instance.terminate('SIGTERM');
    posix.instance.terminate('SIGKILL');
  } finally { process.kill = original; }
  assert.deepEqual(signals, [[-777, 'SIGTERM'], [-777, 'SIGKILL']]);
  assert.deepEqual(posix.killed, []);
  assert.equal(posix.calls.length, 1);
});
