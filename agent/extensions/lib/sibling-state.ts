import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const CLAIM_TTL_MS = 30 * 60_000;
export const RECEIPT_TTL_MS = 10 * 60_000;
const MAX_CLAIMS = 512;
const MAX_RECEIPTS = 2048;

export interface ClaimOwner { sid: string; epoch: string; pid: number; startedAt: number; }
export interface FileClaim extends ClaimOwner { file: string; expiresAt: number; }
export interface Receipt { id: string; root: string; sid: string; to: string; toEpoch: string; at: number; bodyHash: string; acceptedAt: number | null; closedAt: number | null; }

/** A coordination file must be a regular file only its owner can touch. Windows has no 0600/0700 modes
 * (stat reports a fixed value) and no uid (stat reports 0); the folder's ACL is the owner boundary there. */
export function unsafeCoordinationFile(info: fs.Stats, platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): boolean {
	if (!info.isFile()) return true;
	if (platform === 'win32') return false;
	return (info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid);
}

// All writers share this transaction boundary. SQLite releases its lock on
// process exit and rolls back interrupted writes without a stale lockfile.
export function withSiblingState<T>(directory: string, run: (db: DatabaseSync) => T): T {
	const file = path.join(directory, 'coordination.sqlite');
	const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
	try {
		const info = fs.fstatSync(fd);
		if (unsafeCoordinationFile(info)) throw Error('Unsafe coordination state');
	} finally { fs.closeSync(fd); }
	const db = new DatabaseSync(file);
	try {
		db.exec('PRAGMA busy_timeout = 500; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
		db.exec(`CREATE TABLE IF NOT EXISTS claims (
			checkout TEXT NOT NULL, file TEXT NOT NULL, sid TEXT NOT NULL, epoch TEXT NOT NULL,
			pid INTEGER NOT NULL, startedAt REAL NOT NULL, expiresAt INTEGER NOT NULL,
			PRIMARY KEY (checkout, file)
		);
		CREATE TABLE IF NOT EXISTS receipts (
			id TEXT PRIMARY KEY, root TEXT NOT NULL, sid TEXT NOT NULL, toSid TEXT NOT NULL,
			toEpoch TEXT NOT NULL, at INTEGER NOT NULL, bodyHash TEXT NOT NULL,
			acceptedAt INTEGER, closedAt INTEGER
		);`);
		const result = run(db);
		db.exec('COMMIT');
		return result;
	} finally { db.close(); }
}

export function liveClaims(db: DatabaseSync, now: number, alive: (pid: number, startedAt: number) => boolean): Array<FileClaim & {checkout: string}> {
	db.prepare('DELETE FROM claims WHERE expiresAt <= ?').run(now);
	const rows = db.prepare('SELECT * FROM claims ORDER BY file, sid').all() as unknown as Array<FileClaim & {checkout: string}>;
	const liveness = new Map<string, boolean>();
	const remove = db.prepare('DELETE FROM claims WHERE checkout = ? AND file = ?');
	return rows.filter(row => {
		const processKey = `${row.pid}:${row.startedAt}`;
		if (!liveness.has(processKey)) liveness.set(processKey, alive(row.pid, row.startedAt));
		if (liveness.get(processKey)) return true;
		remove.run(row.checkout, row.file);
		return false;
	});
}

export function claimFiles(db: DatabaseSync, checkout: string, owner: ClaimOwner, files: string[], now: number, rows: ReturnType<typeof liveClaims>, overlaps: (a: string, b: string) => boolean) {
	const local = rows.filter(row => row.checkout === checkout);
	const conflict = local.find(row => row.epoch !== owner.epoch && files.some(file => overlaps(file, row.file)));
	if (conflict) return {ok: false as const, conflict: {file: conflict.file, sid: conflict.sid, expiresAt: conflict.expiresAt}};
	const owned = local.filter(row => row.epoch === owner.epoch);
	const total = new Set([...owned.map(row => row.file), ...files]).size;
	if (total > 32 || rows.length - owned.length + total > MAX_CLAIMS) return {ok: false as const};
	const expiresAt = now + CLAIM_TTL_MS;
	const upsert = db.prepare(`INSERT INTO claims VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(checkout, file) DO UPDATE SET expiresAt = excluded.expiresAt`);
	for (const file of files) upsert.run(checkout, file, owner.sid, owner.epoch, owner.pid, owner.startedAt, expiresAt);
	return {ok: true as const, files, expiresAt};
}

export function releaseClaims(db: DatabaseSync, epoch: string, files?: string[]): number {
	if (!files) return Number(db.prepare('DELETE FROM claims WHERE epoch = ?').run(epoch).changes);
	const remove = db.prepare('DELETE FROM claims WHERE epoch = ? AND file = ?');
	return files.reduce((count, file) => count + Number(remove.run(epoch, file).changes), 0);
}

export function pruneReceipts(db: DatabaseSync, now: number) {
	db.prepare('DELETE FROM receipts WHERE at <= ?').run(now - RECEIPT_TTL_MS);
}

export function getReceipt(db: DatabaseSync, id: string, root: string, sid: string): Receipt | undefined {
	return db.prepare('SELECT id, root, sid, toSid AS "to", toEpoch, at, bodyHash, acceptedAt, closedAt FROM receipts WHERE id = ? AND root = ? AND sid = ?').get(id, root, sid) as unknown as Receipt | undefined;
}

export function queueReceipt(db: DatabaseSync, receipt: Omit<Receipt, 'acceptedAt' | 'closedAt'>): boolean {
	if (Number(db.prepare('SELECT count(*) AS n FROM receipts').get()?.n) >= MAX_RECEIPTS) return false;
	// A negative closedAt marks a reserved receipt whose publication is unconfirmed.
	db.prepare('INSERT INTO receipts (id, root, sid, toSid, toEpoch, at, bodyHash, closedAt) VALUES (?, ?, ?, ?, ?, ?, ?, -1)').run(receipt.id, receipt.root, receipt.sid, receipt.to, receipt.toEpoch, receipt.at, receipt.bodyHash);
	return true;
}

export function publishReceipt(db: DatabaseSync, receipt: Receipt) {
	db.prepare('UPDATE receipts SET closedAt = NULL WHERE id = ? AND closedAt = -1').run(receipt.id);
}

export function discardReceipt(db: DatabaseSync, receipt: Receipt) {
	db.prepare('DELETE FROM receipts WHERE id = ? AND root = ? AND sid = ? AND at = ? AND acceptedAt IS NULL').run(receipt.id, receipt.root, receipt.sid, receipt.at);
}

export function acceptReceipt(db: DatabaseSync, id: string, root: string, sid: string, toEpoch: string, now: number) {
	db.prepare('UPDATE receipts SET acceptedAt = ? WHERE id = ? AND root = ? AND sid = ? AND toEpoch = ? AND acceptedAt IS NULL').run(now, id, root, sid, toEpoch);
}

export function closeReceipts(db: DatabaseSync, epoch: string, now: number) {
	db.prepare('UPDATE receipts SET closedAt = ? WHERE toEpoch = ? AND acceptedAt IS NULL AND closedAt IS NULL').run(now, epoch);
}
