/** Post-edit SVG source check for saved .svg files and wait_for readiness probes.
 * No subprocesses, installs or writes; wait_for only reaches loopback hosts. */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import {urlToHttpOptions} from 'node:url';
import {Type} from 'typebox';
import {choices} from './tool-schema.ts';
import {loopbackBase} from './local-models.ts';
import {inspectSvg} from './svg-check.ts';
import {reviewSvg} from './svg-analysis.ts';

const disabled = () => process.env.PI_SMALL_TOOLS === 'off' || process.env.PI_REASONING_AIDS === 'off';
const TEXT_LIMIT = 65536, UI_LIMIT = 196608, IMAGE_LIMIT = 1048576;
const cancelled = (signal: any) => { if (signal?.aborted) throw Error('Cancelled'); };

async function readArtifact(file: unknown, cwd: unknown, limit: number, prefix: boolean, signal: any) {
  if (typeof file !== 'string' || !file || file.length > 1024 || typeof cwd !== 'string' || !cwd) throw Error('A workspace file path and cwd are required');
  cancelled(signal);
  const requested=path.resolve(cwd,file);
  const root = await fs.realpath(cwd), resolved = await fs.realpath(requested);
  const relative = path.relative(root,resolved);
  if (relative === '..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative)) throw Error('File must remain inside the current workspace');
  // Nonblocking open prevents special files from hanging before the regular-file check.
  const handle = await fs.open(resolved,constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const opened = await fs.realpath(process.platform==='linux' ? `/proc/self/fd/${handle.fd}` : resolved);
    const openedRelative=path.relative(root,opened);
    if (openedRelative==='..' || openedRelative.startsWith('..'+path.sep) || path.isAbsolute(openedRelative)) throw Error('File must remain inside the current workspace');
    const stat = await handle.stat();
    if (!stat.isFile()) throw Error('Only regular files can be inspected');
    if (!prefix && stat.size > limit) throw Error(`Text file exceeds ${limit} bytes`);
    const buffer = Buffer.alloc(Math.min(stat.size,limit));
    let size = 0;
    while (size < buffer.length) {
      cancelled(signal);
      const {bytesRead} = await handle.read(buffer,size,buffer.length-size,size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    cancelled(signal);
    const after=await handle.stat(),current=await fs.lstat(resolved);
    const sameSnapshot=[after,current].every(s=>s.isFile()&&s.dev===stat.dev&&s.ino===stat.ino&&s.size===stat.size&&s.mtimeMs===stat.mtimeMs&&s.ctimeMs===stat.ctimeMs);
    // Preserve the original request identity across leaf/ancestor/cwd symlink changes.
    const sameTarget=await fs.realpath(requested)===resolved && await fs.realpath(cwd)===root;
    if (!sameSnapshot || !sameTarget || size!==buffer.length) throw Error('Artifact changed while being inspected; retry against a stable file');
    return {bytes:buffer.subarray(0,size),fileBytes:stat.size,headerOnly:stat.size>size};
  } finally { await handle.close(); }
}

/* ---------------------------------------------------------------------------
 * wait_for — block until a local port, URL, file or log text is ready.
 * Every probe is bounded, loopback-only, and substring matching never runs a
 * pattern, so a probe cannot hang on user input.
 * ------------------------------------------------------------------------- */
const WAIT_PROBE_TIMEOUT = 2000, WAIT_START_DELAY = 250, WAIT_MAX_DELAY = 1000, WAIT_TEXT_LIMIT = 65536, WAIT_LINE_LIMIT = 200;

/** `reached` marks a failure that came from a server that answered, so a later loopback address cannot hide it. */
type WaitProbe = {ready: true; summary: string; detail?: string} | {ready: false; reason: string; reached?: true};
type WaitSpec =
  | {kind: 'port'; host: string; port: number; timeoutMs: number}
  | {kind: 'url'; url: URL; status?: number; contains?: string; timeoutMs: number}
  | {kind: 'file' | 'text'; requested: string; cwd: string; display: string; contains?: string; timeoutMs: number};

class WaitInputError extends Error {}
class WaitRefusal extends Error {}

const waitSeconds = (ms: number) => String(Number((ms / 1000).toFixed(1)));
const waitDelay = (attempt: number) => Math.min(WAIT_MAX_DELAY, Math.round(WAIT_START_DELAY * 1.5 ** Math.min(attempt, 12)));
const isInside = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
};
const networkReason = (error: any) => {
  const code = String(error?.code ?? '');
  if (error?.name === 'AbortError' || code === 'ABORT_ERR') return 'probe timed out';
  if (code === 'ECONNREFUSED') return 'connection refused';
  if (code === 'ECONNRESET') return 'connection reset';
  if (code === 'ETIMEDOUT') return 'connection timed out';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'host not found';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'host unreachable';
  if (code === 'EPIPE') return 'connection closed';
  return String(error?.message ?? error ?? 'unknown error').replace(/[\r\n]+/g, ' ').slice(0, 120) || 'unknown error';
};

/** Resolve the existing part of a path through symlinks, keeping a missing leaf
 * as the component to create later. A symlink leaf therefore resolves to its
 * target before the containment check. */
async function waitRealTarget(target: string): Promise<string> {
  try { return await fs.realpath(target); }
  catch (error: any) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(await waitRealTarget(parent), path.basename(target));
  }
}

const WAIT_PATH_REFUSAL = 'path must be inside the working directory or the temp directory';

async function resolveWaitPath(requested: string, cwd: string): Promise<{target: string; roots: string[]}> {
  try {
    const [target, workspace, temp] = await Promise.all([
      waitRealTarget(path.resolve(cwd, requested)), fs.realpath(cwd), fs.realpath(os.tmpdir()),
    ]);
    const roots = [workspace, temp];
    if (!roots.some(root => isInside(root, target))) throw new WaitRefusal(WAIT_PATH_REFUSAL);
    return {target, roots};
  } catch (error: any) {
    if (error instanceof WaitRefusal) throw error;
    throw new WaitRefusal(`path could not be resolved${error?.code ? ` (${error.code})` : ''}`);
  }
}

/** O_NOFOLLOW guards only the last path component, so a parent directory swapped after the realpath could redirect the
 * open. The descriptor names the file it really holds in /proc: check that, and skip the check where /proc is absent. */
async function assertOpenedInside(fd: number, roots: string[]) {
  if (process.platform !== 'linux') return;
  let opened: string;
  try { opened = await fs.readlink(`/proc/self/fd/${fd}`); }
  catch { return; }
  if (!path.isAbsolute(opened)) return; // not a path-backed file: the regular-file check refuses it
  opened = opened.replace(/ \(deleted\)$/, '');
  if (!roots.some(root => isInside(root, opened))) throw new WaitRefusal(WAIT_PATH_REFUSAL);
}

const isLocalhostName = (host: string) => /^localhost\.?$/i.test(host);
/** The name `localhost` never reaches the OS resolver: try 127.0.0.1, then ::1 (a dev server may listen on only one).
 * Any other loopback host is a literal address and runs as given (`address` is then undefined). */
async function viaLoopback(host: string, signal: AbortSignal, attempt: (address?: string) => Promise<WaitProbe>): Promise<WaitProbe> {
  if (!isLocalhostName(host)) return attempt();
  let failure: Extract<WaitProbe, {ready: false}> | undefined;
  for (const address of ['127.0.0.1', '::1']) {
    if (failure && signal.aborted) break;
    const result = await attempt(address);
    if (result.ready) return result;
    if (!failure || (result.reached && !failure.reached)) failure = result;
  }
  return failure!;
}

/** The matching line and up to five following lines, kept short enough to read. */
function waitContext(text: string, index: number) {
  const lineStart = text.lastIndexOf('\n', index) + 1;
  let lineEnd = text.indexOf('\n', index);
  if (lineEnd < 0) lineEnd = text.length;
  const head = text.slice(lineStart, lineEnd).replace(/\r$/, '').slice(0, WAIT_LINE_LIMIT);
  const following = text.slice(lineEnd + 1).split('\n').slice(0, 5)
    .map(line => line.replace(/\r$/, '').slice(0, WAIT_LINE_LIMIT));
  return [head, ...following].join('\n').replace(/\s+$/, '');
}

function probePort(host: string, port: number, signal: AbortSignal): Promise<WaitProbe> {
  return viaLoopback(host, signal, address => connectOnce(address ?? host, port, signal));
}

function connectOnce(host: string, port: number, signal: AbortSignal): Promise<WaitProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({host, port, signal});
    const finish = (result: WaitProbe) => { if (settled) return; settled = true; socket.destroy(); resolve(result); };
    socket.setTimeout(WAIT_PROBE_TIMEOUT);
    socket.on('connect', () => finish({ready: true, summary: `port ${port} accepts connections`}));
    socket.on('timeout', () => finish({ready: false, reason: 'connection timed out'}));
    socket.on('error', (error: any) => finish({ready: false, reason: networkReason(error)}));
  });
}

function probeUrl(spec: Extract<WaitSpec, {kind: 'url'}>, signal: AbortSignal): Promise<WaitProbe> {
  return viaLoopback(spec.url.hostname, signal, address => requestOnce(spec, address, signal));
}

function requestOnce(spec: Extract<WaitSpec, {kind: 'url'}>, address: string | undefined, signal: AbortSignal): Promise<WaitProbe> {
  return new Promise((resolve) => {
    let settled = false, request: http.ClientRequest;
    const finish = (result: WaitProbe) => { if (settled) return; settled = true; request?.destroy(); resolve(result); };
    const transport = spec.url.protocol === 'https:' ? https : http;
    const options: https.RequestOptions = {method: 'GET', signal, headers: {accept: '*/*'}};
    const onResponse = (response: http.IncomingMessage) => {
      response.on('error', () => {}); // Late socket errors are probe failures, never unhandled events.
      const status = response.statusCode ?? 0;
      const answered = `url ${spec.url.href} answered ${status}`;
      // Redirects are never followed; a 3xx is ready only through the default range.
      const matched = spec.status === undefined ? status >= 200 && status <= 399 : status === spec.status;
      if (!matched) { response.resume(); finish({ready: false, reason: `status ${status}`, reached: true}); return; }
      if (spec.contains === undefined) {
        response.resume();
        finish({ready: true, summary: answered});
        return;
      }
      const needle = Buffer.from(spec.contains, 'utf8'), body = Buffer.allocUnsafe(WAIT_TEXT_LIMIT);
      let total = 0;
      const miss = () => finish({ready: false, reason: `status ${status} but the body does not contain ${JSON.stringify(spec.contains)}`, reached: true});
      // Match on every chunk, so a stream that never ends still resolves; a match may start in the previous chunk.
      response.on('data', (chunk: Buffer) => {
        if (settled || total >= WAIT_TEXT_LIMIT) return;
        const before = total;
        total += chunk.copy(body, total, 0, Math.min(chunk.length, WAIT_TEXT_LIMIT - total));
        if (body.subarray(0, total).indexOf(needle, Math.max(0, before - needle.length + 1)) >= 0) finish({ready: true, summary: answered});
        else if (total >= WAIT_TEXT_LIMIT) miss();
      });
      response.on('end', miss);
      response.on('close', miss);
      response.on('error', miss);
    };
    // For the name localhost the connection goes to an explicit loopback address; the URL host stays the Host header and TLS name.
    request = address
      ? transport.request({...urlToHttpOptions(spec.url), ...options, hostname: address, servername: spec.url.hostname.replace(/\.$/, ''), headers: {...options.headers, host: spec.url.host}}, onResponse)
      : transport.request(spec.url, options, onResponse);
    request.on('error', (error: any) => finish({ready: false, reason: networkReason(error)}));
    request.end();
  });
}

async function probeFile(spec: Extract<WaitSpec, {kind: 'file' | 'text'}>, signal: AbortSignal): Promise<WaitProbe> {
  const {target, roots} = await resolveWaitPath(spec.requested, spec.cwd);
  let handle;
  try { handle = await fs.open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW); }
  catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return {ready: false, reason: 'file missing'};
    return {ready: false, reason: `file unreadable (${String(error?.code ?? 'error')})`};
  }
  try {
    await assertOpenedInside(handle.fd, roots);
    const stat = await handle.stat();
    if (!stat.isFile()) return {ready: false, reason: 'not a regular file'};
    if (spec.contains === undefined)
      return stat.size > 0
        ? {ready: true, summary: `${spec.kind} ${spec.display} exists`}
        : {ready: false, reason: 'file is empty'};
    if (stat.size === 0) return {ready: false, reason: 'text not found'};
    cancelled(signal);
    const start = Math.max(0, stat.size - WAIT_TEXT_LIMIT);
    const length = Math.min(stat.size - start, WAIT_TEXT_LIMIT);
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      cancelled(signal);
      const {bytesRead} = await handle.read(buffer, read, length - read, start + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    const text = new TextDecoder('utf-8').decode(buffer.subarray(0, read));
    const index = text.indexOf(spec.contains);
    if (index < 0) return {ready: false, reason: 'text not found'};
    return {ready: true, summary: `${spec.kind} ${spec.display} has the text ${JSON.stringify(spec.contains)}`, detail: waitContext(text, index)};
  } catch (error: any) {
    if (error instanceof WaitRefusal || error?.message === 'Cancelled') throw error;
    return {ready: false, reason: `file unreadable (${String(error?.code ?? 'error')})`};
  } finally { await handle.close().catch(() => {}); }
}

const runWaitProbe = (spec: WaitSpec, signal: AbortSignal) => {
  if (spec.kind === 'port') return probePort(spec.host, spec.port, signal);
  if (spec.kind === 'url') return probeUrl(spec, signal);
  return probeFile(spec, signal);
};

/** Run one probe under its time budget and relay the caller's abort. */
async function boundedProbe<T>(signal: AbortSignal | undefined, budgetMs: number, run: (probeSignal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const relay = () => controller.abort();
  signal?.addEventListener('abort', relay, {once: true});
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try { return await run(controller.signal); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', relay); }
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(Error('Cancelled'));
    const abort = () => { clearTimeout(timer); reject(Error('Cancelled')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, {once: true});
  });
}

function waitSpec(params: any, cwd: unknown): WaitSpec {
  if (!params || typeof params !== 'object') throw new WaitInputError('parameters must be an object');
  const kind = params.kind;
  if (kind !== 'port' && kind !== 'url' && kind !== 'file' && kind !== 'text')
    throw new WaitInputError('kind must be one of port, url, file or text');
  const timeoutSeconds = params.timeoutSeconds === undefined ? 30 : params.timeoutSeconds;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 120)
    throw new WaitInputError('timeoutSeconds must be an integer from 1 to 120');
  const contains = params.contains;
  if (contains !== undefined && (typeof contains !== 'string' || !contains || contains.length > 4096))
    throw new WaitInputError('contains must be a non-empty string of at most 4096 characters');
  const timeoutMs = timeoutSeconds * 1000;
  if (kind === 'port') {
    const port = params.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new WaitInputError('port must be an integer from 1 to 65535');
    const host = params.host === undefined ? '127.0.0.1' : params.host;
    if (typeof host !== 'string' || !host || host.length > 255 || /[\/?#@\s]/.test(host))
      throw new WaitInputError('host: only local services may be waited on (localhost, 127.0.0.1 or ::1)');
    const bracketed = host.startsWith('[') || host.includes(':') ? (host.startsWith('[') ? host : `[${host}]`) : host;
    if (!loopbackBase(`http://${bracketed}/`))
      throw new WaitInputError('host: only local services may be waited on (localhost, 127.0.0.1 or ::1)');
    return {kind, host: host.replace(/^\[|\]$/g, ''), port, timeoutMs};
  }
  if (kind === 'url') {
    if (typeof params.url !== 'string' || !params.url || params.url.length > 2048)
      throw new WaitInputError('url must be an http or https URL');
    let parsed: URL;
    try { parsed = new URL(params.url); } catch { throw new WaitInputError('url must be an http or https URL'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      throw new WaitInputError('url must be an http or https URL');
    if (parsed.username || parsed.password)
      throw new WaitInputError('url must not include credentials');
    const url = loopbackBase(params.url);
    if (!url) throw new WaitInputError('url: only local services may be waited on (localhost, 127.0.0.1 or ::1)');
    const status = params.status;
    if (status !== undefined && (!Number.isInteger(status) || status < 100 || status > 599))
      throw new WaitInputError('status must be an integer from 100 to 599');
    return {kind, url, status, contains, timeoutMs};
  }
  if (kind === 'text' && contains === undefined)
    throw new WaitInputError('contains is required when kind is "text"');
  if (typeof cwd !== 'string' || !cwd)
    throw new WaitInputError('path cannot be resolved without a working directory');
  const requested = params.path;
  if (typeof requested !== 'string' || !requested || requested.length > 1024)
    throw new WaitInputError(`path is required for kind "${kind}"`);
  const absolute = path.resolve(cwd, requested);
  const relative = path.relative(cwd, absolute);
  const display = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? relative : absolute;
  return {kind, requested, cwd, display, contains, timeoutMs};
}

async function waitLoop(spec: WaitSpec, signal?: AbortSignal) {
  const started = Date.now(), deadline = started + spec.timeoutMs;
  let attempts = 0, reason = 'no probe completed';
  const aborted = (): never => {
    const error: any = Error('Cancelled');
    error.attempts = attempts;
    throw error;
  };
  for (;;) {
    if (signal?.aborted) aborted();
    // A probe never runs past the overall deadline: it gets at most the time left, and none once that has passed.
    const remaining = deadline - Date.now();
    if (remaining <= 0) return {ready: false as const, elapsedMs: Date.now() - started, attempts, reason};
    attempts += 1;
    let probe: WaitProbe;
    try { probe = await boundedProbe(signal, Math.min(WAIT_PROBE_TIMEOUT, remaining), probeSignal => runWaitProbe(spec, probeSignal)); }
    catch (error: any) {
      if (signal?.aborted) aborted();
      if (error instanceof WaitRefusal) throw error;
      probe = {ready: false, reason: error?.message === 'Cancelled' ? 'probe timed out' : networkReason(error)};
    }
    if (probe.ready && Date.now() > deadline) probe = {ready: false, reason: 'probe timed out'};
    if (probe.ready) return {ready: true as const, elapsedMs: Date.now() - started, attempts, summary: probe.summary, detail: probe.detail};
    reason = probe.reason;
    const elapsed = Date.now() - started;
    if (signal?.aborted) aborted();
    if (elapsed >= spec.timeoutMs) return {ready: false as const, elapsedMs: elapsed, attempts, reason};
    try { await sleep(Math.min(waitDelay(attempts - 1), spec.timeoutMs - elapsed), signal); }
    catch { aborted(); }
  }
}

export default function registerSmallTools(pi: any) {
  pi.registerTool?.({
    name: 'wait_for',
    label: 'Wait for local readiness',
    description: 'Block until a local port accepts connections, a loopback URL answers, or a file exists, is non-empty or contains text, then return at once; otherwise return why the last probe failed. Use it instead of sleep-and-curl loops after starting a server with bg_run. Kinds: port (TCP connect), url (GET without following redirects; optional exact status or body substring), file (exists and is non-empty, or contains text), text (a file, usually a bg_run output, contains text). Limits: local services only (loopback hosts localhost, 127.0.0.1 and ::1), polls at 250 ms backing off to 1 s with every probe bounded to 2 s, and a call waits at most 120 s.',
    promptSnippet: 'Wait until a local port, URL, file or log text is ready before continuing.',
    parameters: Type.Object({
      kind: choices(['port', 'url', 'file', 'text'], 'What to wait for.'),
      timeoutSeconds: Type.Optional(Type.Integer({minimum: 1, maximum: 120, description: 'Maximum wait in seconds (default 30).'})),
      port: Type.Optional(Type.Integer({minimum: 1, maximum: 65535, description: 'TCP port to connect to (kind port).'})),
      host: Type.Optional(Type.String({maxLength: 255, description: 'Loopback host for kind port; default 127.0.0.1.'})),
      url: Type.Optional(Type.String({maxLength: 2048, description: 'Loopback http or https URL (kind url).'})),
      status: Type.Optional(Type.Integer({minimum: 100, maximum: 599, description: 'Exact HTTP status required (kind url); default any 200 to 399.'})),
      contains: Type.Optional(Type.String({maxLength: 4096, description: 'Substring required in the URL body or file text (first or last 64 KB).'})),
      path: Type.Optional(Type.String({maxLength: 1024, description: 'File path relative to the working directory or absolute (kind file or text).'})),
    }),
    async execute(_id: string, params: any, signal?: AbortSignal, _update?: unknown, ctx?: any) {
      const started = Date.now();
      let spec: WaitSpec;
      try { spec = waitSpec(params, ctx?.cwd); }
      catch (error: any) {
        if (!(error instanceof WaitInputError)) throw error;
        return {isError: true, content: [{type: 'text' as const, text: `invalid parameters: ${error.message}`}],
          details: {kind: typeof params?.kind === 'string' ? params.kind : 'unknown', ready: false, elapsedMs: 0, attempts: 0}};
      }
      const kind = spec.kind;
      try {
        const outcome = await waitLoop(spec, signal);
        const details = {kind, ready: outcome.ready, elapsedMs: outcome.elapsedMs, attempts: outcome.attempts};
        if (outcome.ready)
          return {content: [{type: 'text' as const, text: `ready after ${waitSeconds(outcome.elapsedMs)} s: ${outcome.summary}${outcome.detail ? `\n${outcome.detail}` : ''}`}], details};
        return {isError: true, content: [{type: 'text' as const, text: `not ready after ${waitSeconds(outcome.elapsedMs)} s: ${outcome.reason} (last probe)`}], details};
      } catch (error: any) {
        const elapsedMs = Date.now() - started;
        if (error instanceof WaitRefusal)
          return {isError: true, content: [{type: 'text' as const, text: `invalid parameters: ${error.message}`}],
            details: {kind, ready: false, elapsedMs: 0, attempts: 0}};
        if (signal?.aborted || error?.message === 'Cancelled')
          return {isError: true, content: [{type: 'text' as const, text: `cancelled after ${waitSeconds(elapsedMs)} s: waiting stopped by the caller`}],
            details: {kind, ready: false, elapsedMs, attempts: error?.attempts ?? 0}};
        throw error;
      }
    },
  });
  if (disabled() && process.env.PI_SUBAGENT_CHILD !== '1') return;
  pi.on?.('tool_result',async (event:any,ctx:any)=>{
    const file=event.input?.path;
    if(disabled() || event.isError || !['write','edit'].includes(event.toolName) || typeof file!=='string' || file.length>1024 || !/\.svg$/i.test(file) || /(?:^|[\\/])(?:node_modules|vendor|dist|build|coverage|fixtures?|generated|backups|\.git)(?:[\\/]|$)/i.test(file))return;
    let svgCheck:Record<string,unknown>,annotation='';
    try {
      const data=await readArtifact(file,ctx?.cwd,TEXT_LIMIT,false,undefined);
      const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.bytes);
      const result=await inspectSvg(source),errors=result.findings.filter(f=>f.severity==='error');
      svgCheck={status:result.status,path:file,sourceHash:result.sourceHash,counts:result.counts,errorCount:errors.reduce((n,f)=>n+f.count,0),findingKeys:errors.slice(0,3).map(f=>f.key),scope:'source-only'};
      if(errors.length)annotation=('[svg-check] Saved SVG source needs review: '+errors.slice(0,3).map(f=>`${f.key}: ${f.message}`).join(' ')+' Inspect the complete file; rendered appearance remains unverified.').slice(0,600);
      // Review findings (clipped art, missing viewBox, hard-coded icon colour, bloat, active content) share the
      // receipt's 600-character budget: they fill what the structural note leaves, and never add noise beyond it.
      const quality=reviewSvg(source,{name:file}).findings.filter(f=>f.severity!=='low'&&!errors.some(e=>e.key===f.rule)).slice(0,2);
      const room=600-annotation.length-(annotation?1:0);
      if(quality.length&&room>=140){
        const review='[svg-review] '+quality.map(f=>`${f.rule}: ${f.message} ${f.fix}`).join(' ');
        const hint=' svg_inspect({action:"review"}) has the full report.';
        annotation=(annotation+(annotation?' ':'')+(review.length+hint.length<=room?review+hint:review.slice(0,Math.max(0,room-hint.length-1)).trimEnd()+'…'+hint)).slice(0,600);
      }
    }catch{
      // An unavailable/oversize/unstable file is not a successful check. Keep
      // original mutation success intact and never echo filesystem diagnostics.
      svgCheck={status:'unavailable',path:file,scope:'source-only',reason:'Complete stable SVG source could not be inspected within the workspace and parser limits.'};
    }
    return {content:annotation?[...(Array.isArray(event.content)?event.content:[]),{type:'text',text:annotation}]:event.content,details:{...event.details,svgCheck}};
  });
}
