import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renameReplacing } from '../core/coding-agent/src/utils/platform-fs.js';

export function createDiagnosticsLog(dir, { maxBytes = 512 * 1024, now = () => new Date(), home = os.homedir() } = {}) {
  const file = path.join(dir, 'diagnostics.log');
  return {
    path: file,
    write(kind, detail) {
      try {
        let value = detail instanceof Error ? detail.stack || String(detail) : String(detail);
        value = value.replace(/\b(sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{12,}/g, '[redacted]')
          .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
          .replace(/\b(authorization|api[-_]?key|token|password|secret)(["'\s:=]+)(?!(?:bearer|basic)\s|\[redacted\])[^\s"',;]{6,}/gi, '$1$2[redacted]');
        if (home) value = value.split(home).join('~');
        value = value.replace(/[\r\n]+/g, ' | ').replace(/\t/g, ' ').slice(0, 2000);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { if (fs.statSync(file).size > maxBytes) renameReplacing(file, `${file}.1`); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        fs.appendFileSync(file, `${now().toISOString()}\t${kind}\t${value}\n`, { mode: 0o600 });
      } catch {}
    },
  };
}
