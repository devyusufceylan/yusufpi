/**
 * Prebuilt extension bundles.
 *
 * Loading an extension through jiti re-reads, re-hashes and re-compiles its whole import closure on every start.
 * Here each extension entry is compiled once into one ES module under `<agent>/cache/extension-bundles/` and later
 * starts import that file natively. A bundle holds the extension's own TypeScript files and its local lib files, so
 * every extension keeps its own copy of shared lib state. Everything jiti hands to the host instead (the aliased
 * packages and node_modules packages) stays external and is imported by absolute file URL, which resolves to the
 * host's own module instance exactly as the jiti path does.
 *
 * Any build, load or mismatch problem for one extension returns a fallback reason so the caller loads that
 * extension through jiti as before. PI_EXTENSION_BUNDLES=0 turns the cache off; PI_EXTENSION_BUNDLES=rebuild
 * ignores existing entries.
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const SCHEMA = 1;
const BUILD_OPTIONS = "esm-node22-keepnames-1";
const TYPESCRIPT_FILE = /\.(?:ts|tsx|mts|cts)$/;
const PLAIN_JS_FILE = /\.(?:js|mjs|cjs)$/;
const fallbacks = [];
let loadSequence = 0;
export function extensionBundlesEnabled(env = process.env) {
    return env.PI_EXTENSION_BUNDLES !== "0";
}
/** Extensions that loaded through jiti instead of a bundle in this process, with the reason. */
export function getExtensionBundleFallbacks() {
    return fallbacks.slice();
}
export function getExtensionBundleDir(agentDir) {
    return path.join(agentDir, "cache", "extension-bundles");
}
const digest = (data) => createHash("sha256").update(data).digest("hex").slice(0, 32);
function fileDigest(file) {
    try {
        return digest(fs.readFileSync(file));
    }
    catch (error) {
        return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? "-" : `!${error?.code ?? "error"}`;
    }
}
let esbuildVersionCache;
function esbuildVersion() {
    if (esbuildVersionCache !== undefined)
        return esbuildVersionCache;
    esbuildVersionCache = null;
    try {
        let dir = path.dirname(require.resolve("esbuild"));
        for (let depth = 0; depth < 4; depth++, dir = path.dirname(dir)) {
            const manifest = path.join(dir, "package.json");
            if (!fs.existsSync(manifest))
                continue;
            const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
            if (pkg.name === "esbuild") {
                esbuildVersionCache = String(pkg.version);
                break;
            }
        }
    }
    catch {
        /* esbuild missing: existing entries stay usable, nothing can be built */
    }
    return esbuildVersionCache;
}
function entryName(entry) {
    const base = path.basename(entry).replace(/\.[^.]+$/, "");
    const parent = path.basename(path.dirname(entry));
    return `${parent}-${base}-${digest(entry).slice(0, 10)}`.replace(/[^\w.-]/g, "_");
}
function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    }
    catch {
        return undefined;
    }
}
/**
 * The folder holds code that later starts execute, so it must belong to this user and be closed to everyone else.
 * An existing folder that is a link, belongs to another user or is open to the group or others is repaired or refused.
 */
function ensureCacheDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = fs.lstatSync(dir);
    if (!info.isDirectory())
        throw new Error(`${dir} is not a directory`);
    if (typeof process.getuid === "function" && info.uid !== process.getuid())
        throw new Error(`${dir} belongs to another user`);
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0)
        fs.chmodSync(dir, 0o700);
}
const BUNDLE_FILE = /^[\w.-]+\.([0-9a-f]{32})\.mjs$/;
function writeAtomically(file, data) {
    const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        fs.writeFileSync(temporary, data, { mode: 0o600 });
        fs.renameSync(temporary, file);
    }
    catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }
}
function headerFor(entry, options) {
    return {
        schema: SCHEMA,
        entry,
        version: String(options.version),
        esbuild: esbuildVersion(),
        aliases: digest(JSON.stringify(Object.entries(options.aliases))),
        options: BUILD_OPTIONS,
    };
}
function headerMatches(record, header) {
    return (!!record &&
        record.schema === header.schema &&
        record.entry === header.entry &&
        record.version === header.version &&
        record.aliases === header.aliases &&
        record.options === header.options &&
        (header.esbuild === null || record.esbuild === header.esbuild));
}
function inputsMatch(inputs) {
    if (!inputs || typeof inputs !== "object")
        return false;
    for (const [file, expected] of Object.entries(inputs)) {
        if (fileDigest(file) !== expected)
            return false;
    }
    return true;
}
/** tsconfig and jsconfig files above the entry change how esbuild reads TypeScript, so they take part in the key. */
function configProbes(entry) {
    const probes = [];
    for (let dir = path.dirname(entry);; dir = path.dirname(dir)) {
        probes.push(path.join(dir, "tsconfig.json"), path.join(dir, "jsconfig.json"));
        if (path.dirname(dir) === dir)
            break;
    }
    return probes;
}
const REQUIRE_CALL = /(?<![\w$.])require\s*\(\s*([^)]*)\)/g;
const IMPORT_CALL = /(?<![\w$.])import\s*\(\s*([^)]*)\)/g;
/**
 * A require or dynamic import in an extension's own files is safe to move into a bundle only when it names a package
 * (resolved from the original file, as under jiti) or a file URL. A relative or computed target would resolve from the
 * bundle's location instead.
 */
function unsafeModuleReference(source) {
    for (const match of source.matchAll(IMPORT_CALL)) {
        const argument = match[1].trim();
        // A regular-expression fragment such as `import (?:the )?` is not a call.
        if (argument.startsWith("?"))
            continue;
        if (/^["'`]/.test(argument)) {
            if (/^["'`]\.{1,2}\//.test(argument) && !/^["'`]\.{1,2}\/[^"'`]*["'`]\s*$/.test(argument))
                return `computed relative import(${argument})`;
            continue;
        }
        if (/pathToFileURL|file:\/\//.test(argument))
            continue;
        return `computed import(${argument.slice(0, 60)})`;
    }
    for (const match of source.matchAll(REQUIRE_CALL)) {
        const argument = match[1].trim();
        // A require resolves from the original file's own URL (see rewriteSource), as under jiti. Only a relative
        // literal is refused: its target is usually a TypeScript file that only the jiti transform can load.
        if (!/^["'`]\.{1,2}\//.test(argument))
            continue;
        return `require(${argument.slice(0, 60)})`;
    }
    return undefined;
}
/** Give `import.meta.*`, `require`, `__dirname` and `__filename` inside one source file the meaning they have in place. */
function rewriteSource(file, source, aliases) {
    const unsafe = unsafeModuleReference(source);
    if (unsafe)
        throw new Error(`${file}: ${unsafe} resolves from the file's own location`);
    const url = pathToFileURL(file).href;
    let text = source
        .replace(/\bimport\.meta\.url\b/g, JSON.stringify(url))
        .replace(/\bimport\.meta\.filename\b/g, JSON.stringify(file))
        .replace(/\bimport\.meta\.dirname\b/g, JSON.stringify(path.dirname(file)));
    const header = [];
    // `import.meta.resolve(spec)` resolves from the original file: through the loader's alias table first, then Node's resolver.
    if (/\bimport\.meta\.resolve\s*\(/.test(text)) {
        text = text.replace(/\bimport\.meta\.resolve\s*\(/g, "__piResolve(");
        header.push(`import { createRequire as __piCreateRequire2, isBuiltin as __piIsBuiltin } from "node:module"; import { pathToFileURL as __piToUrl } from "node:url"; import { join as __piJoin } from "node:path"; const __piAliases = ${JSON.stringify(Object.entries(aliases))}; const __piResolve = (specifier) => { if (__piIsBuiltin(specifier)) return specifier; for (const [key, target] of __piAliases) { if (specifier === key) return __piToUrl(target).href; if (specifier.startsWith(key + "/")) return __piToUrl(__piJoin(target, specifier.slice(key.length + 1))).href; } return __piToUrl(__piCreateRequire2(${JSON.stringify(url)}).resolve(specifier)).href; };`);
    }
    if (/\bimport\.meta\b/.test(text))
        throw new Error(`${file}: uses import.meta beyond url, filename and dirname`);
    const uses = (name) => new RegExp(`(?<![\\w$.])${name}\\b`).test(text);
    const declares = (name) => new RegExp(`\\b(?:const|let|var|function|class)\\s+${name}\\b`).test(text);
    if (uses("require") && !declares("require")) {
        header.push(`import { createRequire as __piCreateRequire } from "node:module"; const require = __piCreateRequire(${JSON.stringify(url)});`);
    }
    if (uses("__dirname") && !declares("__dirname"))
        header.push(`const __dirname = ${JSON.stringify(path.dirname(file))};`);
    if (uses("__filename") && !declares("__filename"))
        header.push(`const __filename = ${JSON.stringify(file)};`);
    if (header.length)
        text = `${header.join(" ")}\n${text}`;
    return text;
}
function resolutionPlugin(aliases, visited, readDigests) {
    const aliasEntries = Object.entries(aliases);
    return {
        name: "yunuspi-extension-bundle",
        setup(build) {
            build.onResolve({ filter: /^[^./]/ }, async (args) => {
                if (args.pluginData?.skipBundlePlugin)
                    return undefined;
                if (isBuiltin(args.path))
                    return { path: args.path, external: true };
                for (const [key, target] of aliasEntries) {
                    if (args.path === key)
                        return { path: pathToFileURL(target).href, external: true };
                    if (args.path.startsWith(`${key}/`)) {
                        return { path: pathToFileURL(path.join(target, args.path.slice(key.length + 1))).href, external: true };
                    }
                }
                const resolved = await build.resolve(args.path, {
                    kind: args.kind,
                    resolveDir: args.resolveDir,
                    importer: args.importer,
                    pluginData: { skipBundlePlugin: true },
                });
                if (resolved.errors.length === 0 && PLAIN_JS_FILE.test(resolved.path)) {
                    return { path: pathToFileURL(resolved.path).href, external: true };
                }
                return undefined;
            });
            // A relative `.mjs` file is an ES module jiti hands to Node's own loader, so every extension shares one
            // instance of it; it stays a separate file, imported by absolute URL.
            build.onResolve({ filter: /^\.\.?\// }, async (args) => {
                if (args.pluginData?.skipBundlePlugin || !/\.mjs$/.test(args.path))
                    return undefined;
                const resolved = await build.resolve(args.path, {
                    kind: args.kind,
                    resolveDir: args.resolveDir,
                    importer: args.importer,
                    pluginData: { skipBundlePlugin: true },
                });
                if (resolved.errors.length > 0)
                    return undefined;
                return { path: pathToFileURL(resolved.path).href, external: true };
            });
            build.onLoad({ filter: PLAIN_JS_FILE }, (args) => {
                visited.add(args.path);
                return {
                    errors: [{ text: `${args.path}: plain JavaScript inside an extension is loaded natively and shared, so it is not bundled` }],
                };
            });
            build.onLoad({ filter: TYPESCRIPT_FILE }, async (args) => {
                visited.add(args.path);
                const bytes = await fs.promises.readFile(args.path);
                // The digest of the bytes the bundle is made from, so an edit during the build is seen at the next start.
                readDigests.set(args.path, digest(bytes));
                const source = bytes.toString("utf8");
                try {
                    const contents = rewriteSource(args.path, source, aliases);
                    return { contents, loader: /\.tsx$/.test(args.path) ? "tsx" : "ts", resolveDir: path.dirname(args.path) };
                }
                catch (error) {
                    return { errors: [{ text: error instanceof Error ? error.message : String(error) }] };
                }
            });
        },
    };
}
function describeBuildFailure(error) {
    const first = Array.isArray(error?.errors) ? error.errors[0] : undefined;
    if (first) {
        const where = first.location?.file ? ` (${first.location.file}:${first.location.line})` : "";
        return `${first.text}${where}`;
    }
    return error instanceof Error ? error.message : String(error);
}
/** Where a relative import that failed to resolve would have to appear, so creating it ends the remembered failure. */
function missingImportCandidates(error, workingDir) {
    const candidates = [];
    for (const item of Array.isArray(error?.errors) ? error.errors : []) {
        const match = /^Could not resolve "(\.{1,2}\/[^"]*)"/.exec(String(item?.text ?? ""));
        if (!match || !item.location?.file)
            continue;
        const base = path.resolve(path.dirname(path.resolve(workingDir, item.location.file)), match[1]);
        candidates.push(base);
        for (const extension of [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"])
            candidates.push(base + extension, path.join(base, `index${extension}`));
    }
    return candidates;
}
async function buildEntry(entry, options, header, paths) {
    let esbuild;
    try {
        esbuild = await import("esbuild");
        esbuild = esbuild.build ? esbuild : esbuild.default;
    }
    catch (error) {
        return { ok: false, reason: `esbuild unavailable: ${error instanceof Error ? error.message : String(error)}` };
    }
    const visited = new Set();
    const readDigests = new Map();
    let result;
    try {
        result = await esbuild.build({
            entryPoints: [entry],
            absWorkingDir: path.dirname(entry),
            outfile: path.join(paths.dir, `${paths.name}.mjs`),
            bundle: true,
            format: "esm",
            platform: "node",
            target: "node22",
            write: false,
            metafile: true,
            logLevel: "silent",
            keepNames: true,
            legalComments: "none",
            charset: "utf8",
            plugins: [resolutionPlugin(options.aliases, visited, readDigests)],
        });
    }
    catch (error) {
        const inputs = {};
        for (const file of [...visited, entry, ...configProbes(entry), ...missingImportCandidates(error, path.dirname(entry))])
            inputs[file] = readDigests.get(file) ?? fileDigest(file);
        return { ok: false, reason: describeBuildFailure(error), inputs };
    }
    const inputs = {};
    for (const key of Object.keys(result.metafile.inputs)) {
        const file = path.resolve(path.dirname(entry), key);
        inputs[file] = readDigests.get(file) ?? fileDigest(file);
    }
    for (const probe of configProbes(entry))
        inputs[probe] = fileDigest(probe);
    const text = result.outputFiles[0].text;
    const file = `${paths.name}.${digest(text)}.mjs`;
    ensureCacheDir(paths.dir);
    const target = path.join(paths.dir, file);
    if (fileDigest(target) !== digest(text))
        writeAtomically(target, text);
    const record = { ...header, file, inputs };
    writeAtomically(paths.sidecar, JSON.stringify(record));
    pruneOld(paths, file);
    return { ok: true, record };
}
/** Older bundle files of this entry stay for a few minutes so a process that read the previous record can still load it. */
function pruneOld(paths, keep) {
    try {
        const now = Date.now();
        for (const name of fs.readdirSync(paths.dir)) {
            if (!name.startsWith(`${paths.name}.`) || name === keep || name === path.basename(paths.sidecar))
                continue;
            const full = path.join(paths.dir, name);
            if (now - fs.statSync(full).mtimeMs > 10 * 60_000)
                fs.rmSync(full, { force: true });
        }
    }
    catch {
        /* pruning is housekeeping */
    }
}
function persistFailure(paths, header, reason, inputs) {
    try {
        ensureCacheDir(paths.dir);
        writeAtomically(paths.sidecar, JSON.stringify({ ...header, failed: reason, inputs: inputs ?? {} }));
    }
    catch {
        /* a failure record that cannot be written costs one rebuild attempt on the next start */
    }
}
function describe(error) {
    return error instanceof Error ? error.message : String(error);
}
async function importBundle(paths, record) {
    const url = `${pathToFileURL(path.join(paths.dir, record.file)).href}?load=${++loadSequence}`;
    try {
        const module = await import(url);
        const factory = module.default;
        if (typeof factory !== "function")
            return { error: "the bundle does not export a factory function" };
        return { factory };
    }
    catch (error) {
        return { error: `the bundle failed to load: ${describe(error)}` };
    }
}
function report(entry, reason, options) {
    fallbacks.push({ entry, reason });
    try {
        options.onFallback?.(entry, reason);
    }
    catch {
        /* reporting is visibility only */
    }
    return { fallback: reason };
}
function prepare(entry, options) {
    const dir = options.cacheDir;
    ensureCacheDir(dir);
    const name = entryName(entry);
    return { header: headerFor(entry, options), paths: { dir, name, sidecar: path.join(dir, `${name}.json`) } };
}
/** The entry's record when it is current: a bundle to load, or a remembered failure. */
function currentRecord(header, paths) {
    if (process.env.PI_EXTENSION_BUNDLES === "rebuild")
        return undefined;
    const record = readJson(paths.sidecar);
    if (!headerMatches(record, header) || !inputsMatch(record.inputs))
        return undefined;
    if (typeof record.failed === "string")
        return record;
    // The file name comes from the sidecar: it must be a plain name of this entry's own bundle, never a path, and the
    // digest in the name must match the content so that a damaged or replaced file is rebuilt instead of executed.
    const named = typeof record.file === "string" ? BUNDLE_FILE.exec(record.file) : null;
    if (!named || !record.file.startsWith(`${paths.name}.`) || fileDigest(path.join(paths.dir, record.file)) !== named[1])
        return undefined;
    return record;
}
/**
 * Load one extension from its bundle, building it first when the entry is missing or stale.
 * Returns undefined when bundles are off, `{ factory }` on success and `{ fallback: reason }` when the caller must
 * use jiti for this extension.
 *
 * @param {string} entry absolute path of the extension entry file
 * @param {{ aliases: Record<string, string>, version: string, cacheDir: string, onFallback?: (entry: string, reason: string) => void }} options
 */
export async function loadBundledExtension(entry, options) {
    if (!extensionBundlesEnabled())
        return undefined;
    try {
        const { header, paths } = prepare(entry, options);
        let record = currentRecord(header, paths);
        if (record && typeof record.failed === "string")
            return report(entry, record.failed, options);
        if (!record) {
            const result = await buildEntry(entry, options, header, paths);
            if (!result.ok) {
                persistFailure(paths, header, result.reason, result.inputs);
                return report(entry, result.reason, options);
            }
            record = result.record;
        }
        // A file whose content does not match its name was rebuilt above, so an import error here comes from the
        // extension's own top-level code. Rebuilding gives the same code and would run its side effects again.
        const loaded = await importBundle(paths, record);
        if (loaded.error) {
            persistFailure(paths, header, loaded.error, record.inputs);
            return report(entry, loaded.error, options);
        }
        return { factory: loaded.factory };
    }
    catch (error) {
        return report(entry, `bundle cache error: ${describe(error)}`, options);
    }
}
/**
 * Build or refresh the bundles for many entries (install and update time). Returns how many were already current,
 * built, or left to jiti with the reason.
 */
export async function buildExtensionBundles(entries, options, concurrency = 4) {
    const summary = { current: 0, built: 0, fallbacks: [] };
    if (!extensionBundlesEnabled())
        return summary;
    const queue = [...entries];
    const worker = async () => {
        for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
            let prepared;
            try {
                prepared = prepare(entry, options);
            }
            catch (error) {
                summary.fallbacks.push({ entry, reason: `bundle cache error: ${describe(error)}` });
                continue;
            }
            const { header, paths } = prepared;
            const existing = currentRecord(header, paths);
            if (existing) {
                if (typeof existing.failed === "string")
                    summary.fallbacks.push({ entry, reason: existing.failed });
                else
                    summary.current++;
                continue;
            }
            const result = await buildEntry(entry, options, header, paths);
            if (result.ok)
                summary.built++;
            else {
                persistFailure(paths, header, result.reason, result.inputs);
                summary.fallbacks.push({ entry, reason: result.reason });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    return summary;
}
