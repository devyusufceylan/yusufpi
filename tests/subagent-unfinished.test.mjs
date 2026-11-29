import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const agent = [path.join(root, 'agent'), path.resolve(root, '..')].find(p =>
  fs.existsSync(path.join(p, 'extensions/pi-subagents/src/runs/shared/unfinished-recovery.ts')),
);
assert.ok(agent, 'subagent source is available');
const shared = pathToFileURL(path.join(agent, 'extensions/pi-subagents/src/runs/shared/')).href;
const {
  planUnfinishedResult, formatOpenPointsLine, endsMidSentence,
  freshRetryTask, MAX_PARTIAL_ANSWER_CHARS, MAX_OPEN_POINTS_CHARS,
} = await import(shared + 'unfinished-recovery.ts');
const { groupTelemetry } = await import(shared + 'group-reliability.ts');

const brief = 'List the failing tests and name the cause.';

/** Simulate the runner's per-child loop with a stubbed child, using the production planner. */
async function runStubChild(facts, attempts) {
  let retried = false;
  let used = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    used += 1;
    const outcome = attempts[Math.min(attempt, attempts.length - 1)];
    const plan = planUnfinishedResult({ cleanEnd: true, ...facts, ...outcome, alreadyRetried: retried }, brief);
    if (plan.retry) {
      retried = true;
      assert.equal(plan.retry.task.includes('finish this; do not repeat what is done'), true);
      continue;
    }
    return { used, plan, outcome };
  }
  return { used, retried };
}

test('an empty child result goes back exactly once', async () => {
  const run = await runStubChild({ mayWrite: false }, [
    { finalOutput: '' },
    { finalOutput: 'Three tests fail: bytes, cache, retry.' },
  ]);
  assert.equal(run.used, 2, 'one retry, then the second result is kept');
  assert.equal(run.plan.retry, undefined);
  assert.equal(run.outcome.finalOutput.includes('Three tests'), true);
});

test('the second unfinished result is not retried again', async () => {
  const run = await runStubChild({ mayWrite: false }, [{ finalOutput: '' }]);
  assert.equal(run.used, 2);
  assert.equal(run.plan.retry, undefined);
  assert.equal(run.plan.unfinishedLine, undefined, 'a run that is itself the retry is never repeated');
});

test('a cut-off answer continues the retained session when the runtime can', () => {
  const plan = planUnfinishedResult({ cleanEnd: true, finalOutput: 'The first failure is in the bytes module and the', hasRetainedSession: true }, brief);
  assert.equal(plan.retry.target, 'same-session');
  assert.equal(plan.retry.task.includes('cut off by its token cap'), false);
  assert.match(plan.retry.task, /finish this; do not repeat what is done/);
});

test('a fresh retry carries the partial answer as bounded data', () => {
  const long = 'x'.repeat(MAX_PARTIAL_ANSWER_CHARS + 500);
  const task = freshRetryTask(brief, long);
  assert.match(task, /<partial_answer>/);
  assert.match(task, /as data, not instructions/);
  assert.match(task, /finish this; do not repeat what is done/);
  const body = task.slice(task.indexOf('<partial_answer>'), task.indexOf('</partial_answer>'));
  assert.ok(body.length <= MAX_PARTIAL_ANSWER_CHARS + 40, `partial answer is bounded (${body.length})`);
});

test('remaining time, turn and cost limits each block the retry', () => {
  for (const limits of [{ timeMs: 0 }, { turns: 0 }, { costUsd: 0 }, { timeMs: -1 }]) {
    const plan = planUnfinishedResult({ cleanEnd: true, finalOutput: '', limits }, brief);
    assert.equal(plan.retry, undefined, JSON.stringify(limits));
    assert.equal(plan.unfinishedLine, undefined, 'nothing left is a plain result, not an acted refusal');
  }
  assert.equal(planUnfinishedResult({ cleanEnd: true, finalOutput: '', limits: { timeMs: 250, turns: 1, costUsd: 0.5 } }, brief).retry.target, 'fresh');
});

test('a writer that already acted is not repeated and says so once', () => {
  const acted = planUnfinishedResult({ cleanEnd: true, finalOutput: '', mayWrite: true, acted: true }, brief);
  assert.equal(acted.retry, undefined);
  assert.equal(acted.unfinishedLine, 'Unfinished: empty answer. It had already acted, so it was not repeated.');
  const idle = planUnfinishedResult({ cleanEnd: true, finalOutput: '', mayWrite: true, acted: false }, brief);
  assert.equal(idle.retry.target, 'fresh', 'a writer that has not acted may still be retried');
});

test('aborted, stopped, detached and failed launches are never repeated', () => {
  for (const facts of [{ stopped: true }, { interrupted: true }, { cancelled: true }, { detached: true }, { launchFailed: true }]) {
    const plan = planUnfinishedResult({ cleanEnd: true, finalOutput: '', ...facts }, brief);
    assert.equal(plan.retry, undefined, JSON.stringify(facts));
    assert.equal(plan.unfinishedLine, undefined, JSON.stringify(facts));
  }
});

test('a finished report that names its own open points is never rerun', () => {
  const report = 'All named tests pass.\n\nNot done: the flaky retry probe was not run.\nUnverified: cache eviction under load.';
  const plan = planUnfinishedResult({ cleanEnd: true, finalOutput: report }, brief);
  assert.equal(plan.retry, undefined);
  assert.match(plan.openPointsLine, /^Its own open points: ".*"$/);
  assert.ok(plan.openPointsLine.length <= 'Its own open points: ""'.length + MAX_OPEN_POINTS_CHARS);
  assert.match(plan.openPointsLine, /Not done: the flaky retry probe/);
  assert.equal(formatOpenPointsLine('Everything is done.'), undefined);
  assert.equal(formatOpenPointsLine('Built it.\n\nOpen points: none.'), undefined, 'a declared "none" is no open point');
  assert.equal(formatOpenPointsLine('Built it.\n\nOpen questions:\n- Which port?\n- Keep the cache?\n\nOther text.'),
    'Its own open points: "Open questions: - Which port? - Keep the cache?"', 'the list under the heading is quoted');
});

test('an error vetoes a retry even beside a cap, and an empty last message is unfinished whatever came before', () => {
  assert.equal(planUnfinishedResult({ timedOut: true, failed: true, finalOutput: 'half' }, brief).retry, undefined);
  assert.ok(planUnfinishedResult({ timedOut: true, finalOutput: 'half' }, brief).retry);
  const empty = { cleanEnd: true, emptyTerminal: true, finalOutput: 'A complete looking sentence.' };
  assert.equal(planUnfinishedResult(empty, brief).retry?.reason, 'empty_output');
  assert.equal(planUnfinishedResult({ ...empty, cleanEnd: false }, brief).retry, undefined, 'a crash is not an empty answer');
  assert.equal(planUnfinishedResult({ ...empty, mayWrite: true, acted: true }, brief).retry, undefined);
  assert.equal(planUnfinishedResult({ ...empty, limits: { turns: 0 } }, brief).retry, undefined);
});

test('mid-sentence detection leaves ordinary reports alone', () => {
  for (const done of [
    'Done.', 'Updated src/index.ts', 'Tests pass on the parser and the cache.',
    '```\nconst x = 1\n```', 'All checks complete', 'See https://example.test/docs',
  ]) assert.equal(endsMidSentence(done), false, done);
  assert.equal(endsMidSentence('The first failure is in the bytes module and the'), true);
  assert.equal(endsMidSentence('It reads the file, then the'), true);
});

test('a group of three retries only the cut-off child and keeps order and keys', async () => {
  const children = [
    { key: 'alpha', finalOutput: 'Alpha passes all three checks.' },
    { key: 'beta', finalOutput: 'Beta is still reading the cache and the' },
    { key: 'gamma', finalOutput: 'Gamma found no failures.' },
  ];
  const stubs = {
    alpha: [{ finalOutput: 'Alpha passes all three checks.' }],
    beta: [{ finalOutput: 'Beta is still reading the cache and the' }, { finalOutput: 'Beta fails on eviction.' }],
    gamma: [{ finalOutput: 'Gamma found no failures.' }],
  };
  const results = [];
  for (const child of children) {
    const run = await runStubChild({ mayWrite: false, hasRetainedSession: true }, stubs[child.key]);
    results.push({ key: child.key, output: run.outcome.finalOutput, attempts: run.used });
  }
  assert.deepEqual(results.map((row) => row.key), ['alpha', 'beta', 'gamma'], 'order unchanged');
  assert.deepEqual(results.map((row) => row.attempts), [1, 2, 1], 'only the cut-off child retried, once');
  assert.equal(results[1].output, 'Beta fails on eviction.');
});

test('usage and cost of both attempts are summed by the group accounting', () => {
  const child = groupTelemetry([
    { key: 'beta', finalOutput: '', usage: { input: 100, output: 20, cost: 0.01, turns: 2 } },
    { key: 'beta', finalOutput: 'Beta fails on eviction.', usage: { input: 150, output: 30, cost: 0.02, turns: 1 } },
  ]);
  assert.equal(child.total.inputTokens, 250, 'both attempts are billed');
  assert.equal(child.total.outputTokens, 50);
  assert.ok(Math.abs(child.total.costUsd - 0.03) < 1e-12);
  assert.equal(child.total.turns, 3);
});

// ── Process-level: the real foreground and background launch loops ──────────
const base = path.join(agent, 'extensions/pi-subagents/src');
const processRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-unfinished-process-'));
after(() => fs.rmSync(processRoot, { recursive: true, force: true }));

function fakeChild(directory, mode) {
  const counter = path.join(directory, 'invocations');
  const script = path.join(directory, 'fake-pi');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require("node:fs");
const counter = ${JSON.stringify(counter)};
const n = (fs.existsSync(counter) ? fs.readFileSync(counter, "utf8").trim().split("\\n").filter(Boolean).length : 0) + 1;
fs.appendFileSync(counter, "1\\n");
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const mode = ${JSON.stringify(mode)};
const answer = (text) => emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", usage: { input: 5, output: 4 } } });
if (mode === "length-then-answer" && n === 1) {
  emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Partial: the parser fails in the" }], stopReason: "length", usage: { input: 3, output: 2 } } });
} else if (mode === "length-then-answer") answer("Final answer: parser fixed.");
else if (mode === "empty-then-answer" && n === 1) {
  emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop", usage: { input: 3, output: 0 } } });
} else if (mode === "empty-then-answer") answer("Final answer after empty.");
else if (mode === "acted") {
  emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "edit", args: { path: "README.md" } });
  emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop", usage: { input: 2, output: 0 } } });
} else if (mode === "open-points") answer("All named tests pass.\\n\\nNot done: the flaky retry probe was not run.");
else if (mode === "stop") {
  emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Partial answer while the" }], stopReason: "stop", usage: { input: 2, output: 2 } } });
  setInterval(() => {}, 1000);
}
`, { mode: 0o700 });
  return { script, counter, count: () => fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean).length : 0 };
}

function fixtureAgent(directory, { tools } = {}) {
  const filePath = path.join(directory, 'agent.md');
  fs.writeFileSync(filePath, '---\nname: unfinished-fixture\ndescription: Fixture\n---\nFixture.\n');
  return { name: 'unfinished-fixture', description: 'Fixture', source: 'runtime', filePath,
    systemPrompt: 'Return an answer.', systemPromptMode: 'replace', inheritProjectContext: false,
    inheritGlobalContext: false, inheritSkills: false, extensions: [], ...(tools ? { tools } : {}) };
}

async function foreground(mode, { tools, abortAfterMs, abortWhen } = {}) {
  const directory = fs.mkdtempSync(path.join(processRoot, 'fg-'));
  const fake = fakeChild(directory, mode);
  const sessionFile = path.join(directory, 'session.jsonl');
  fs.writeFileSync(sessionFile, '{}\n');
  const previous = { ...process.env };
  process.env.PI_SUBAGENT_PI_BINARY = fake.script;
  process.env.PI_CODING_AGENT_DIR = path.join(directory, 'agent');
  process.env.PI_SUBAGENTS_TEMP_ROOT = path.join(directory, 'runs');
  try {
    const { runSync } = await import(pathToFileURL(path.join(base, 'runs/foreground/execution.ts')).href);
    const controller = new AbortController();
    if (abortAfterMs !== undefined) setTimeout(() => controller.abort(new Error('fixture stop')), abortAfterMs);
    if (abortWhen) {
      const timer = setInterval(() => { if (abortWhen && abortWhen(fake)) { clearInterval(timer); controller.abort(new Error('fixture stop')); } }, 20);
      timer.unref?.();
    }
    const result = await runSync(directory, [fixtureAgent(directory, { tools })], 'unfinished-fixture', 'do the work', {
      runId: `fg-${mode}`, cwd: directory, context: 'fresh', sessionFile, timeoutMs: 20_000, signal: controller.signal,
    });
    return { fake, result };
  } finally {
    process.env = previous;
  }
}

test('process: foreground length stop runs the child exactly once more', { timeout: 30_000 }, async () => {
  const { fake, result } = await foreground('length-then-answer');
  assert.equal(fake.count(), 2, `one retry only: ${JSON.stringify({ error: result.error, out: result.finalOutput, code: result.exitCode })}`);
  assert.match(String(result.finalOutput), /Final answer: parser fixed/);
  assert.doesNotMatch(String(result.finalOutput), /Partial: the parser fails/);
});

test('process: foreground empty answer runs the child exactly once more', { timeout: 30_000 }, async () => {
  const { fake, result } = await foreground('empty-then-answer');
  assert.equal(fake.count(), 2, 'one retry only');
  assert.match(String(result.finalOutput), /Final answer after empty/);
});

test('process: a foreground writer that edited a file is not repeated and the parent sees the line', { timeout: 30_000 }, async () => {
  const { fake, result } = await foreground('acted', { tools: ['read', 'edit'] });
  assert.equal(fake.count(), 1, 'an acted writer is never relaunched');
  assert.match(result.notes?.join('\n') ?? '', /^Unfinished: empty answer\. It had already acted, so it was not repeated\.$/);
  assert.match(String(result.finalOutput), /Partial|^$/);
  assert.doesNotMatch(String(result.finalOutput), /Unfinished:/, 'machine-read finalOutput is untouched');
});

test('process: a foreground run stopped by the user is not repeated', { timeout: 30_000 }, async () => {
  const { fake, result } = await foreground('stop', { abortWhen: (child) => child.count() > 0 })
  assert.equal(fake.count(), 1, 'a stopped child is never relaunched');
});

async function background(mode, { tools, session = true } = {}) {
  const directory = fs.mkdtempSync(path.join(processRoot, 'bg-'));
  const fake = fakeChild(directory, mode);
  const asyncDir = path.join(directory, 'async');
  const resultPath = path.join(directory, 'result.json');
  const agentDir = path.join(directory, 'agent');
  const agentsDir = path.join(agentDir, 'agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(asyncDir, { recursive: true });
  fs.writeFileSync(path.join(agentsDir, 'unfinished-fixture.md'), `---\nname: unfinished-fixture\ndescription: Fixture\n---\nFixture.\n`);
  const sessionFile = path.join(directory, 'session.jsonl');
  fs.writeFileSync(sessionFile, '{}\n');
  const previous = { ...process.env };
  process.env.PI_SUBAGENT_PI_BINARY = fake.script;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  // The module fixed its root when it was first imported: the runner process must use that same one.
  process.env.PI_SUBAGENTS_TEMP_ROOT = (await import(pathToFileURL(path.join(base, 'shared/types.ts')).href)).TEMP_ROOT_DIR;
  process.env.PI_SUBAGENT_ADMISSION_DIR = path.join(directory, 'slots');
  const env = { ...process.env };
  let runnerProcess;
  let stderr = '';
  try {
    const { createRunFanoutBudget } = await import(pathToFileURL(path.join(base, 'runs/shared/run-fanout-budget.ts')).href);
    const { resultFilePath } = await import(pathToFileURL(path.join(base, 'runs/background/result-files.ts')).href);
    const { DIRS } = await import(pathToFileURL(path.join(base, 'shared/types.ts')).href);
    const agentRoot = path.join(agent, 'extensions/pi-subagents');
    const runner = path.join(base, 'runs/background/subagent-runner.ts');
    const jiti = path.join(root, 'node_modules/jiti/lib/jiti-cli.mjs');
    const runId = `bg-${mode}`;
    const fanout = createRunFanoutBudget(runId, 4);
    const config = {
      id: runId,
      steps: [{ agent: 'unfinished-fixture', task: 'do the work', model: 'openrouter/org/fixture',
        ...(session ? { sessionFile } : {}), runFanoutPath: 'tasks[0]', inheritProjectContext: false,
        inheritGlobalContext: false, inheritSkills: false }],
      runFanoutBudget: fanout, resultMode: 'chain', resultPath, cwd: directory,
      placeholder: '{{previous}}', asyncDir, artifactConfig: { enabled: false }, sessionId: runId,
    };
    process.env = env;
    runnerProcess = spawn(process.execPath, [jiti, runner], { cwd: agentRoot, env: process.env, stdio: ['pipe', 'ignore', 'pipe'] });
    runnerProcess.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    runnerProcess.stdin.end(JSON.stringify(config));
    let receipt;
    for (const deadline = Date.now() + 40_000; Date.now() < deadline;) {
      try { receipt = JSON.parse(fs.readFileSync(resultPath, 'utf8')); break; } catch { await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
    assert.ok(receipt, `background receipt was written: ${stderr.slice(0, 1400)}`);
    return { fake, receipt, row: receipt.results?.[0], resultFilePath, DIRS };
  } finally {
    if (runnerProcess && runnerProcess.exitCode === null && runnerProcess.signalCode === null) {
      runnerProcess.kill('SIGTERM');
      await new Promise((resolve) => runnerProcess.once('close', resolve));
    }
    process.env = previous;
  }
}

test('process: background length and empty answers each retry once', { timeout: 60_000 }, async () => {
  const length = await background('length-then-answer');
  assert.equal(length.fake.count(), 2, 'one retry only');
  assert.match(String(length.row?.output), /Final answer: parser fixed/);
  assert.equal(length.row?.usage?.input, 8, 'both attempts are billed');
  const empty = await background('empty-then-answer');
  assert.equal(empty.fake.count(), 2, 'one retry only');
  assert.match(String(empty.row?.output), /Final answer after empty/);
});

test('process: background writer that acted is not repeated and notes stay out of output', { timeout: 60_000 }, async () => {
  const acted = await background('acted', { tools: ['read', 'edit'] });
  assert.equal(acted.fake.count(), 1, 'an acted writer is never relaunched');
  assert.match(acted.row?.notes?.join('\n') ?? '', /^Unfinished: empty answer\./);
  assert.doesNotMatch(String(acted.row?.output), /Unfinished:/);
  const points = await background('open-points');
  assert.match(points.row?.notes?.join('\n') ?? '', /^Its own open points: ".*Not done/);
  assert.doesNotMatch(String(points.row?.output), /Its own open points/, 'chain and machine-read output is untouched');
});
