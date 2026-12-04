import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const pollMs = 50;
const shared = new Map();
const leaseDir = agentDir => path.resolve(agentDir, 'logs', 'harness-session.lease');
const parsePid = text => /^[1-9]\d*$/.test(text) && Number(text) <= 0x7fffffff ? Number(text) : undefined;

function isLive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function ifPresent(operation) {
  try { return operation(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function remove(file) { ifPresent(() => fs.unlinkSync(file)); }

export function liveSharedHolders(agentDir) {
  const dir = leaseDir(agentDir);
  const pids = [];
  for (const name of ifPresent(() => fs.readdirSync(dir)) ?? []) {
    const pid = name.startsWith('shared-') ? parsePid(name.slice(7)) : undefined;
    if (!pid) continue;
    if (isLive(pid)) pids.push(pid);
    else remove(path.join(dir, name));
  }
  return pids.sort((a, b) => a - b);
}

function exclusivePid(dir) {
  return parsePid(ifPresent(() => fs.readFileSync(path.join(dir, 'exclusive'), 'utf8'))?.trim() ?? '');
}

// rmdir only ever removes an empty directory, so a gate another process has
// just populated survives.
function removeEmptyGate(gate) {
  try { fs.rmdirSync(gate); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

function dropGate(gate, owner) {
  remove(path.join(gate, owner));
  removeEmptyGate(gate);
}

// Serialize the short check/publish and stale-removal operations. A populated
// directory can be renamed into place atomically but cannot replace another
// populated directory. Its unique owner name also makes competing reapers safe:
// an old reaper cannot remove a new owner's marker or its nonempty directory.
function tryGate(dir) {
  const gate = path.join(dir, '.gate');
  const owners = ifPresent(() => fs.readdirSync(gate));
  if (owners) {
    for (const owner of owners) {
      const pid = parsePid(/^\.gate-(\d+)-/.exec(owner)?.[1] ?? '');
      if (!pid || isLive(pid)) return;
      dropGate(gate, owner);
    }
    // A releaser that died between unlink and rmdir leaves an empty gate.
    // POSIX renames over it; Windows refuses, so clear it first.
    if (!owners.length) removeEmptyGate(gate);
  }
  const staged = fs.mkdtempSync(path.join(dir, `.gate-${process.pid}-`));
  const owner = path.basename(staged);
  try {
    fs.writeFileSync(path.join(staged, owner), '', { flag: 'wx', mode: 0o600 });
    try { fs.renameSync(staged, gate); }
    catch (error) {
      if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) && fs.existsSync(gate)) return;
      // On Windows the conflicting directory may disappear before the check.
      if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) return;
      if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
      fs.renameSync(staged, gate);
    }
    return () => dropGate(gate, owner);
  } finally {
    if (fs.existsSync(staged)) fs.rmSync(staged, { recursive: true, force: true });
  }
}

function liveExclusive(dir) {
  const pid = exclusivePid(dir);
  if (pid && isLive(pid)) return pid;
  // Under the gate, even an empty file is stale: no writer can still be in wx.
  remove(path.join(dir, 'exclusive'));
}

export async function acquireShared(agentDir, { onWait } = {}) {
  const dir = leaseDir(agentDir);
  const file = path.join(dir, `shared-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let notified = false;
  for (;;) {
    let holder = shared.get(dir);
    if (!holder) {
      const unlock = tryGate(dir);
      if (unlock) {
        try {
          if (liveExclusive(dir)) {
            if (!notified) { notified = true; onWait?.(); }
          } else {
            fs.writeFileSync(file, `${process.pid}\n`, { mode: 0o600 });
            const cleanup = () => remove(file);
            process.once('exit', cleanup);
            holder = { refs: 0, cleanup };
            shared.set(dir, holder);
          }
        } finally { unlock(); }
      }
    }
    if (holder) {
      holder.refs++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--holder.refs > 0) return;
        shared.delete(dir);
        holder.cleanup();
        process.removeListener('exit', holder.cleanup);
      };
    }
    await delay(pollMs);
  }
}

export async function acquireExclusive(agentDir, { timeoutMs = 120000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw Error('Session lease timeout must be a finite nonnegative number');
  const dir = leaseDir(agentDir);
  const file = path.join(dir, 'exclusive');
  const deadline = performance.now() + timeoutMs;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let owns = false;
  const cleanup = () => { if (owns) { remove(file); owns = false; } };
  const release = async () => { cleanup(); process.removeListener('exit', cleanup); };
  try {
    for (;;) {
      let waitingFor;
      if (!owns) {
        const unlock = tryGate(dir);
        if (unlock) {
          try {
            waitingFor = liveExclusive(dir);
            if (!waitingFor) {
              const fd = fs.openSync(file, 'wx', 0o600);
              owns = true;
              try { fs.writeFileSync(fd, `${process.pid}\n`); }
              finally { fs.closeSync(fd); }
              process.once('exit', cleanup);
            }
          } finally { unlock(); }
        }
      }
      const holders = liveSharedHolders(agentDir);
      if (owns && holders.length === 0) return release;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        const owner = owns ? undefined : waitingFor ?? exclusivePid(dir);
        const pids = [...new Set([...holders, ...(owner && isLive(owner) ? [owner] : [])])];
        throw Error(`Timed out waiting for the YunusPi session lease; live PIDs: ${pids.join(', ') || 'none'}`);
      }
      await delay(Math.min(pollMs, remaining));
    }
  } catch (error) { await release(); throw error; }
}
