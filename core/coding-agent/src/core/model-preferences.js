// Per-model routing choices: which provider serves a model id, and which
// OpenRouter upstream company serves it. Pure helpers; the settings file keys
// are `modelProviders` and `openrouterUpstream` (see settings-manager.js).
//
// Claude, GPT and Gemini models run only on a subscription login. A choice may
// never route one through OpenRouter, an API-key reseller or any other provider;
// the rule itself lives in route-policy.js (a port of vendor-policy.ts).
import { forbiddenPaidRoute } from "./route-policy.js";
const UPSTREAM_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
/**
 * The reason a route is refused, or undefined when it is allowed.
 * Preference time cannot see the credential, so the vendors' own providers
 * (anthropic, openai, google, google-vertex) count as subscriptions here and stay
 * allowed; the request gate refuses them later when the key is not an OAuth login.
 */
export function routeRefusal(provider, modelId) {
    return forbiddenPaidRoute(`${provider}/${modelId}`, { subscription: true });
}
/** Sorted providers that offer `modelId` (exact id, case-insensitive). */
export function providersFor(models, modelId) {
    const wanted = modelId.toLowerCase();
    return [...new Set(models.filter((m) => m.id.toLowerCase() === wanted).map((m) => m.provider))].sort();
}
function choiceFor(table, modelId) {
    if (!table)
        return undefined;
    const wanted = modelId.toLowerCase();
    const key = Object.keys(table).find((k) => k.toLowerCase() === wanted);
    return key === undefined ? undefined : table[key];
}
/** The saved provider for a bare model id, when it is still offered. */
export function preferredProvider(models, modelId, modelProviders) {
    const saved = choiceFor(modelProviders, modelId);
    return saved && providersFor(models, modelId).includes(saved) ? saved : undefined;
}
/** Validate a provider choice for a model id; returns canonical ids or throws an Error naming the valid ones. */
export function validateProviderChoice(models, modelId, provider) {
    const offered = providersFor(models, modelId);
    if (offered.length === 0)
        throw new Error(`Unknown model "${modelId}".`);
    const canonicalId = models.find((m) => m.id.toLowerCase() === modelId.toLowerCase()).id;
    const canonical = offered.find((p) => p.toLowerCase() === String(provider).toLowerCase());
    if (!canonical) {
        throw new Error(`Provider "${provider}" does not offer "${canonicalId}". Valid: ${offered.join(", ")}.`);
    }
    const refusal = routeRefusal(canonical, canonicalId);
    if (refusal)
        throw new Error(`Provider "${canonical}" refused for "${canonicalId}": ${refusal}.`);
    return { modelId: canonicalId, provider: canonical };
}
/** Validate an OpenRouter upstream slug; `known` (may be empty) restricts it when non-empty. */
export function validateUpstreamChoice(models, modelId, upstream, known = []) {
    const { modelId: canonicalId } = validateProviderChoice(models, modelId, "openrouter");
    if (typeof upstream !== "string" || !UPSTREAM_SLUG.test(upstream) || upstream.length > 80) {
        throw new Error(`Invalid upstream "${upstream}": use the OpenRouter provider slug, for example deepinfra.`);
    }
    if (known.length > 0 && !known.some((k) => k.toLowerCase() === upstream.toLowerCase())) {
        throw new Error(`Upstream "${upstream}" does not serve "${canonicalId}". Valid: ${known.join(", ")}.`);
    }
    const slug = known.find((k) => k.toLowerCase() === upstream.toLowerCase()) ?? upstream;
    return { modelId: canonicalId, upstream: slug };
}
/** The OpenRouter `provider` routing object for a pinned upstream. */
export function upstreamRouting(upstream) {
    return { only: [upstream], allow_fallbacks: false };
}
/** The upstream slug a routing object pins, when it pins exactly one. */
export function upstreamOfRouting(routing) {
    if (!routing || routing.allow_fallbacks !== false)
        return undefined;
    const slugs = Array.isArray(routing.only) ? routing.only : [];
    return slugs.length === 1 && typeof slugs[0] === "string" ? slugs[0] : undefined;
}
/**
 * The entries a model picker shows: one per (provider, id) pair, each knowing
 * every provider that offers the id, the saved choice and the upstream pin.
 */
export function buildChoiceEntries(models, { modelProviders = {}, openrouterUpstream = {}, upstreamsFor = () => [] } = {}) {
    return models.map((m) => {
        const providers = providersFor(models, m.id);
        const viaOpenrouter = providers.includes("openrouter") && !routeRefusal("openrouter", m.id);
        return {
            id: m.id,
            name: typeof m.name === "string" && m.name ? m.name : m.id,
            provider: m.provider,
            providers: providers.filter((p) => !routeRefusal(p, m.id)),
            preferred: preferredProvider(models, m.id, modelProviders) ?? null,
            upstream: viaOpenrouter ? (choiceFor(openrouterUpstream, m.id) ?? null) : null,
            upstreams: viaOpenrouter ? upstreamsFor(m.id) : [],
        };
    });
}
/** Model ids are case-insensitive: a key written with other casing is the same model. */
const sameModelId = (a, b) => a.toLowerCase() === b.toLowerCase();

/** True for exactly the routing this feature writes: one slug, no fallbacks, no other key. */
function isSinglePin(routing) {
    return upstreamOfRouting(routing) !== undefined && Object.keys(routing).length === 2;
}

/** The upstream slug pinned in models.json for a model id (any casing), when it is a single pin. */
export function pinnedUpstreamOf(json, modelId) {
    const overrides = json.providers?.openrouter?.modelOverrides ?? {};
    const key = Object.keys(overrides).find((k) => sameModelId(k, modelId));
    return key === undefined ? undefined : upstreamOfRouting(overrides[key]?.compat?.openRouterRouting);
}

/** Store the overrides map back into `json`, dropping containers the change left empty. */
function storeOverrides(json, overrides) {
    const openrouter = ((json.providers ??= {}).openrouter ??= {});
    if (Object.keys(overrides).length)
        openrouter.modelOverrides = overrides;
    else
        delete openrouter.modelOverrides;
    if (Object.keys(openrouter).length === 0)
        delete json.providers.openrouter;
    if (Object.keys(json.providers).length === 0)
        delete json.providers;
    return json;
}

/** An override entry without its single-pin routing; the entry itself is returned unchanged when it has none. */
function withoutSinglePin(entry) {
    const routing = entry?.compat?.openRouterRouting;
    if (!isSinglePin(routing))
        return entry;
    const { openRouterRouting: _removed, ...compat } = entry.compat;
    const { compat: _old, ...rest } = entry;
    return Object.keys(compat).length ? { ...rest, compat } : rest;
}

/**
 * Mirror an upstream choice into models.json, where the OpenRouter request
 * body reads it (providers.openrouter.modelOverrides[id].compat.openRouterRouting).
 * Mutates and returns `json`. A set writes the catalogue spelling of `modelId`
 * and drops single pins stored under other casings. A null `upstream` removes
 * only single-pin routing; an order list or a multi-slug `only` stays as it is.
 */
export function applyUpstreamToModelsJson(json, modelId, upstream) {
    if (modelId === "__proto__")
        throw new Error("Invalid model id.");
    const overrides = json.providers?.openrouter?.modelOverrides ?? {};
    const keys = Object.keys(overrides).filter((k) => sameModelId(k, modelId));
    if (!upstream && !keys.some((k) => isSinglePin(overrides[k]?.compat?.openRouterRouting)))
        return json;
    const next = { ...overrides };
    for (const key of keys) {
        if (upstream && key === modelId)
            continue;
        const entry = withoutSinglePin(overrides[key]);
        if (Object.keys(entry).length)
            next[key] = entry;
        else
            delete next[key];
    }
    if (upstream) {
        const current = overrides[modelId];
        next[modelId] = { ...current, compat: { ...current?.compat, openRouterRouting: upstreamRouting(upstream) } };
    }
    return storeOverrides(json, next);
}

/** True when a null upstream would leave routing this feature did not write (an order list, several slugs). */
function hasForeignRouting(json, modelId) {
    const overrides = json.providers?.openrouter?.modelOverrides ?? {};
    return Object.keys(overrides).some((k) => {
        const routing = overrides[k]?.compat?.openRouterRouting;
        return sameModelId(k, modelId) && routing !== undefined && !isSinglePin(routing);
    });
}

/** The overrides entries of a model id (any casing), deep-copied, so they can be put back. */
function snapshotEntries(json, modelId) {
    const overrides = json.providers?.openrouter?.modelOverrides ?? {};
    return Object.fromEntries(Object.entries(overrides).filter(([k]) => sameModelId(k, modelId)).map(([k, v]) => [k, structuredClone(v)]));
}

/** Put back the entries of one model id as they were in `previous`; other models are untouched. */
function restoreEntries(json, modelId, previous) {
    const overrides = { ...(json.providers?.openrouter?.modelOverrides ?? {}) };
    for (const key of Object.keys(overrides))
        if (sameModelId(key, modelId))
            delete overrides[key];
    Object.assign(overrides, previous);
    return storeOverrides(json, overrides);
}

/**
 * Write one OpenRouter upstream pin (or clear it when `upstream` is null) to both
 * places it lives: models.json first, where the request body reads it, then the
 * settings entry the picker shows. The settings write must persist (flushed, no
 * recorded error, read back equal); if it does not, models.json is restored from a
 * fresh read, undoing only this model's entries, the settings entry is set back, and
 * the error is rethrown. IO is injected: `readModelsJson()`, `writeModelsJson(json)`,
 * and `settings`, a SettingsManager (setOpenrouterUpstreamChoice, getOpenrouterUpstreams,
 * flush, drainErrors). Resolves to { modelId, upstream, foreignRoutingKept }.
 */
export async function writeUpstreamPin({ modelId, upstream, readModelsJson, writeModelsJson, settings }) {
    const before = readModelsJson();
    const previous = snapshotEntries(before, modelId);
    const previousSlug = choiceFor(settings.getOpenrouterUpstreams(), modelId) ?? null;
    const foreignRoutingKept = !upstream && hasForeignRouting(before, modelId);
    writeModelsJson(applyUpstreamToModelsJson(structuredClone(before), modelId, upstream));
    let settingsTouched = false;
    try {
        settings.setOpenrouterUpstreamChoice(modelId, upstream);
        settingsTouched = true;
        await settings.flush();
        const failed = settings.drainErrors();
        if (failed.length > 0)
            throw failed[0].error;
        if ((choiceFor(settings.getOpenrouterUpstreams(), modelId) ?? null) !== (upstream ?? null))
            throw new Error(`The upstream for "${modelId}" did not persist in settings.`);
    }
    catch (error) {
        const undone = [];
        try {
            writeModelsJson(restoreEntries(readModelsJson(), modelId, previous));
        }
        catch (undoError) {
            undone.push(`models.json could not be restored: ${undoError.message}`);
        }
        if (settingsTouched) {
            try {
                settings.setOpenrouterUpstreamChoice(modelId, previousSlug);
            }
            catch (undoError) {
                undone.push(`settings could not be restored: ${undoError.message}`);
            }
        }
        if (undone.length)
            throw new Error(`Upstream for "${modelId}" was not saved; ${undone.join("; ")}.`, { cause: error });
        throw error;
    }
    return { modelId, upstream, foreignRoutingKept };
}
