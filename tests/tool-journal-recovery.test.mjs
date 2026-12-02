// Tool journal recovery: the pre-execution "tool-start-v1" marker, the eager
// tool_result_ready persistence (with the message_end dedupe), user-first
// transcript ordering, the tool_call preflight block path, and the three
// recovery texts a crashed session rebuilds for unfinished tool calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Type } from 'typebox';
import { createAgentSession } from '../core/coding-agent/src/core/sdk.js';
import { DefaultResourceLoader } from '../core/coding-agent/src/core/resource-loader.js';
import { SessionManager } from '../core/coding-agent/src/core/session-manager.js';
import { SettingsManager } from '../core/coding-agent/src/core/settings-manager.js';

const repoRoot = path.resolve(import.meta.dirname, '..');

const STARTED_TEXT = 'This call started and the session stopped before its result was saved. It may have taken effect. Check the real state (the file, the process, the remote side) before you run it again.';
const NOT_STARTED_TEXT = 'The session stopped before this call started. Nothing was run. Call it again if it is still needed.';
const LEGACY_TEXT = 'Interrupted before a tool result was saved. The outcome is unknown; check before retrying.';

// A scripted session: `replies` is the list of assistant contents the fake
// model streams one after another; `toolDefs` registers the fixture tools.
async function sessionFixture(t, { replies, toolDefs = [], blockTools = [], desktopDurability = true, firstReplyGate, onFirstReply }) {
  const previousDurability = process.env.PI_DESKTOP_SESSION;
  if (desktopDurability) process.env.PI_DESKTOP_SESSION = '1';
  else delete process.env.PI_DESKTOP_SESSION;
  t.after(() => {
    if (previousDurability === undefined) delete process.env.PI_DESKTOP_SESSION;
    else process.env.PI_DESKTOP_SESSION = previousDurability;
  });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-journal-recovery-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const model = { id: 'fixture', name: 'Fixture', provider: 'fixture', api: 'openai-completions', reasoning: false,
    input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 };
  let requests = 0;
  const modelRuntime = {
    getModel: () => model, getAvailable: () => [model], hasConfiguredAuth: () => true,
    isUsingSubscription: () => false, getAuth: async () => ({ auth: { apiKey: 'synthetic' } }),
    streamSimple() {
      const first = requests === 0;
      const content = replies[Math.min(requests, replies.length - 1)];
      requests++;
      if (first) onFirstReply?.();
      const usedTool = content.some(part => part.type === 'toolCall');
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content, stopReason: usedTool ? 'toolUse' : 'stop', timestamp: Date.now(),
        usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      return { async *[Symbol.asyncIterator]() { if (first) await firstReplyGate; yield { type: 'done', message }; }, result: async () => { if (first) await firstReplyGate; return message; } };
    },
  };
  const calls = {};
  const extension = pi => {
    for (const def of toolDefs) {
      pi.registerTool({ name: def.name, label: def.name, description: 'Fixture', parameters: Type.Object({}),
        execute: async () => {
          calls[def.name] = (calls[def.name] ?? 0) + 1;
          if (def.onStart) def.onStart();
          if (def.awaitForever) await new Promise(() => {});
          if (def.ms) await new Promise(resolve => setTimeout(resolve, def.ms));
          return { content: [{ type: 'text', text: `done ${def.name}` }], details: { verified: true } };
        } });
    }
    if (blockTools.length) {
      pi.on('tool_call', event => blockTools.includes(event.toolName) ? { block: true, reason: 'Fixture preflight block' } : undefined);
    }
  };
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true,
    noPromptTemplates: true, noThemes: true, extensionFactories: [extension] });
  await resourceLoader.reload();
  const sessionManager = SessionManager.create(cwd, path.join(cwd, 'sessions'));
  const { session } = await createAgentSession({ cwd, agentDir: cwd, model, modelRuntime, settingsManager, resourceLoader,
    sessionManager, tools: toolDefs.map(def => def.name), thinkingLevel: 'off' });
  t.after(() => session.dispose());
  await session.bindExtensions({ onError: () => {} });
  return { cwd, session, sessionManager, calls };
}

const messageEntries = sm => sm.getBranch().filter(entry => entry.type === 'message');
const startMarkers = sm => sm.getBranch().filter(entry => entry.type === 'custom' && entry.customType === 'tool-start-v1');
const toolResultsOf = (branchEntries, name) => branchEntries.filter(entry => entry.type === 'message'
  && entry.message.role === 'toolResult' && entry.message.toolName === name);
const toolCall = (id, name) => ({ type: 'toolCall', id, name, arguments: {} });
const text = value => ({ type: 'text', text: value });
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, label);
    await tick();
  }
}
const fileEntries = file => fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  : [];

// Entries built directly, to reconstruct exactly the transcript a crash left.
function syntheticManager(t, entries) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-journal-synthetic-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  let parent = null;
  const shaped = entries.map((entry, index) => {
    const built = { id: `e${index + 1}`, parentId: parent, timestamp: '2026-12-02T00:00:00.000Z', ...entry };
    parent = built.id;
    return built;
  });
  return SessionManager.inMemory(cwd, undefined, shaped);
}
const assistantWithCalls = calls => ({ type: 'message', message: { role: 'assistant', content: calls, stopReason: 'toolUse', timestamp: 1700000000000 } });
const markerOf = toolCallId => ({ type: 'custom', customType: 'tool-start-v1', data: { toolCallId } });
const resultsIn = messages => messages.filter(message => message.role === 'toolResult');
const resultText = message => message.content?.[0]?.text ?? '';

test('a. parallel batch with a hanging tool: fast result and both markers are on disk before the batch ends; reload gives the real result and the started text', async t => {
  const { session, sessionManager, calls } = await sessionFixture(t, {
    replies: [[toolCall('call-slow', 'slow'), toolCall('call-fast', 'fast')], [text('never reached')]],
    toolDefs: [{ name: 'slow', awaitForever: true }, { name: 'fast' }],
  });
  const observed = [];
  session.subscribe(event => observed.push(event.type));
  const prompt = session.prompt('Run both fixture tools', { source: 'rpc' });
  await until(() => fileEntries(sessionManager.getSessionFile()).some(e => e.type === 'message'
    && e.message.role === 'toolResult' && e.message.toolCallId === 'call-fast'), 'the fast result must reach the session file before the batch ends');

  const durable = fileEntries(sessionManager.getSessionFile());
  const markers = durable.filter(e => e.type === 'custom' && e.customType === 'tool-start-v1').map(e => e.data.toolCallId);
  assert.deepEqual(new Set(markers), new Set(['call-slow', 'call-fast']), 'both calls get a start marker before the batch ends');
  assert.equal(durable.filter(e => e.type === 'message' && e.message.role === 'toolResult').length, 1);
  assert.equal(calls.fast, 1);
  assert.equal(calls.slow, 1);

  const reopened = SessionManager.open(sessionManager.getSessionFile());
  const rebuilt = resultsIn(reopened.buildSessionContext().messages);
  assert.deepEqual(rebuilt.map(message => message.toolCallId), ['call-slow', 'call-fast']);
  assert.equal(resultText(rebuilt[0]), STARTED_TEXT, 'the hanging call gets the exact started text');
  assert.equal(resultText(rebuilt[1]), 'done fast', 'the fast call keeps its journaled real result');
  assert.ok(!observed.includes('tool_run_begin') && !observed.includes('tool_result_ready'), 'internal journal events stay out of the UI stream');
  prompt.catch(() => {});
});

test('b. sequential batch stopped after the first call: the second gets the not-started text', t => {
  // Same on-disk shape a real Stop leaves: first call started and journaled,
  // second call present in the assistant batch but never started.
  const stopped = syntheticManager(t, [
    { type: 'message', message: { role: 'user', content: [text('go')], timestamp: 1 } },
    assistantWithCalls([toolCall('call-1', 'first'), toolCall('call-2', 'second')]),
    markerOf('call-1'),
    { type: 'message', message: { role: 'toolResult', toolCallId: 'call-1', toolName: 'first', isError: false, content: [text('done first')], timestamp: 2 } },
  ]);
  const rebuilt = resultsIn(stopped.buildSessionContext().messages);
  assert.deepEqual(rebuilt.map(message => message.toolCallId), ['call-1', 'call-2']);
  assert.equal(resultText(rebuilt[0]), 'done first');
  assert.equal(resultText(rebuilt[1]), NOT_STARTED_TEXT, 'a call that never got a start marker gets the exact never-run text');
});

test('c. transcript without markers keeps the old generic text', t => {
  const legacy = syntheticManager(t, [
    { type: 'message', message: { role: 'user', content: [text('go')], timestamp: 1 } },
    assistantWithCalls([toolCall('c1', 'a'), toolCall('c2', 'b')]),
  ]);
  const rebuilt = resultsIn(legacy.buildSessionContext().messages);
  assert.deepEqual(rebuilt.map(message => resultText(message)), [LEGACY_TEXT, LEGACY_TEXT]);
});

test('a start marker counts only for its own assistant message', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-journal-reused-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const manager = SessionManager.create(cwd, path.join(cwd, 'sessions'));
  const calls = [toolCall('call_1', 'first'), toolCall('call_2', 'second')];
  manager.appendMessage({ role: 'user', content: [text('first batch')], timestamp: 1 });
  manager.appendMessage(assistantWithCalls(calls).message);
  manager.appendCustomEntry('tool-start-v1', { toolCallId: 'call_1' });
  manager.appendCustomEntry('tool-start-v1', { toolCallId: 'call_2' });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'call_1', toolName: 'first', isError: false, content: [text('real first')], timestamp: 2 });
  manager.appendMessage({ role: 'toolResult', toolCallId: 'call_2', toolName: 'second', isError: false, content: [text('real second')], timestamp: 3 });
  manager.appendMessage({ role: 'user', content: [text('second batch')], timestamp: 4 });
  manager.appendMessage(assistantWithCalls(calls).message);
  manager.flush();

  const reopened = SessionManager.open(manager.getSessionFile());
  const rebuilt = resultsIn(reopened.buildSessionContext().messages);
  assert.deepEqual(rebuilt.map(message => message.toolCallId), ['call_1', 'call_2', 'call_1', 'call_2']);
  assert.deepEqual(rebuilt.map(resultText), ['real first', 'real second', LEGACY_TEXT, LEGACY_TEXT]);
});

test('d. after a full parallel batch each result is stored exactly once and the loaded context equals the in-memory transcript', async t => {
  const { session, sessionManager } = await sessionFixture(t, {
    replies: [[toolCall('call-b', 'slow'), toolCall('call-a', 'fast')], [text('verified fixture')]],
    toolDefs: [{ name: 'slow', ms: 30 }, { name: 'fast' }],
  });
  await session.prompt('Run both fixture tools', { source: 'rpc' });

  const stored = messageEntries(sessionManager).filter(entry => entry.message.role === 'toolResult').map(entry => entry.message.toolCallId);
  assert.deepEqual(stored, ['call-a', 'call-b'], 'results are journaled in completion order');
  assert.equal(new Set(stored).size, stored.length, 'message_end must not append an already-journaled result twice');
  assert.equal(startMarkers(sessionManager).length, 2);
  const reopened = SessionManager.open(sessionManager.getSessionFile());
  const inMemory = session.agent.state.messages;
  const loaded = reopened.buildSessionContext().messages;
  const comparable = message => [message.role, message.toolCallId ?? null, message.toolName ?? null, message.isError ?? null,
    typeof message.content === 'string' ? [message.content] : message.content?.filter(part => part.type === 'text').map(part => part.text) ?? []];
  assert.deepEqual(loaded.map(comparable), inMemory.map(comparable),
    'the loaded context matches live roles, tool call ids, tool names, error flags and text in order');
  assert.deepEqual(loaded.filter(message => message.role === 'toolResult').map(message => message.toolCallId), ['call-b', 'call-a'],
    'context rebuild restores model call order');
});

test('e. the first user message reaches disk before the first assistant message ends', async t => {
  let releaseReply;
  let modelStarted = false;
  const firstReplyGate = new Promise(resolve => { releaseReply = resolve; });
  const { session, sessionManager, calls } = await sessionFixture(t, {
    replies: [[toolCall('call-1', 'probe')], [text('verified fixture')]],
    toolDefs: [{ name: 'probe' }], firstReplyGate, onFirstReply: () => { modelStarted = true; },
  });
  const prompt = session.prompt('Run the journaling fixture tool', { source: 'rpc' });
  try {
    await until(() => modelStarted, 'the first model response must be pending');
    assert.ok(fs.existsSync(sessionManager.getSessionFile()), 'the session file exists before the assistant response');
    const pending = fileEntries(sessionManager.getSessionFile());
    t.diagnostic(`pending entry types: ${pending.map(e => e.type === 'message' ? `${e.type}:${e.message.role}` : e.type).join(', ')}`);
    assert.deepEqual(pending.filter(e => e.type === 'message').map(e => e.message.role), ['user']);
    assert.equal(pending.find(e => e.type === 'message').message.content[0].text, 'Run the journaling fixture tool');
  } finally {
    releaseReply();
    await prompt;
  }
  assert.equal(calls.probe, 1);
  assert.equal(toolResultsOf(messageEntries(sessionManager), 'probe').length, 1);
  assert.equal(startMarkers(sessionManager).length, 1);
  assert.deepEqual(startMarkers(sessionManager)[0].data, { toolCallId: 'call-1' });
});

test('f. a call rejected in preflight gets no start marker and keeps its real blocked result', async t => {
  const { session, sessionManager, calls } = await sessionFixture(t, {
    replies: [[toolCall('call-blocked', 'guarded')], [text('verified fixture')]],
    toolDefs: [{ name: 'guarded' }],
    blockTools: ['guarded'],
  });
  await session.prompt('Try the blocked tool', { source: 'rpc' });
  assert.equal(calls.guarded, undefined, 'a blocked tool must not execute');
  assert.deepEqual(startMarkers(sessionManager).map(entry => entry.data.toolCallId), [], 'no marker for a preflight rejection');
  const blocked = toolResultsOf(messageEntries(sessionManager), 'guarded');
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].message.isError, true);
  assert.match(resultText(blocked[0].message), /Fixture preflight block/);
});

test('g. real SIGKILL mid-tool: a fresh load reconstructs the started and not-started texts', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-journal-kill-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const sessionDir = path.join(cwd, 'sessions');
  const typeboxEntry = createRequire(path.join(repoRoot, 'noop.js')).resolve('typebox');
  const childSource = `
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Type } from ${JSON.stringify(pathToFileURL(typeboxEntry).href)};
import { createAgentSession } from ${JSON.stringify(path.join(repoRoot, 'core/coding-agent/src/core/sdk.js'))};
import { DefaultResourceLoader } from ${JSON.stringify(path.join(repoRoot, 'core/coding-agent/src/core/resource-loader.js'))};
import { SessionManager } from ${JSON.stringify(path.join(repoRoot, 'core/coding-agent/src/core/session-manager.js'))};
import { SettingsManager } from ${JSON.stringify(path.join(repoRoot, 'core/coding-agent/src/core/settings-manager.js'))};
const cwd = ${JSON.stringify(cwd)};
const settingsManager = SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}});
const model = {id:'fixture', name:'Fixture', provider:'fixture', api:'openai-completions', reasoning:false,
  input:['text'], cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:32000, maxTokens:1024};
let requests = 0;
const modelRuntime = {
  getModel:()=>model, getAvailable:()=>[model], hasConfiguredAuth:()=>true,
  isUsingSubscription:()=>false, getAuth:async()=>({auth:{apiKey:'synthetic'}}),
  streamSimple() {
    const content = requests++ === 0 ? [{type:'toolCall', id:'kill-slow', name:'slow', arguments:{}}, {type:'toolCall', id:'kill-fast', name:'fast', arguments:{}}] : [{type:'text', text:'never reached'}];
    const message = {role:'assistant', api:model.api, provider:model.provider, model:model.id, content,
      stopReason:content.some(p=>p.type==='toolCall')?'toolUse':'stop', timestamp:Date.now(),
      usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
    return {async *[Symbol.asyncIterator]() {yield {type:'done',message};}, result:async()=>message};
  },
};
const extension = pi => {
  pi.registerTool({name:'slow', label:'Slow', description:'Fixture', parameters:Type.Object({}),
    execute:async()=>{ setInterval(()=>{}, 1000); await new Promise(()=>{}); }});
  pi.registerTool({name:'fast', label:'Fast', description:'Fixture', parameters:Type.Object({}),
    execute:async()=>({content:[{type:'text',text:'done fast'}],details:{}})});
};
const loader = new DefaultResourceLoader({cwd, agentDir:cwd, settingsManager, noExtensions:true, noSkills:true, noPromptTemplates:true, noThemes:true, extensionFactories:[extension]});
await loader.reload();
const sessionManager = SessionManager.create(cwd, path.join(cwd,'sessions'));
const {session} = await createAgentSession({cwd, agentDir:cwd, model, modelRuntime, settingsManager, resourceLoader:loader, sessionManager, tools:['slow','fast'], thinkingLevel:'off'});
await session.bindExtensions({onError:()=>{}});
await session.prompt('Kill the session mid tool', {source:'rpc'});
fs.writeFileSync(path.join(cwd,'COMPLETED'), 'prompt resolved without the kill');
process.exit(0);
`;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', childSource], {
      cwd: repoRoot,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'PI_DESKTOP_SESSION')), // default command-line durability
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    let killedByParent = false;
    const poll = setInterval(() => {
      try {
        const files = fs.existsSync(sessionDir) ? fs.readdirSync(sessionDir).filter(name => name.endsWith('.jsonl')) : [];
        if (!files.length) return;
        const entries = fs.readFileSync(path.join(sessionDir, files[0]), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        if (entries.some(e => e.type === 'message' && e.message.role === 'toolResult' && e.message.toolCallId === 'kill-fast')) {
          killedByParent = true;
          child.kill('SIGKILL');
        }
      } catch { /* the file is being written */ }
    }, 20);
    const timer = setTimeout(() => { clearInterval(poll); child.kill('SIGKILL'); }, 10_000);
    child.once('error', error => { clearInterval(poll); clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearInterval(poll); clearTimeout(timer); resolve({ code, signal, out, killedByParent }); });
  });
  assert.equal(result.killedByParent, true, `the parent must observe the fast result and kill the child (output: ${result.out})`);
  assert.equal(result.signal, 'SIGKILL', `the child must die by SIGKILL (output: ${result.out})`);
  assert.ok(!fs.existsSync(path.join(cwd, 'COMPLETED')));

  const files = fs.readdirSync(sessionDir).filter(name => name.endsWith('.jsonl'));
  assert.equal(files.length, 1, 'the durable session file exists after the kill');
  const raw = fileEntries(path.join(sessionDir, files[0]))[0];
  assert.equal(raw.type, 'session');
  const opened = SessionManager.open(path.join(sessionDir, files[0]));
  const branch = opened.getBranch();
  const roles = branch.filter(entry => entry.type === 'message').map(entry => entry.message.role);
  assert.ok(roles[0] === 'user', 'the user message survives as the first persisted transcript entry');
  assert.ok(roles.includes('assistant'));
  assert.deepEqual(branch.filter(entry => entry.type === 'custom' && entry.customType === 'tool-start-v1').map(entry => entry.data.toolCallId), ['kill-slow', 'kill-fast']);
  assert.deepEqual(branch.filter(entry => entry.type === 'message' && entry.message.role === 'toolResult').map(entry => entry.message.toolCallId), ['kill-fast']);

  const rebuilt = resultsIn(opened.buildSessionContext().messages);
  assert.deepEqual(rebuilt.map(message => message.toolCallId), ['kill-slow', 'kill-fast']);
  assert.equal(resultText(rebuilt[0]), STARTED_TEXT, 'the killed call gets the exact started text');
  assert.equal(resultText(rebuilt[1]), 'done fast', 'the journaled fast result survives the kill');
});

test('rebuild ignores malformed markers and prefers real saved results', t => {
  const junk = syntheticManager(t, [
    { type: 'message', message: { role: 'user', content: [text('go')], timestamp: 1 } },
    assistantWithCalls([toolCall('c1', 'probe')]),
    { type: 'custom', customType: 'tool-start-v1', data: { note: 'no toolCallId' } },
  ]);
  assert.equal(resultText(resultsIn(junk.buildSessionContext().messages)[0]), LEGACY_TEXT);

  const realWins = syntheticManager(t, [
    { type: 'message', message: { role: 'user', content: [text('go')], timestamp: 1 } },
    assistantWithCalls([toolCall('c1', 'probe')]),
    markerOf('c1'),
    { type: 'message', message: { role: 'toolResult', toolCallId: 'c1', toolName: 'probe', isError: false, content: [text('real result')], timestamp: 2 } },
  ]);
  assert.equal(resultText(resultsIn(realWins.buildSessionContext().messages)[0]), 'real result');
});
