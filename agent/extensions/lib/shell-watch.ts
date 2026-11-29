/**
 * Two observations about managed shells, decided here as pure logic.
 *
 * The caller reads the clock, the managed-job registry and the machine's load,
 * then passes them in. Nothing here schedules, sleeps or reads a file: a note
 * is returned for the caller to append to a tool result, or it is not.
 *
 *   1. STALE BACKGROUND SHELL — a managed job still running after 10 minutes
 *      with no output for 5 has probably hung (or is known to be quiet).
 *      One line, once per job per 15 minutes, never for the job the model
 *      just inspected in the same call.
 *   2. LOAD GUARD — a heavy command that starts while the 1-minute load is
 *      twice the core count will slow everything sharing the machine.
 *      One line per session per 10 minutes.
 *
 * Both run in main sessions and subagent children. PI_SHELL_WATCH=0 turns
 * both off. The caller wraps every call in try/catch so a failure here can
 * never break a tool result.
 */

import { redactSecrets } from "./memory-redaction.ts";

/** A job has to have run this long before it can be called stale. */
export const STALE_AFTER_MS = 10 * 60_000;
/** Its output has to have been quiet at least this long. */
export const QUIET_AFTER_MS = 5 * 60_000;
/** The same job is mentioned at most once in this window. */
export const STALE_REPEAT_MS = 15 * 60_000;
/** The load guard speaks at most once per session in this window. */
export const LOAD_REPEAT_MS = 10 * 60_000;
/** Load at or above this multiple of the core count is a warning. */
export const LOAD_PER_CORE = 2;

/** The part of a managed job the watch needs; managed-bash keeps the record. */
export interface WatchJob {
	id: string;
	command: string;
	state: string;
	startedAt: number;
	lastOutputAt: number;
}

/** PI_SHELL_WATCH=0 disables both notes; anything else (or unset) leaves them on. */
export function shellWatchEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return env.PI_SHELL_WATCH !== "0";
}

function minutes(ms: number): number {
	return Math.floor(Math.max(0, ms) / 60_000);
}

/** First 60 characters of the command, redacted first so a cut cannot expose a secret half. */
function commandPreview(command: string, env?: Record<string, string | undefined>): string {
	let safe = command;
	try {
		safe = redactSecrets(command, env ?? process.env);
	} catch {
		/* keep the raw command rather than lose the note */
	}
	return safe.replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Running at least 10 minutes with no output for at least 5. */
export function isStaleJob(job: WatchJob, now: number): boolean {
	return job.state === "running" &&
		now - job.startedAt >= STALE_AFTER_MS &&
		now - job.lastOutputAt >= QUIET_AFTER_MS;
}

/** The stale note for one job. Text is fixed by design; only the numbers vary. */
export function staleJobNote(job: WatchJob, now: number, env?: Record<string, string | undefined>): string {
	const running = minutes(now - job.startedAt);
	const quiet = minutes(now - job.lastOutputAt);
	return `[managed bash] job ${job.id} (${commandPreview(job.command, env)}): running ${String(running)} min, no new output for ${String(quiet)} min. Look at its log once; stop it if it hangs, or leave it if it is known to be quiet.`;
}

/** Resolve a load reading, tolerating a throwing reader and non-finite values. */
export function resolveLoad(load: number | (() => number) | undefined): number | undefined {
	try {
		const value = typeof load === "function" ? load() : load;
		return typeof value === "number" && Number.isFinite(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

/** True only for a real, high reading: loadavg reports 0 where it is unsupported. */
export function isLoadHigh(load: number | (() => number) | undefined, cores: number): boolean {
	const value = resolveLoad(load);
	return value !== undefined && value > 0 && cores > 0 && value >= LOAD_PER_CORE * cores;
}

/** The load note, or undefined when the machine is not over its budget. */
export function loadGuardNote(load: number | (() => number) | undefined, cores: number): string | undefined {
	if (!isLoadHigh(load, cores)) return undefined;
	const value = resolveLoad(load) as number;
	return `[managed bash] machine load is ${String(Math.round(value))} on ${String(cores)} cores: run one heavy job at a time (nice -n 10) and bound it.`;
}

/** One segment of a shell command line: the tokens between unquoted chain operators. */
function splitSegments(command: string): string[][] {
	const segments: string[][] = [];
	let words: string[] = [];
	let word = "";
	let quoted: "'" | '"' | undefined;
	let open = false;
	const flushWord = () => {
		if (open) {
			words.push(word);
			word = "";
			open = false;
		}
	};
	const flushSegment = () => {
		flushWord();
		if (words.length) segments.push(words);
		words = [];
	};
	for (let index = 0; index < command.length;) {
		const char = command[index];
		if (quoted) {
			if (char === "\\" && quoted === '"' && index + 1 < command.length) {
				word += command[index + 1];
				open = true;
				index += 2;
				continue;
			}
			if (char === quoted) {
				quoted = undefined;
				index += 1;
				continue;
			}
			word += char;
			open = true;
			index += 1;
			continue;
		}
		if (char === "'" || char === '"') {
			quoted = char;
			open = true;
			index += 1;
			continue;
		}
		if (char === "\\") {
			if (index + 1 < command.length) {
				word += command[index + 1];
				open = true;
				index += 2;
			} else index += 1;
			continue;
		}
		if (char === " " || char === "\t" || char === "\r") {
			flushWord();
			index += 1;
			continue;
		}
		if (char === "\n" || char === ";" || char === "|" || char === "&" || char === "(" || char === ")") {
			flushSegment();
			// `&&` and `||` are one operator, not two empty segments.
			if ((char === "&" || char === "|") && command[index + 1] === char) index += 1;
			index += 1;
			continue;
		}
		word += char;
		open = true;
		index += 1;
	}
	flushSegment();
	return segments;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Skip flags from `index`, consuming the value of a flag that takes one. */
function skipFlags(words: string[], index: number, valueFlags: ReadonlySet<string>): number {
	while (index < words.length) {
		const token = words[index];
		if (!token.startsWith("-") || token === "-") break;
		index += 1;
		if (valueFlags.has(token) && index < words.length) index += 1;
	}
	return index;
}

function basename(word: string): string {
	return word.slice(word.lastIndexOf("/") + 1).toLowerCase();
}

/**
 * The command name and its arguments, after `VAR=x`, wrappers (`sudo`, `nice`,
 * `timeout`, `env`, `npx`, …) and their flags. Quoted argument text stays an
 * argument, so `echo "npm test"` names `echo`, not `npm`.
 */
function commandWords(words: string[]): [string, ...string[]] | undefined {
	let index = 0;
	while (index < words.length) {
		const token = words[index];
		if (ASSIGNMENT.test(token)) {
			index += 1;
			continue;
		}
		const name = basename(token);
		if (name === "sudo") {
			index = skipFlags(words, index + 1, new Set(["-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U", "-D"]));
			continue;
		}
		if (name === "env") {
			index += 1;
			while (index < words.length && (ASSIGNMENT.test(words[index]) || words[index].startsWith("-"))) {
				const flag = words[index];
				index += 1;
				if ((flag === "-u" || flag === "-C" || flag === "-S") && index < words.length) index += 1;
			}
			continue;
		}
		if (name === "nice" || name === "ionice" || name === "stdbuf") {
			index = skipFlags(words, index + 1, new Set(["-n", "-c", "-p", "-i", "-o", "-e"]));
			continue;
		}
		if (name === "timeout") {
			index = skipFlags(words, index + 1, new Set(["-s", "-k"]));
			if (index < words.length) index += 1; // the duration
			continue;
		}
		if (name === "time" || name === "command" || name === "exec" || name === "nohup" || name === "builtin") {
			index = skipFlags(words, index + 1, new Set());
			continue;
		}
		if (name === "npx" || name === "npx.cmd" || name === "pnpx") {
			index = skipFlags(words, index + 1, new Set(["-p", "--package"]));
			if (index >= words.length) return undefined;
			return [basename(words[index]), ...words.slice(index + 1)];
		}
		return [name, ...words.slice(index + 1)];
	}
	return undefined;
}

function firstPositional(args: readonly string[]): string | undefined {
	return args.find((arg) => arg !== "" && !arg.startsWith("-"));
}

const PYTHON = /^python(?:\d+(?:\.\d+)?)?$/;

/**
 * True when a chain segment starts a known heavy build, test or media command.
 * Only command words count: `echo npm test`, `grep "ffmpeg"` and a quoted
 * `printf 'npm run build'` start a light command and are not heavy.
 */
export function isHeavyCommand(command: string): boolean {
	if (typeof command !== "string" || !command.trim()) return false;
	for (const words of splitSegments(command)) {
		const parsed = commandWords(words);
		if (!parsed) continue;
		const [name, ...args] = parsed;
		const sub = firstPositional(args);
		switch (name) {
			case "npm":
			case "pnpm":
			case "yarn": {
				if (sub === "test") return true;
				const runAt = args.indexOf("run");
				if (runAt >= 0 && firstPositional(args.slice(runAt + 1)) === "build") return true;
				break;
			}
			case "node":
			case "nodejs":
				if (args.some((arg) => arg === "--test" || arg.startsWith("--test="))) return true;
				break;
			case "pytest":
			case "tsc":
			case "ffmpeg":
			case "blender":
			case "remotion":
				return true;
			case "vite":
			case "next":
				if (sub === "build") return true;
				break;
			case "webpack":
				return true;
			case "cargo":
			case "go":
			case "mvn":
			case "gradle":
			case "gradlew":
				if (sub === "build" || sub === "test") return true;
				break;
			case "docker":
				if (sub === "build") return true;
				break;
			default:
				if (PYTHON.test(name) && args[0] === "-m" && args[1] === "pytest") return true;
		}
	}
	return false;
}

export interface StaleQuery {
	now: number;
	jobs: Iterable<WatchJob>;
	/** Jobs the model inspected in the same call; they are never mentioned back to it. */
	askedJobIds?: Iterable<string>;
	/** Redaction environment for the quoted command; defaults to process.env. */
	env?: Record<string, string | undefined>;
}

export interface LoadQuery {
	now: number;
	/** The 1-minute load, or a reader for it; a throwing reader says nothing. */
	load: number | (() => number) | undefined;
	cores: number;
	sessionKey?: string;
}

/** Stateful windows over the pure decisions above. One instance per process. */
export class ShellWatch {
	private readonly staleAt = new Map<string, number>();
	private readonly loadAt = new Map<string, number>();

	/** Stale jobs to mention now, at most one line per job, each once per 15 minutes. */
	staleNotes({ now, jobs, askedJobIds, env }: StaleQuery): string[] {
		const asked = askedJobIds === undefined ? undefined : new Set(askedJobIds);
		const notes: string[] = [];
		for (const job of jobs) {
			if (asked?.has(job.id) || !isStaleJob(job, now)) continue;
			const last = this.staleAt.get(job.id);
			if (last !== undefined && now - last < STALE_REPEAT_MS) continue;
			this.staleAt.set(job.id, now);
			notes.push(staleJobNote(job, now, env));
		}
		return notes;
	}

	/** The load line, once per session per 10 minutes. */
	loadNote({ now, load, cores, sessionKey = "" }: LoadQuery): string | undefined {
		const note = loadGuardNote(load, cores);
		if (note === undefined) return undefined;
		const last = this.loadAt.get(sessionKey);
		if (last !== undefined && now - last < LOAD_REPEAT_MS) return undefined;
		this.loadAt.set(sessionKey, now);
		return note;
	}
}

export function createShellWatch(): ShellWatch {
	return new ShellWatch();
}
