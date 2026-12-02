/** macOS write isolation: the harness folders are made read-only for a guarded command with a Seatbelt profile
 * (`sandbox-exec -p <profile> ...`). The Linux wrapper (scripts/harness-readonly-exec.py) mounts the whole
 * filesystem read-only and rebinds everything except the protected roots writable; this profile expresses the
 * same policy by path: reads, the network and every other folder stay open, the protected roots and their
 * entries in the folders above them cannot be written, renamed or removed. */
import * as fs from "node:fs";
import * as path from "node:path";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** A path as a Seatbelt string literal. Seatbelt strings end at an unescaped quote, so a path that cannot be
 * written safely is refused rather than guessed at. */
function literal(value: string): string {
  if (!path.isAbsolute(value) || CONTROL_CHARACTERS.test(value))
    throw new Error(`Seatbelt profile needs absolute paths without control characters, got ${JSON.stringify(value)}`);
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The folders above the roots, nearest last, without "/". Renaming or removing one of them would move a
 * protected root without writing inside it. */
function ancestorsOf(roots: readonly string[]): string[] {
  const found = new Set<string>();
  for (const root of roots) {
    for (let current = path.dirname(root); current !== path.dirname(current); current = path.dirname(current)) found.add(current);
  }
  return [...found].sort();
}

/** The profile text for the given protected roots (absolute, already resolved). Pure, so Linux can test it. */
export function seatbeltProfile(roots: readonly string[]): string {
  const protectedRoots = [...new Set(roots)].sort();
  if (!protectedRoots.length) throw new Error("Seatbelt profile needs at least one protected root");
  for (const root of protectedRoots)
    if (root === path.parse(root).root) throw new Error("Seatbelt profile cannot protect the filesystem root");
  const subpaths = protectedRoots.map((root) => `(subpath ${literal(root)})`).join(" ");
  const ancestors = ancestorsOf(protectedRoots).map((folder) => `(literal ${literal(folder)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${subpaths})`,
    `(deny file-link ${subpaths})`,
    ...(ancestors ? [`(deny file-write-unlink ${ancestors})`] : []),
  ].join("\n");
}

/** Each root as typed and as the filesystem resolves it: /var is /private/var and /tmp is /private/tmp, and
 * Seatbelt matches the resolved path. */
export function resolvedRoots(roots: readonly string[], realpath: (value: string) => string = fs.realpathSync.native): string[] {
  const all = new Set<string>();
  for (const root of roots) {
    all.add(root);
    try { all.add(realpath(root)); } catch { /* A root that does not exist yet is still denied by its path. */ }
  }
  return [...all];
}

/** Runs the first command's text inside the sandbox, announcing admission on stdout when a token is given
 * (the same trampoline the Linux wrapper uses), and marks the child as denied maintenance authority. */
export function seatbeltCommand(
  roots: readonly string[],
  command: string,
  args: readonly string[],
  options: { readyToken?: string; sandboxExec?: string; realpath?: (value: string) => string; exists?: (file: string) => boolean } = {},
): { command: string; args: string[] } {
  const sandboxExec = options.sandboxExec ?? SANDBOX_EXEC;
  if (!(options.exists ?? fs.existsSync)(sandboxExec))
    throw new Error(`Harness write isolation on macOS needs ${sandboxExec}, which was not found. No unisolated command was started.`);
  const inner = ["/usr/bin/env", "PI_HARNESS_MUTATION_DENIED=1", command, ...args];
  const wrapped = options.readyToken
    ? ["/bin/sh", "-c", 'printf "\\036%s\\n" "$1" || exit 126; shift; exec "$@"', "yunuspi-mount-ready", options.readyToken, ...inner]
    : inner;
  return { command: sandboxExec, args: ["-p", seatbeltProfile(resolvedRoots(roots, options.realpath)), ...wrapped] };
}
