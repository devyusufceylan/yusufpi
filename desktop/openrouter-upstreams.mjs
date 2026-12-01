// The OpenRouter upstreams (the companies OpenRouter routes a model to) with their prices,
// read from OpenRouter's public endpoints listing: no key and no model tokens.
// Served from a disk cache for a day; a failed refresh falls back to the last good list.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
const LISTING_BASE = 'https://openrouter.ai/api/v1/models';
const CACHE_FILE = 'openrouter-upstreams.json';
const MESSAGES = {
  network: 'Could not reach OpenRouter for the upstream list.',
  timeout: 'OpenRouter did not answer the upstream list in time.',
  bad: 'OpenRouter sent an upstream list that could not be read.',
};

class ListingError extends Error {}

// OpenRouter prices are USD per token strings; the picker shows USD per 1M tokens.
function perMillion(value) {
  const n = Number(value);
  return typeof value === 'string' && Number.isFinite(n) && n >= 0 ? Number((n * 1e6).toPrecision(6)) : undefined;
}

// One slug per provider: the first path segment of an endpoint tag ("deepinfra/fp4/flex" -> "deepinfra").
// A base slug is what `provider.only` accepts and matches every endpoint of that provider.
// Several endpoints of one provider keep the cheapest one's details.
function parseListing(json) {
  const endpoints = json?.data?.endpoints;
  if (!Array.isArray(endpoints)) throw new ListingError(MESSAGES.bad);
  const bySlug = new Map();
  for (const endpoint of endpoints) {
    if (typeof endpoint?.tag !== 'string') continue;
    const slug = endpoint.tag.split('/')[0].toLowerCase();
    if (!SLUG.test(slug)) continue;
    const details = {
      name: typeof endpoint.provider_name === 'string' && endpoint.provider_name.trim() ? endpoint.provider_name.trim() : undefined,
      promptPrice: perMillion(endpoint.pricing?.prompt),
      completionPrice: perMillion(endpoint.pricing?.completion),
      context: Number.isFinite(endpoint.context_length) && endpoint.context_length > 0 ? endpoint.context_length : undefined,
      quantization: typeof endpoint.quantization === 'string' && endpoint.quantization ? endpoint.quantization : undefined,
    };
    const kept = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined));
    const previous = bySlug.get(slug);
    const keptPrice = kept.promptPrice ?? Infinity, previousPrice = previous?.promptPrice ?? Infinity;
    if (!previous || keptPrice < previousPrice) bySlug.set(slug, kept);
  }
  const upstreams = [...bySlug.keys()].sort((a, b) => {
    const da = bySlug.get(a), db = bySlug.get(b);
    const pa = da.promptPrice ?? Infinity, pb = db.promptPrice ?? Infinity;
    if (pa !== pb) return pa < pb ? -1 : 1;
    return (da.name ?? a).localeCompare(db.name ?? b) || a.localeCompare(b);
  });
  return { upstreams, upstreamDetails: Object.fromEntries(bySlug) };
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function validEntry(entry) {
  return Boolean(entry) && typeof entry === 'object' && Number.isFinite(entry.at)
    && Array.isArray(entry.upstreams) && entry.upstreams.every(slug => typeof slug === 'string' && SLUG.test(slug))
    && Boolean(entry.upstreamDetails) && typeof entry.upstreamDetails === 'object' && !Array.isArray(entry.upstreamDetails);
}

function writeCache(file, key, entry) {
  try {
    const all = readCache(file);
    all[key] = entry;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* the cache only saves the next request */
  }
}

function normalizeSaved(savedSlugs) {
  if (!Array.isArray(savedSlugs)) return [];
  return [...new Set(savedSlugs.filter(slug => typeof slug === 'string' && SLUG.test(slug)).map(slug => slug.toLowerCase()))];
}

function answer(modelId, entry, saved, error) {
  const listed = entry.upstreams;
  const result = {
    modelId,
    upstreams: [...listed, ...saved.filter(slug => !listed.includes(slug))],
    upstreamDetails: entry.upstreamDetails,
  };
  if (error) result.error = error;
  return result;
}

export function createUpstreamCatalog({ cacheDir, fetchImpl = globalThis.fetch, now = Date.now, ttlMs = 86_400_000, timeoutMs = 8000 }) {
  const file = path.join(cacheDir, CACHE_FILE);
  const inflight = new Map();

  async function fetchListing(modelId) {
    const [author, slug] = modelId.split('/');
    const url = `${LISTING_BASE}/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: controller.signal });
      } catch (error) {
        throw new ListingError(error?.name === 'AbortError' ? MESSAGES.timeout : MESSAGES.network);
      }
      if (!response.ok) throw new ListingError(`OpenRouter answered with status ${response.status} for this model.`);
      let json;
      try {
        json = await response.json();
      } catch (error) {
        throw new ListingError(error?.name === 'AbortError' ? MESSAGES.timeout : MESSAGES.bad);
      }
      return { at: now(), ...parseListing(json) };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    // Called on demand only (the picker asks for one model at a time). Never rejects for network trouble.
    async list(modelId, savedSlugs = []) {
      if (typeof modelId !== 'string' || !MODEL_ID.test(modelId)) throw Error('Invalid model id.');
      const saved = normalizeSaved(savedSlugs);
      const key = modelId.toLowerCase();
      const stored = readCache(file)[key];
      const cached = validEntry(stored) ? stored : null;
      if (cached && now() - cached.at < ttlMs) return answer(modelId, cached, saved);

      let request = inflight.get(key);
      if (!request) {
        request = fetchListing(modelId)
          .then(entry => { writeCache(file, key, entry); return entry; })
          .finally(() => inflight.delete(key));
        inflight.set(key, request);
      }
      try {
        return answer(modelId, await request, saved);
      } catch (error) {
        if (!(error instanceof ListingError)) throw error;
        if (cached) return answer(modelId, cached, saved, error.message);
        return { modelId, upstreams: saved, upstreamDetails: {}, error: error.message };
      }
    },
  };
}
