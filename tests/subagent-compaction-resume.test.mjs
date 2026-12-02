import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

register('data:text/javascript,' + encodeURIComponent(`import fs from 'node:fs';
export function resolve(name, context, next) {
  if (name.startsWith('.') && name.endsWith('.js')) {
    const url = new URL(name.slice(0, -3) + '.ts', context.parentURL);
    if (fs.existsSync(url)) return next(url.href, context);
  }
  return next(name, context);
}`), import.meta.url);

const { buildCompactionResume, collectCompactionResume } = await import('../agent/extensions/pi-subagents/src/runs/background/compaction-resume.ts');
const { readParallelHandoffManifest, recordParallelHandoffIntegration } = await import('../agent/extensions/pi-subagents/src/runs/shared/parallel-handoff.ts');
const { updateActiveRunIndex } = await import('../agent/extensions/pi-subagents/src/runs/background/active-run-index.ts');
const { updateTerminalRunIndex } = await import('../agent/extensions/pi-subagents/src/runs/background/terminal-run-index.ts');

const now = 600_000;
const sessionId = 'parent';
const run = { agent: 'Reviewer', id: 'run-1', startedAt: now - 120_000, sessionId, status: 'running' };
const handoff = { path: '/tmp/batch/handoff.json', children: 3, changed: 2, sessionId, resolved: false };
const resume = (runs = [], handoffs = []) => buildCompactionResume({ runs, handoffs, sessionId, now });

test('nothing to resume produces an empty string', () => {
  assert.equal(resume(), '');
  assert.equal(resume([{ ...run, status: 'complete' }]), '');
});

test('active runs include the agent, ID and age and only the wait instruction', () => {
  assert.equal(resume([run, { ...run, id: 'run-2', status: 'queued' }]),
    'Still out: Reviewer (run-1, 2 min); Reviewer (run-2, 2 min)\nUse bg_wait.');
});

test('hand-offs include the path and counts and only the integration instruction', () => {
  assert.equal(resume([], [handoff]),
    'Worktree hand-offs not integrated: /tmp/batch/handoff.json (3 children, 2 changed)\nUse worktree.integrate (check, then apply).');
});

test('both parts share one closing instruction', () => {
  assert.equal(resume([run], [handoff]), [
    'Still out: Reviewer (run-1, 2 min)',
    'Worktree hand-offs not integrated: /tmp/batch/handoff.json (3 children, 2 changed)',
    'Use bg_wait for the first, worktree.integrate (check, then apply) for the second.',
  ].join('\n'));
});

test('each section caps at six matching entries and counts the rest', () => {
  const runs = Array.from({ length: 8 }, (_, i) => ({ ...run, id: `run-${i + 1}` }));
  const handoffs = Array.from({ length: 9 }, (_, i) => ({ ...handoff, path: `/tmp/batch-${i + 1}/handoff.json` }));
  const [runLine, handoffLine] = resume(runs, handoffs).split('\n');
  assert.equal(runLine, `Still out: ${runs.slice(0, 6).map(({ id }) => `Reviewer (${id}, 2 min)`).join('; ')}; and 2 more`);
  assert.equal(handoffLine, `Worktree hand-offs not integrated: ${handoffs.slice(0, 6).map(({ path }) => `${path} (3 children, 2 changed)`).join('; ')}; and 3 more`);
});

test('another session and resolved hand-offs do not appear', () => {
  assert.equal(resume([{ ...run, sessionId: 'other' }], [
    { ...handoff, sessionId: 'other' },
    { ...handoff, resolved: true },
  ]), '');
});

test('ages round at half a minute and do not go negative', () => {
  const runs = [29_999, 30_000, 90_000, -60_000].map((elapsed, i) => ({
    ...run, id: `run-${i + 1}`, startedAt: now - elapsed,
  }));
  assert.equal(resume(runs).split('\n')[0],
    'Still out: Reviewer (run-1, 0 min); Reviewer (run-2, 1 min); Reviewer (run-3, 2 min); Reviewer (run-4, 0 min)');
});

test('collector reads indexed status and manifests, keeps partly applied hand-offs and skips a malformed one', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compaction-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const asyncDirRoot = path.join(root, 'async');
  const time = Date.now();
  function addStatus(runId, status) {
    const dir = path.join(asyncDirRoot, runId);
    fs.mkdirSync(dir, { recursive: true });
    const data = { runId, sessionId, startedAt: time - 1_000, lastUpdate: time, steps: [], ...status };
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(data));
    if (data.state === 'queued') updateActiveRunIndex(dir, data.state);
    else updateTerminalRunIndex(dir, data);
  }
  function addHandoff(runId, evidence = {}, { originalCleanup = 'complete', manifest = true, owner = sessionId, mode = 'parallel', dismissed = false } = {}) {
    const file = path.join(asyncDirRoot, runId, 'handoff.json');
    addStatus(runId, {
      sessionId: owner, state: 'complete', mode, endedAt: time,
      ...(dismissed ? { displayDismissedAt: time } : {}),
      parallelHandoff: { version: 1, path: file, groupCount: 1, childCount: 2, changedPatches: 1, cleanupState: originalCleanup },
    });
    if (manifest) fs.writeFileSync(file, JSON.stringify({
      version: 1, runId, source: 'async', mode, cwd: root, createdAt: time, updatedAt: time,
      groups: [{ stepIndex: 0, repoRoot: root, baseCommit: 'head',
        children: [true, false].map((changed, index) => ({ index, taskIndex: index, patch: { changed } })),
        cleanup: { state: 'complete', tasks: [0, 1].map((index) => ({ index, worktreeRemoved: true, branchRemoved: true })), pruned: true },
      }],
      ...evidence,
    }));
    return file;
  }
  addStatus('run-active', { state: 'queued', mode: 'single', steps: [{ index: 0, agent: 'Reviewer', status: 'pending' }] });
  const pending = addHandoff('run-pending', {}, { dismissed: true });
  // Child 0 is the only one with changes: applying it resolves the hand-off,
  // applying only the unchanged child 1 leaves it open.
  const integrated = addHandoff('run-integrated');
  recordParallelHandoffIntegration(integrated, readParallelHandoffManifest(integrated), [0]);
  const partial = addHandoff('run-partial');
  recordParallelHandoffIntegration(partial, readParallelHandoffManifest(partial), [1]);
  addHandoff('run-merged', { merge: { prNumber: 1 } });
  addHandoff('run-discarded', {}, { originalCleanup: 'partial' });
  addHandoff('run-missing', {}, { manifest: false });
  addHandoff('run-other', {}, { owner: 'other' });
  addHandoff('run-single', {}, { mode: 'single' });
  const collect = () => collectCompactionResume({ asyncDirRoot, sessionId, now: time });
  const lines = collect().split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'Still out: Reviewer (run-active, 0 min)');
  assert.deepEqual(lines[1].replace('Worktree hand-offs not integrated: ', '').split('; ').sort(),
    [`${pending} (2 children, 1 changed)`, `${partial} (2 children, 1 changed)`].sort());
  assert.equal(lines[2], 'Use bg_wait for the first, worktree.integrate (check, then apply) for the second.');
  fs.writeFileSync(pending, '{');
  assert.equal(collect(), [
    'Still out: Reviewer (run-active, 0 min)',
    `Worktree hand-offs not integrated: ${partial} (2 children, 1 changed)`,
    'Use bg_wait for the first, worktree.integrate (check, then apply) for the second.',
  ].join('\n'));
});
