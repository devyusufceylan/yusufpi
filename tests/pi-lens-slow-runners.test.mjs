import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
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

function harness({env={},injection=true,waitMs}={}) {
  const latencyLog=[];
  const ledger=[];
  const process_={env:{...env}};
  const context=vm.createContext({
    process:process_,Date,Promise,Set,Map,Error,String,Math,setTimeout,clearTimeout,AbortController,
    normalizeMapKey:(v)=>v,incrementDegradationCount:(e)=>ledger.push(e),
    logLatency:(e)=>latencyLog.push(e),recordRunner:()=>{},
    phaseStarted:()=>1,phaseFinished:()=>{},getRunnerTimeoutFloorMs:()=>0,
    normalizeDiagnosticFilePath:(_c,f)=>f,isRunnerSkipReason:()=>false,
  });
  vm.runInContext(`var COLLECT_LATER_THRESHOLD_MS=5e3,RUNNER_TIMEOUT_MS=60000,slowRunners=new Map(),pending2=[],MAX_PENDING_RUNNER_FINDINGS=50,
    SLOW_START_RUNNERS=new Set(["pyright","markdownlint"]),BACKGROUND_WAIT_MS=${waitMs??'8e3'},backgroundCounters={replaced:0,evicted:0},slowRunnerInjectionProbe=()=>false;
    ${NAMES.map(declaration).join('\n')}
    this.api={${NAMES.join(',')}};`,context);
  // Values from the vm realm are copied so deepEqual does not trip on foreign prototypes.
  const plain=(v)=>v===undefined?v:JSON.parse(JSON.stringify(v));
  const api=Object.fromEntries(Object.entries(context.api).map(([name,fn])=>[name,async(...args)=>plain(await fn(...args))]));
  context.api.setSlowRunnerInjectionProbe(()=>injection);
  return {api,latencyLog,ledger};
}

// A runner that takes `ms`, honours ctx.signal like safeSpawnAsync does, and reports one finding.
function fakeRunner(id,ms,log=[]) {
  return {id,async run(ctx){
    log.push({event:'start',id,file:ctx.filePath,at:Date.now()});
    const outcome=await new Promise((resolve)=>{
      const timer=setTimeout(()=>resolve('done'),ms);
      ctx.signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve('aborted');},{once:true});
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
