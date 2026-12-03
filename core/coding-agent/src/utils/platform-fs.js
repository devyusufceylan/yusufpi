/** The places where saving and checking files differs between operating systems. */
import fs from "node:fs";
/**
 * Persist a directory entry after a file in it was created or renamed.
 *
 * Windows has no equivalent: flushing needs a handle with write access, a
 * directory cannot be opened with one, and fsync fails with EPERM. NTFS
 * journals the entry itself, so there is nothing to do there.
 */
export function syncDirectory(path) {
    if (process.platform === "win32") return;
    const fd = fs.openSync(path, "r");
    try {
        fs.fsyncSync(fd);
    }
    finally {
        // fsync is the commit point: a close error after it must not undo the write.
        try { fs.closeSync(fd); }
        catch (error) { console.warn(`Directory close failed: ${error.message}`); }
    }
}
/**
 * True when the permission bits in `mask` or the owner say someone else can get
 * at this entry. Windows reports fixed bits (0o666 or 0o444) and no owner; the
 * folder's ACL is the boundary there, so the answer is always false.
 */
export function reachableByOthers(stat, mask = 0o077) {
    if (process.platform === "win32") return false;
    return (Number(stat.mode) & mask) !== 0 ||
        (typeof process.getuid === "function" && Number(stat.uid) !== process.getuid());
}
const SHARING_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
/**
 * Rename over a file. Windows refuses while another process (antivirus, indexer,
 * a reader) briefly holds the target open, so that case is retried for under a second.
 */
export function renameReplacing(from, to) {
    for (let attempt = 1;; attempt++) {
        try {
            fs.renameSync(from, to);
            return;
        }
        catch (error) {
            if (process.platform !== "win32" || !SHARING_ERRORS.has(error.code) || attempt === 10) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt);
        }
    }
}
