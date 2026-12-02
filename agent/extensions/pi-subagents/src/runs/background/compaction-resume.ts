import { join } from "node:path";
import { readStatus } from "../../shared/utils.ts";
import { integratedHandoffChildren, parallelHandoffPath, readParallelHandoffManifest } from "../shared/parallel-handoff.ts";
import { listAsyncRuns } from "./async-status.ts";
import { readRecentTerminalRunIndex } from "./terminal-run-index.ts";

interface ResumeRun {
	agent: string;
	id: string;
	startedAt: number;
	sessionId: string;
	status: string;
}

interface ResumeHandoff {
	path: string;
	children: number;
	changed: number;
	sessionId: string;
	resolved: boolean;
}

function formatCappedList<T>(items: readonly T[], format: (item: T) => string): string {
	const limit = 6;
	const lines = items.slice(0, limit).map(format);
	if (items.length > limit) lines.push(`and ${items.length - limit} more`);
	return lines.join("; ");
}

export function buildCompactionResume(input: {
	runs: readonly ResumeRun[];
	handoffs: readonly ResumeHandoff[];
	now: number;
	sessionId: string;
}): string {
	const { runs, handoffs, now, sessionId } = input;
	const active = runs.filter((run) => run.sessionId === sessionId && (run.status === "queued" || run.status === "running"));
	const pending = handoffs.filter((handoff) => handoff.sessionId === sessionId && !handoff.resolved);
	const lines: string[] = [];
	if (active.length) {
		lines.push(`Still out: ${formatCappedList(active, (run) => `${run.agent} (${run.id}, ${Math.max(0, Math.round((now - run.startedAt) / 60_000))} min)`)}`);
	}
	if (pending.length) {
		lines.push(`Worktree hand-offs not integrated: ${formatCappedList(pending, (handoff) => `${handoff.path} (${handoff.children} children, ${handoff.changed} changed)`)}`);
	}
	if (active.length && pending.length) lines.push("Use bg_wait for the first, worktree.integrate (check, then apply) for the second.");
	else if (active.length) lines.push("Use bg_wait.");
	else if (pending.length) lines.push("Use worktree.integrate (check, then apply).");
	return lines.join("\n");
}

export function collectCompactionResume(input: {
	asyncDirRoot: string;
	sessionId: string | null;
	now: number;
}): string {
	const { asyncDirRoot, sessionId, now } = input;
	if (!sessionId) return "";
	try {
		const active = listAsyncRuns(asyncDirRoot, { sessionId, states: ["queued", "running"], now: () => now, includeNested: false, reconcile: false });
		const runs = active.map((run) => {
			const step = run.steps.find((step) => step.status === "running") ?? run.steps[0];
			return { agent: step?.agent ?? run.mode, id: run.id, startedAt: run.startedAt, sessionId, status: run.state };
		});
		const handoffs: ResumeHandoff[] = [];
		// Dismissing a run from the fleet does not resolve its worktree hand-off.
		for (const runId of readRecentTerminalRunIndex(asyncDirRoot, { sessionId })) {
			// One unreadable hand-off must not hide the others.
			try {
			const asyncDir = join(asyncDirRoot, runId);
			const status = readStatus(asyncDir);
			const reference = status?.parallelHandoff;
			if (!reference || status.sessionId !== sessionId || status.state === "queued" || status.state === "running") continue;
			if (reference.path !== parallelHandoffPath(asyncDir)) throw new Error("Unexpected async handoff path.");
			const manifest = readParallelHandoffManifest(reference.path);
			if (!manifest) continue;
			if (manifest.runId !== runId || manifest.source !== "async") throw new Error("Async handoff identity does not match its run.");
			if (manifest.mode === "single") continue;
			// Discard rewrites the stored cleanup tasks. Ordinary launch cleanup can also
			// remove worktrees, so compare against the original persisted reference.
			const discarded = reference.cleanupState === "partial" && manifest.groups.every((group) => group.cleanup.state === "complete");
			const children = manifest.groups.flatMap((group) => group.children);
			const changed = children.filter((child) => child.patch.changed);
			// Applying some children leaves the rest open, so the hand-off stays listed.
			const applied = integratedHandoffChildren(manifest);
			handoffs.push({
				path: reference.path,
				children: children.length,
				changed: changed.length,
				sessionId,
				resolved: Boolean(manifest.merge || discarded || changed.every((child) => applied.has(child.index))),
			});
			} catch { continue; }
		}
		return buildCompactionResume({ runs, handoffs, now, sessionId });
	} catch {
		return "";
	}
}
