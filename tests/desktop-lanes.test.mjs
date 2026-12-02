import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopEventProjector, desktopEvent, desktopMessage } from '../core/coding-agent/src/modes/rpc/desktop-projection.js';
import { applyAgentEvent, createConversation, toolLanes, workSummary } from '../desktop/renderer/conversation.mjs';
import { laneFor, laneInitials } from '../desktop/renderer/lanes.mjs';

const update = (id, details) => ({ type: 'tool_execution_update', toolName: 'subagent', toolCallId: id, args: { task: 'do not forward' }, partialResult: { content: ['do not forward'], details } });
const end = (id, details) => ({ type: 'tool_execution_end', toolName: 'subagent', toolCallId: id, result: { content: [{ type: 'text', text: 'Folded result' }], details } });
const progress = { index: 0, agent: 'scout', status: 'running', currentTool: 'read', currentPath: '/example/a/long/absolute/directory/in/a/worktree/src/main.mjs', toolCount: 3, tokens: 4100, durationMs: 12000 };

test('lane colors are stable, case-insensitive and honor precedence', () => {
  for (const [name, id] of Object.entries({ 'GPT-Helper worker': 1, legwork: 2, worker: 2, advisory: 3, consult: 3, scout: 4, explorer: 4, researcher: 4, review: 5, judge: 5 })) {
    assert.equal(laneFor(name === 'advisory' ? 'advisor' : name), id);
  }
  for (const name of ['Ada', 'critic', 'İnceleme', '']) {
    assert.equal(laneFor(name), laneFor(name.toLowerCase()));
    assert.ok(laneFor(name) >= 1 && laneFor(name) <= 6);
  }
  assert.equal(laneInitials('gpt-helper'), 'GH');
  assert.equal(laneInitials('scout'), 'S');
  assert.equal(laneInitials('  İstanbul / görev 2'), 'İG');
});

test('subagent projection joins by index, bounds fields and drops private payloads', () => {
  const agent = 'a'.repeat(250);
  const details = { results: [{ index: 12, agent }, { index: 0, agent: 'scout', role: 'legwork', model: 'fixture', usage: { cost: 0.02 }, task: 'secret task' }],
    progress: [progress, ...Array.from({ length: 20 }, (_, n) => ({ index: n + 1, agent, model: agent, currentTool: 'bash', currentToolArgs: 'npm test ' + 'x'.repeat(300), toolCount: n, recentOutput: ['private output'] }))] };
  const value = desktopEvent(update('lanes', details));
  assert.equal(value.lanes.length, 12);
  assert.deepEqual(value.lanes[0], { index: 0, agent: 'scout', role: 'legwork', model: 'fixture', state: 'running', tool: 'read', toolDetail: '…/src/main.mjs', steps: 3, tokens: 4100, cost: 0.02, ms: 12000 });
  assert.equal(value.partialResult, undefined);
  assert.equal(value.args, undefined);
  assert.ok(value.lanes.every(lane => Object.values(lane).every(field => typeof field !== 'string' || field.length <= 120)));
  assert.ok(value.lanes[1].toolDetail.startsWith('npm test'));
  assert.doesNotMatch(JSON.stringify(value), /private output|secret task|do not forward/);
  const skipped = desktopEvent(update('private', { progress: [{ ...progress, currentTool: 'subagent', currentPath: undefined, currentToolArgs: 'private nested prompt' }] }));
  assert.equal(skipped.lanes[0].toolDetail, undefined);
});

test('throttle is per call, final results bypass it, and history restores final lanes', () => {
  let time = 0;
  const project = createDesktopEventProjector(() => time), details = { progress: [progress] };
  assert.ok(project(update('a', details)));
  assert.ok(project(update('b', details)));
  time = 299;
  assert.equal(project(update('a', details)), undefined);
  time = 300;
  assert.ok(project(update('a', details)));
  const finalDetails = { results: [{ index: 0, agent: 'scout', status: 'failed', exitCode: 2, progress }], task: 'not forwarded' };
  const result = project(end('a', finalDetails));
  assert.equal(result.lanes[0].state, 'error');
  assert.equal(result.result.details, undefined);
  assert.equal(result.result.content[0].text, 'Folded result');
  assert.equal(desktopMessage({ role: 'toolResult', toolName: 'subagent', details: finalDetails }).lanes[0].state, 'error');
  assert.ok(project(update('a', details)));
  assert.equal(project(update('b', details))?.lanes.length, 1);
});

test('tool state derives lanes from single, parallel and sequential arguments', () => {
  const state = createConversation(), name = 'subagent';
  const start = (id, args) => applyAgentEvent(state, desktopEvent({ type: 'tool_execution_start', toolName: name, toolCallId: id, args }));
  const names = id => toolLanes(state.toolByCall.get(id)).map(lane => [lane.agent, lane.state]);
  const tasks = [{ agent: 'scout', task: 'a'.repeat(6500) }, { agent: 'gpt-helper', task: 'Review files' }];
  start('one', { agent: 'scout', task: 'Find files' });
  start('many', { tasks });
  start('chain', { chain: tasks });
  assert.deepEqual(names('one'), [['scout', 'running']]);
  assert.deepEqual(names('many'), [['scout', 'running'], ['gpt-helper', 'running']]);
  assert.deepEqual(names('chain'), [['scout', 'running'], ['gpt-helper', 'queued']]);
  applyAgentEvent(state, desktopEvent(update('one', { progress: [progress] })));
  assert.equal(toolLanes(state.toolByCall.get('one'))[0].task, 'Find files');
  assert.equal(toolLanes(state.toolByCall.get('one'))[0].steps, 3);
  applyAgentEvent(state, desktopEvent(end('many', { asyncId: 'detached', results: [] })));
  assert.deepEqual(names('many'), [['scout', 'queued'], ['gpt-helper', 'queued']]);
});

test('work summary chips show four distinct agents with an overflow count', () => {
  const tools = ['scout', 'Scout', 'helper', 'worker', 'reviewer', 'advisor', 'editor'].map(agent => ({ kind: 'tool', name: 'subagent', args: { agent }, status: 'done' }));
  const summary = workSummary(tools);
  assert.deepEqual(summary.agents.map(({ agent }) => agent), ['scout', 'helper', 'worker', 'reviewer']);
  assert.equal(summary.moreAgents, 2);
});
