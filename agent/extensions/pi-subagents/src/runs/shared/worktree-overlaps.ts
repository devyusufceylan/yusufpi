export interface WorktreeOverlap {
	path: string;
	tasks: number[];
}

export function findWorktreeOverlaps(children: ReadonlyArray<{ index: number; changedFiles: readonly string[] }>): WorktreeOverlap[] {
	const byPath = new Map<string, Set<number>>();
	for (const child of children) {
		for (const file of child.changedFiles) {
			const tasks = byPath.get(file) ?? new Set<number>();
			tasks.add(child.index + 1);
			byPath.set(file, tasks);
		}
	}
	return [...byPath].filter(([, tasks]) => tasks.size > 1).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
		.map(([path, tasks]) => ({ path, tasks: [...tasks].sort((a, b) => a - b) }));
}

export function formatWorktreePath(file: string): string {
	return /[\x00-\x1f\x7f;]/.test(file) ? JSON.stringify(file) : file;
}

export function formatWorktreeOverlaps(overlaps: readonly WorktreeOverlap[]): string {
	if (!overlaps.length) return '';
	const paths = overlaps.slice(0, 12).map(({ path, tasks }) => `${formatWorktreePath(path)} (${tasks.map(task => `Task ${task}`).join(', ')})`);
	if (overlaps.length > 12) paths.push(`and ${overlaps.length - 12} more`);
	return `Changed by more than one child (integrate these by hand or in order): ${paths.join('; ')}`;
}
