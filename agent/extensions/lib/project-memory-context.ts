/** Session-scoped access to the existing vector-memory extension. No second
 * store, embedder or retrieval implementation lives in consumers. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionObservability } from './session-observability.ts';
import { wantsNoObserver } from './session-observer.ts';
import { promptRequestFocus } from './prompt-interpretation.ts';
import { isValidProjectId, projectsDir } from './project-identity.ts';
import type { RetrievalRole } from './project-memory-retrieve.ts';
import { raceWithAbortSignal } from '@yunuspi/ai/utils/abort';

export const PROJECT_MEMORY_RECALL = Symbol.for('yunus-pi.project-memory-recall.v1');
export type ProjectMemoryRecall = (cwd: string, query: string, role: RetrievalRole, signal: AbortSignal, background?: boolean) => Promise<string>;

/** Read-only recall for one project that is not the session's, registered by the same extension as PROJECT_MEMORY_RECALL.
 * The provider opens the project's own store read-only: it must never switch the session's project or write to it.
 * `ownText` is the session's own block, so a chunk it already cites is not repeated. */
export const PROJECT_MEMORY_PROJECT_RECALL = Symbol.for('yunus-pi.project-memory-project-recall.v1');
export type ProjectMemoryProjectRecall = (project: KnownProject, query: string, role: RetrievalRole, signal: AbortSignal, background?: boolean, ownText?: Promise<string>) => Promise<string>;

/** A project the registry already knows: its memory database is `<projectsDir>/<id>/memory.sqlite`. */
export interface KnownProject {
  id: string;
  /** Folder name the owner would say in a message. */
  name: string;
  /** Canonical project folder (a registry root that still exists). */
  dir: string;
}

/** Ceiling for the whole recalled text, one project or two. A single project's recall stays below it (five hits of at
 * most 750 characters plus the header), so following a named project never shortens the session's own recall. */
export const PROJECT_RECALL_CHARS = 6_000;

const MAX_REQUEST_CHARS = 20_000;
const REQUEST_WORDS = /[\p{L}\p{N}][\p{L}\p{N}._-]*/gu;
/** Absolute (POSIX or drive-letter) or home-relative path written in the message. */
const REQUEST_PATHS = /(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]|~|\/)[^\s"'`<>()[\]{}]*/g;

/** Projects the registry has seen, newest root first, deduplicated by id. Unreadable or missing roots are skipped. */
export function knownProjects(env: Record<string, string | undefined> = process.env): KnownProject[] {
  let registry: { version?: unknown; keys?: unknown };
  try {
    registry = JSON.parse(fs.readFileSync(path.join(projectsDir(env), 'registry.json'), 'utf8'));
  } catch {
    return [];
  }
  if (registry?.version !== 1 || !registry.keys || typeof registry.keys !== 'object') return [];
  const seen = new Set<string>(), found: KnownProject[] = [];
  for (const entry of Object.values(registry.keys as Record<string, unknown>)) {
    const id = (entry as { id?: unknown })?.id;
    if (typeof id !== 'string' || !isValidProjectId(id) || seen.has(id)) continue;
    const roots = (entry as { roots?: unknown }).roots;
    for (const root of Array.isArray(roots) ? roots : []) {
      if (typeof root !== 'string' || !path.isAbsolute(root) || !isDirectory(root)) continue;
      seen.add(id);
      found.push({ id, name: path.basename(root), dir: path.resolve(root) });
      break;
    }
  }
  return found;
}

/**
 * The one known project a message names: its folder name as a whole word anywhere, or an absolute (or `~`-relative)
 * path inside its folder. The session's own project never counts -- its recall already runs first. A name two projects
 * share, or a path that only looks like one (traversal, a missing folder, an unrelated path), names nothing.
 */
export function namedProject(request: string, cwd: string, known: readonly KnownProject[] = knownProjects()): KnownProject | undefined {
  if (!known.length) return undefined;
  const text = promptRequestFocus(request).slice(0, MAX_REQUEST_CHARS);
  const session = canonical(cwd);
  const at: Array<{ index: number; project: KnownProject }> = [];
  // A path is matched as a path only: its segments must not double as folder names ("/tmp/atlas" is not the atlas project).
  const paths: Array<{ index: number; path: string }> = [];
  const masked = text.replace(REQUEST_PATHS, (raw, index: number) => {
    paths.push({ index, path: raw });
    return ' '.repeat(raw.length);
  });
  for (const match of masked.matchAll(REQUEST_WORDS)) {
    const word = match[0].toLowerCase();
    const project = word.length >= 2 ? onlyProject(known.filter((entry) => entry.name.toLowerCase() === word), session) : undefined;
    if (project) at.push({ index: match.index ?? 0, project });
  }
  for (const written of paths) {
    const target = absolutePath(written.path);
    if (!target) continue;
    const project = onlyProject(known.filter((entry) => within(entry.dir, target)), session);
    if (project) at.push({ index: written.index, project });
  }
  at.sort((a, b) => a.index - b.index);
  return at[0]?.project;
}

export async function recallProjectContext(
  cwd: string,
  request: string,
  role: RetrievalRole,
  signal?: AbortSignal,
  options: { background?: boolean; env?: Record<string, string | undefined> } = {},
): Promise<string> {
  const recall = sessionObservability()[PROJECT_MEMORY_RECALL] as ProjectMemoryRecall | undefined;
  const query = promptRequestFocus(request).replace(/\s+/g, ' ').trim().slice(0, 512);
  if (!recall || query.length < 16 || signal?.aborted || wantsNoObserver(request)) return '';
  const projectRecall = sessionObservability()[PROJECT_MEMORY_PROJECT_RECALL] as ProjectMemoryProjectRecall | undefined;
  const named = projectRecall ? namedProject(request, cwd, knownProjects(options.env)) : undefined;
  const deadline = AbortSignal.timeout(options.background ? 9000 : 1200);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const run = (call: () => Promise<string>) => raceWithAbortSignal(Promise.resolve().then(() => {
    bounded.throwIfAborted();
    return call();
  }), bounded).catch(() => '');
  // Optional recall never holds a foreground request behind a stuck helper; both projects share one deadline.
  const ownRecall = run(() => recall(cwd, query, role, bounded, options.background));
  const [own, extra] = await Promise.all([
    ownRecall,
    named && projectRecall ? run(() => projectRecall(named, query, role, bounded, options.background, ownRecall)) : Promise.resolve(''),
  ]);
  if (bounded.aborted) return '';
  return capRecall([text(own), text(extra)]);
}

/** The session's own recall first, then the named project's, under one size ceiling. */
function capRecall(parts: string[]): string {
  const combined = parts.filter(Boolean).join('\n');
  if (combined.length <= PROJECT_RECALL_CHARS) return combined;
  const cut = combined.lastIndexOf('\n', PROJECT_RECALL_CHARS);
  return combined.slice(0, cut > 0 ? cut : PROJECT_RECALL_CHARS);
}

/** Exactly one distinct project, and not the session's own; otherwise nothing. */
function onlyProject(matches: readonly KnownProject[], session: string): KnownProject | undefined {
  if (new Set(matches.map((entry) => entry.id)).size !== 1) return undefined;
  const [project] = matches;
  return within(project.dir, session) ? undefined : project;
}

function absolutePath(raw: string): string | undefined {
  let value = raw.replace(/[.,;:!?]+$/, '');
  if (value === '~') value = os.homedir();
  else if (value.startsWith('~/')) value = path.join(os.homedir(), value.slice(2));
  if (!path.isAbsolute(value)) return undefined;
  return path.resolve(value);
}

/** `target` is the folder or inside it. */
function within(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function canonical(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
