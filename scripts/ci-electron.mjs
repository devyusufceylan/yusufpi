// CI helpers for the pinned Electron runtime.
//   version                         print the Electron version pinned in package-lock.json (the cache key part)
//   check-windows <scratch> <arch>  assert the Electron the installer smoke kept is a PE binary built for x64 or arm64
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const machines = { x64: 0x8664, arm64: 0xaa64 };
const [command, scratch, arch] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (command === 'version' && process.argv.length === 3) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const version = lock.packages?.['node_modules/electron']?.version;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail(`package-lock.json has no pinned Electron version (found ${version})`);
  console.log(version);
} else if (command === 'check-windows' && process.argv.length === 5 && scratch && machines[arch]) {
  const binary = path.join(scratch, 'home', '.pi', 'agent', 'runtime', 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(binary)) fail(`Electron binary not found: ${binary}`);
  const header = Buffer.alloc(0x40);
  const fd = fs.openSync(binary, 'r');
  let machine;
  try {
    fs.readSync(fd, header, 0, header.length, 0);
    const peOffset = header.readUInt32LE(0x3c);
    const pe = Buffer.alloc(6);
    fs.readSync(fd, pe, 0, pe.length, peOffset);
    if (header.toString('latin1', 0, 2) !== 'MZ' || pe.toString('latin1', 0, 4) !== 'PE\0\0') fail(`Not a PE executable: ${binary}`);
    machine = pe.readUInt16LE(4);
  } finally {
    fs.closeSync(fd);
  }
  console.log(`${binary}: machine 0x${machine.toString(16)}`);
  if (machine !== machines[arch]) fail(`Expected a ${arch} Electron build (0x${machines[arch].toString(16)})`);
} else {
  fail('Usage: node scripts/ci-electron.mjs version | check-windows <scratch> <x64|arm64>');
}
