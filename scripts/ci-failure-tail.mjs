import fs from 'node:fs';

const maxBytes = 59_000;
const escapeMessage = value => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(maxBytes, size));
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    let start = 0;
    // A byte-limited read can start inside a UTF-8 character.
    while (start < bytes && (buffer[start] & 0xc0) === 0x80) start++;
    return buffer.toString('utf8', start, bytes).replace(/\r?\n$/, '').split('\n').slice(-60).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

const [title, file] = process.argv.slice(2);
if (process.argv.length !== 4 || !title || !file || Buffer.byteLength(title) > 500) {
  console.error('Usage: node scripts/ci-failure-tail.mjs <step title> <log file>');
  process.exitCode = 1;
} else {
  let tail;
  try {
    tail = readTail(file) || 'The step produced no output.';
  } catch (error) {
    tail = `Could not read the step log (${error.code ?? 'unknown error'}).`;
    process.exitCode = 1;
  }
  const chars = Array.from(tail);
  let start = chars.length, bytes = 0;
  while (start > 0) {
    bytes += Buffer.byteLength(escapeMessage(chars[start - 1]));
    if (bytes > maxBytes) break;
    start--;
  }
  const escapedTitle = escapeMessage(title).replaceAll(':', '%3A').replaceAll(',', '%2C');
  console.log(`::error title=${escapedTitle}::${escapeMessage(chars.slice(start).join(''))}`);
}
