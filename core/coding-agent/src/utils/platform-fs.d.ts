import type { BigIntStats, PathLike, Stats } from "node:fs";
/** Persist a directory entry after a create or rename. A no-op on Windows, which cannot flush a directory. */
export declare function syncDirectory(path: PathLike): void;
/** Whether the mode bits in `mask` or the owner expose the entry to others. Always false on Windows. */
export declare function reachableByOthers(stat: Stats | BigIntStats, mask?: number): boolean;
/** `renameSync` that retries brief Windows sharing errors. */
export declare function renameReplacing(from: PathLike, to: PathLike): void;
