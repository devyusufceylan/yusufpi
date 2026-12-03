import { spawn, type ChildProcess } from "node:child_process";

// Live handles avoid PID reuse and keep cancellation scoped to the owning session.
const controllers = new Map<string, Set<AbortController>>();
export async function withSessionSignal<T>(sessionId: string | undefined, signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
	if (!sessionId) return run(signal);
	const controller = new AbortController();
	let active = controllers.get(sessionId);
	if (!active) controllers.set(sessionId, active = new Set());
	active.add(controller);
	try { return await run(AbortSignal.any([signal, controller.signal])); }
	finally {
		active.delete(controller);
		if (!active.size && controllers.get(sessionId) === active) controllers.delete(sessionId);
	}
}
const children = new Map<string, Set<ChildProcess>>();
export function trackSessionChild(sessionId: string | undefined, child: ChildProcess): void {
	if (!sessionId || !child.pid) return;
	let owned = children.get(sessionId);
	if (!owned) children.set(sessionId, owned = new Set());
	owned.add(child);
	child.once("close", () => {
		owned.delete(child);
		if (!owned.size && children.get(sessionId) === owned) children.delete(sessionId);
	});
}
export async function stopSessionChildren(sessionId: string): Promise<void> {
	for (const controller of controllers.get(sessionId) ?? []) controller.abort(new Error("Session stopped."));
	const owned = [...(children.get(sessionId) ?? [])];
	await Promise.all(owned.map(async child => {
		if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
		if (process.platform === "win32") {
			await new Promise<void>(resolve => {
				const killer = spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
				killer.once("error", () => resolve()); killer.once("close", () => resolve());
			});
		} else {
			try { process.kill(-child.pid, "SIGKILL"); }
			catch { try { child.kill("SIGKILL"); } catch { /* already exited */ } }
		}
	}));
}
