import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {parseExpressionAt} from 'acorn';

// The pi-lens bundle is one file, so the shipped functions are evaluated with
// stand-ins for their collaborators, as in pi-lens-spawn-economy.test.mjs.
const bundle=fs.readFileSync(new URL('../agent/extensions/pi-lens/dist/index.js',import.meta.url),'utf8');
function declaration(name) {
  const marker=[`async function ${name}(`,`function ${name}(`].map(needle=>bundle.indexOf(needle)).filter(at=>at>=0).sort((a,b)=>a-b)[0];
  assert.ok(marker!==undefined,`shipped function ${name} exists`);
  return bundle.slice(marker,parseExpressionAt(bundle,marker,{ecmaVersion:'latest'}).end);
}
const NAMES=['classifyObservedRunner','observeRunnerLatency','deferRunnerFindings','drainPendingRunnerFindings','resetPendingRunnerFindings','setSlowRunnerInjectionProbe','runsSlowRunnerInBackground','deferBackgroundRunner','waitForBackgroundRunners','abortBackgroundRunners','takeBackgroundCounters','runGroup','runRunner','key'];
const SPAWN_NAMES=['safeSpawnAsync','resolveTeardownOutcome'];
const SPAWN_STANDINS={
  getSpawnEnvironment:(env)=>({...process.env,...env}),installLifetimeCleanup(){},lifetimeState:{pids:new Set()},startSpawnUsageSampler:()=>({stop:()=>null}),
  classifySpawnFailure:async(error)=>({kind:'killed',message:String(error)}),toError:(e)=>e instanceof Error?e:new Error(String(e)),
  SpawnFailureError:class extends Error{constructor(kind,message,cause){super(message);this.kind=kind;this.cause=cause;}},ambientAbortSignal:undefined,
};

function harness({env={},injection=true,waitMs,spawnImpl=spawn}={}) {
  const latencyLog=[];
  const ledger=[];
  const process_={env:{...env}};
  const context=vm.createContext({
    process:process_,Date,Promise,Set,Map,Error,String,Math,setTimeout,clearTimeout,AbortController,
    ...SPAWN_STANDINS,spawn:spawnImpl,Buffer,AbortSignal,normalizeMapKey:(v)=>v,incrementDegradationCount:(e)=>ledger.push(e),
    logLatency:(e)=>latencyLog.push(e),recordRunner:()=>{},
    phaseStarted:()=>1,phaseFinished:()=>{},getRunnerTimeoutFloorMs:()=>0,
    normalizeDiagnosticFilePath:(_c,f)=>f,isRunnerSkipReason:()=>false,
  });
  vm.runInContext(`var COLLECT_LATER_THRESHOLD_MS=5e3,RUNNER_TIMEOUT_MS=60000,slowRunners=new Map(),pending2=[],MAX_PENDING_RUNNER_FINDINGS=50,
    SLOW_START_RUNNERS=new Set(["pyright","markdownlint"]),BACKGROUND_WAIT_MS=${waitMs??'8e3'},backgroundCounters={replaced:0,evicted:0,obsolete:0},backgroundRuns=new Map(),slowRunnerInjectionProbe=()=>false;
    var EXIT_PIPE_IDLE_GRACE_MS=100,EXIT_PIPE_IDLE_MAX_WAIT_MS=2e3;
    ${[...NAMES,...SPAWN_NAMES].map(declaration).join('\n')}
    this.api={${[...NAMES,...SPAWN_NAMES].join(',')}};`,context);
  // Values from the vm realm are copied so deepEqual does not trip on foreign prototypes.
  const plain=(v)=>v===undefined?v:JSON.parse(JSON.stringify(v));
  const api=Object.fromEntries(Object.entries(context.api).map(([name,fn])=>[name,async(...args)=>plain(await fn(...args))]));
  context.api.setSlowRunnerInjectionProbe(()=>injection);
  return {api,latencyLog,ledger};
}

// A runner that takes `ms`, honours ctx.signal like safeSpawnAsync does, and reports one finding.
function fakeRunner(id,ms,log=[],teardownMs=0) {
  return {id,async run(ctx){
    log.push({event:'start',id,file:ctx.filePath,at:Date.now()});
    const outcome=await new Promise((resolve)=>{
      const timer=setTimeout(()=>resolve('done'),ms);
      ctx.signal?.addEventListener('abort',()=>{clearTimeout(timer);setTimeout(()=>resolve('aborted'),teardownMs);},{once:true});
    });
    log.push({event:outcome,id,file:ctx.filePath,at:Date.now()});
    if (outcome==='aborted') return {status:'failed',diagnostics:[],failureKind:'exception',failureMessage:'aborted'};
    return {status:'succeeded',diagnostics:[{id:`${id}:1`,message:`${id} finding`,filePath:ctx.filePath,line:3,severity:'warning',semantic:'warning',tool:id}],semantic:'warning'};
  }};
}
const ctxFor=(file,writeIndex=1)=>({filePath:file,cwd:'/p',projectRoot:'/p',kind:'python',writeIndex,log(){}});
const registryOf=(...runners)=>({get:(id)=>runners.find((r)=>r.id===id)});
const group=(ids)=>({mode:'all',runnerIds:ids});
const settleAll=async(api,ms=2000)=>api.waitForBackgroundRunners(ms);

test('a slow-start runner goes to the background, a fast runner still blocks, and the finding arrives once',async()=>{
  const {api}=harness();
  const registry=registryOf(fakeRunner('pyright',150),fakeRunner('ruff',5));
  const started=Date.now();
  const out=await api.runGroup(ctxFor('/p/a.py'),group(['ruff','pyright']),registry);
  const blocked=Date.now()-started;
  assert.ok(blocked<100,`pyright must not block the result (took ${blocked} ms)`);
  assert.deepEqual(out.diagnostics.map((d)=>d.tool),['ruff'],'the fast runner finding is inline');
  assert.equal(out.latencies.find((l)=>l.runnerId==='pyright').status,'pending');
  assert.deepEqual(await api.waitForBackgroundRunners(2000),[]);
  const late=await api.drainPendingRunnerFindings(0);
  assert.equal(late.length,1);
  assert.equal(late[0].runnerId,'pyright');
  assert.equal(late[0].result.diagnostics.length,1);
  assert.deepEqual(await api.drainPendingRunnerFindings(0),[],'delivered once');
});

test('PI_LENS_SLOW_RUNNERS=blocking restores the blocking result',async()=>{
  const {api}=harness({env:{PI_LENS_SLOW_RUNNERS:'blocking'}});
  const out=await api.runGroup(ctxFor('/p/a.py'),group(['pyright']),registryOf(fakeRunner('pyright',120)));
  assert.equal(out.diagnostics.length,1);
  assert.equal(out.latencies[0].status,'succeeded');
  assert.deepEqual(await api.drainPendingRunnerFindings(0),[]);
});

test('with context injection off the slow runner blocks as before',async()=>{
  const {api}=harness({injection:false});
  const out=await api.runGroup(ctxFor('/p/a.py'),group(['pyright']),registryOf(fakeRunner('pyright',80)));
  assert.equal(out.diagnostics.length,1);
  assert.deepEqual(await api.drainPendingRunnerFindings(0),[]);
});

test('a result without a write index (project scans) stays blocking',async()=>{
  const {api}=harness();
  const scanCtx=ctxFor('/p/a.py');
  delete scanCtx.writeIndex;
  const out=await api.runGroup(scanCtx,group(['pyright']),registryOf(fakeRunner('pyright',60)));
  assert.equal(out.diagnostics.length,1);
});

test('a re-edit aborts the stale run, drops its result and keeps one process per file',async()=>{
  const {api,ledger}=harness();
  const log=[];
  const registry=registryOf(fakeRunner('pyright',200,log));
  await api.runGroup(ctxFor('/p/a.py',1),group(['pyright']),registry);
  await api.runGroup(ctxFor('/p/a.py',2),group(['pyright']),registry);
  await api.runGroup(ctxFor('/p/b.py',3),group(['pyright']),registry);
  assert.deepEqual(await settleAll(api),[]);
  const late=await api.drainPendingRunnerFindings(0);
  assert.deepEqual(late.map((l)=>[l.filePath,l.writeIndex]).sort(),[['/p/a.py',2],['/p/b.py',3]],'only the newest run per file remains');
  const a=log.filter((e)=>e.file==='/p/a.py');
  assert.deepEqual(a.map((e)=>e.event),['start','aborted','start','done'],'the second process starts only after the first one ended');
  assert.equal((await api.takeBackgroundCounters()).replaced,1);
  assert.equal(ledger.filter((e)=>e.kind==='runner-findings-evicted').length,0,'re-edits do not reach the pending cap');
});

test('the turn-end wait delivers a finding that settles inside the budget',async()=>{
  const {api}=harness();
  await api.runGroup(ctxFor('/p/a.py'),group(['pyright']),registryOf(fakeRunner('pyright',120)));
  const started=Date.now();
  assert.deepEqual(await api.waitForBackgroundRunners(2000),[]);
  assert.ok(Date.now()-started<1000);
  assert.equal((await api.drainPendingRunnerFindings(0)).length,1);
});

test('after the deadline an unfinished runner is named and its finding follows on the next drain',async()=>{
  const {api}=harness();
  await api.runGroup(ctxFor('/p/a.py'),group(['pyright']),registryOf(fakeRunner('pyright',400)));
  const open=await api.waitForBackgroundRunners(50);
  assert.deepEqual(open.map((o)=>o.runnerId),['pyright']);
  assert.equal((await api.drainPendingRunnerFindings(0)).length,0,'not settled, so not delivered yet');
  assert.deepEqual(await api.waitForBackgroundRunners(2000),[]);
  assert.equal((await api.drainPendingRunnerFindings(0)).length,1,'the entry was kept, delivered on the next turn');
});

test('a re-edit during the turn-end wait keeps the newer run',async()=>{
  const {api}=harness();
  const registry=registryOf(fakeRunner('pyright',150));
  await api.runGroup(ctxFor('/p/a.py',1),group(['pyright']),registry);
  const waiting=api.waitForBackgroundRunners(3000);
  await new Promise((r)=>setTimeout(r,30));
  await api.runGroup(ctxFor('/p/a.py',2),group(['pyright']),registry);
  assert.deepEqual(await waiting,[]);
  const late=await api.drainPendingRunnerFindings(0);
  assert.deepEqual(late.map((l)=>l.writeIndex),[2]);
});

test('shutdown aborts every in-flight slow runner',async()=>{
  const {api}=harness();
  const log=[];
  await api.runGroup(ctxFor('/p/a.py'),group(['pyright']),registryOf(fakeRunner('pyright',5000,log)));
  await new Promise((r)=>setTimeout(r,20));
  api.abortBackgroundRunners();
  assert.deepEqual(await api.waitForBackgroundRunners(1000),[]);
  assert.deepEqual(log.map((e)=>e.event),['start','aborted']);
});

test('the shipped pyright and markdownlint runners hand the abort signal to the spawn',()=>{
  for (const spawnFragment of ['["--outputjson", ctx.filePath]','[...configArgs, ctx.filePath]']) {
    const at=bundle.indexOf(spawnFragment);
    assert.ok(at>0,spawnFragment);
    assert.match(bundle.slice(at,at+120),/signal: ctx\.signal/);
  }
});

test('pyright and markdownlint run inline when injection is off or the switch says blocking, even with a warmed slow history',async()=>{
  for (const options of [{injection:false},{env:{PI_LENS_SLOW_RUNNERS:'blocking'}}]) {
    const {api}=harness(options);
    for (const runnerId of ['pyright','markdownlint'])
      assert.equal(await api.observeRunnerLatency({projectRoot:'/p',runnerId,durationMs:9000}),'collect-later');
    for (const id of ['pyright','markdownlint']) {
      const out=await api.runGroup(ctxFor('/p/a.py'),group([id]),registryOf(fakeRunner(id,60)));
      assert.equal(out.diagnostics.length,1,`${id} finding is in the edit result`);
      assert.equal(out.latencies[0].status,'succeeded');
    }
    assert.deepEqual(await api.drainPendingRunnerFindings(0),[]);
  }
});

test('an older edit reaching dispatch after a newer one does not abort the newer run',async()=>{
  const {api}=harness();
  const log=[];
  const registry=registryOf(fakeRunner('pyright',150,log));
  await api.runGroup(ctxFor('/p/a.py',5),group(['pyright']),registry);
  await api.runGroup(ctxFor('/p/a.py',3),group(['pyright']),registry);
  assert.deepEqual(await api.waitForBackgroundRunners(2000),[]);
  assert.deepEqual(log.map((e)=>e.event),['start','done'],'the obsolete write never started a process');
  assert.deepEqual((await api.drainPendingRunnerFindings(0)).map((l)=>l.writeIndex),[5]);
  assert.equal((await api.takeBackgroundCounters()).obsolete,1);
});

test('evicting the pending entry of a file does not let a re-edit start a second process before teardown ends',async()=>{
  const {api}=harness();
  const log=[];
  const registry={get:(id)=>id==='pyright'?fakeRunner('pyright',3000,log,120):undefined};
  await api.runGroup(ctxFor('/p/a.py',1),group(['pyright']),registry);
  for (let i=0;i<50;i++) await api.runGroup(ctxFor(`/p/f${i}.py`,10+i),group(['pyright']),registry);
  assert.equal((await api.takeBackgroundCounters()).evicted,1,'a.py was evicted by the cap');
  await api.runGroup(ctxFor('/p/a.py',2),group(['pyright']),registry);
  await new Promise((r)=>setTimeout(r,300));
  const a=log.filter((e)=>e.file==='/p/a.py').map((e)=>e.event);
  assert.deepEqual(a.slice(0,3),['start','aborted','start'],'the second process starts only after the evicted one ended');
  await api.abortBackgroundRunners();
  await api.waitForBackgroundRunners(2000);
});

test('a caller cancellation signal is kept next to the internal one and stops a queued run',async()=>{
  const {api}=harness();
  const log=[];
  const registry=registryOf(fakeRunner('pyright',3000,log,80));
  const caller=new AbortController();
  await api.runGroup({...ctxFor('/p/a.py',1),signal:caller.signal},group(['pyright']),registry);
  await new Promise((r)=>setTimeout(r,20));
  caller.abort();
  await api.waitForBackgroundRunners(1000);
  assert.deepEqual(log.map((e)=>e.event),['start','aborted'],'cancelling the caller stops the running process');
  // A run queued behind a teardown does not start once its caller is already cancelled.
  const first=registryOf(fakeRunner('pyright',3000,log,100));
  await api.runGroup(ctxFor('/p/b.py',1),group(['pyright']),first);
  const late=new AbortController();
  await api.runGroup({...ctxFor('/p/b.py',2),signal:late.signal},group(['pyright']),first);
  late.abort();
  await api.waitForBackgroundRunners(2000);
  assert.equal(log.filter((e)=>e.file==='/p/b.py'&&e.event==='start').length,1,'the queued run never started');
});

test('through the real spawn path an abort and a shutdown end the long-lived child process',async()=>{
  const unhandled=[];
  const onUnhandled=(reason)=>unhandled.push(reason);
  process.on('unhandledRejection',onUnhandled);
  const children=[];
  const {api}=harness({spawnImpl:(...args)=>{const child=spawn(...args);children.push(child);return child;}});
  const exited=(child)=>child.exitCode!==null||child.signalCode!==null;
  const runner={id:'pyright',async run(ctx){
    const result=await api.safeSpawnAsync(process.execPath,['-e','setInterval(()=>{},1000)'],{signal:ctx.signal,timeout:30000});
    return {status:result.error?'skipped':'succeeded',diagnostics:[]};
  }};
  try {
    await api.runGroup(ctxFor('/p/a.py',1),group(['pyright']),registryOf(runner));
    await new Promise((r)=>setTimeout(r,300));
    assert.equal(children.length,1);
    assert.equal(exited(children[0]),false,'the child is alive while its run is in flight');
    await api.runGroup(ctxFor('/p/a.py',2),group(['pyright']),registryOf(runner));
    await new Promise((r)=>setTimeout(r,600));
    assert.equal(exited(children[0]),true,'the re-edit aborted the first child');
    assert.equal(children.length,2);
    await api.abortBackgroundRunners();
    assert.deepEqual(await api.waitForBackgroundRunners(3000),[]);
    assert.equal(exited(children[1]),true,'shutdown ended the second child');
    await new Promise((r)=>setImmediate(r));
    assert.deepEqual(unhandled,[]);
  } finally {
    process.off('unhandledRejection',onUnhandled);
    for (const child of children) if (!exited(child)) child.kill('SIGKILL');
  }
});
