import { upstreamOfRouting } from "./model-preferences.js";

/** Classify only failures attributable to the pinned OpenRouter route. */
export function upstreamFailure(message, model) {
    if (model?.provider !== "openrouter" || !upstreamOfRouting(model.compat?.openRouterRouting) ||
        message.stopReason !== "error" || message.content?.some((block) => block.type === "toolCall")) return undefined;
    const text = message.errorMessage ?? "";
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|context.{0,30}(?:length|window|overflow)|moderation|content.?filter|data_inspection_failed|inappropriate content|invalid[ _-](?:request|parameters?|arguments?)|unsupported[ _-]parameter|unrecognized request argument|insufficient_quota|billing|quota exceeded/i.test(text)) return undefined;
    const explicitStatuses = [...text.matchAll(/\b([45]\d\d)\b/g)].map((match) => Number(match[1]));
    const status = message.providerRetry?.status;
    if ([status, ...explicitStatuses].some((value) => [400, 401, 402, 403].includes(value))) return undefined;
    if (/no allowed providers/i.test(text)) return { immediate: true, reason: "no allowed providers" };
    if (/no endpoints found/i.test(text)) return { immediate: true, reason: "no endpoints found" };
    const failureStatus = [status, ...explicitStatuses].find((value) => value === 429 || (value >= 500 && value <= 599));
    if (/provider returned error/i.test(text) && !failureStatus) return undefined;
    if (failureStatus) return { immediate: false, reason: `HTTP ${failureStatus}` };
    if (/timed? out|timeout/i.test(text)) return { immediate: false, reason: "timed out" };
    if (/stall/i.test(text)) return { immediate: false, reason: "stalled" };
    if (/empty response|no actionable content/i.test(text)) return { immediate: false, reason: "empty response" };
    if (/stream.?error|stream_read_error|stream ended|finish_reason: error|json error injected into sse stream/i.test(text)) return { immediate: false, reason: "stream error" };
    return undefined;
}

/** Copy the model without changing its saved routing or other compatibility keys. */
export function withoutUpstreamPin(model) {
    const routing = model?.compat?.openRouterRouting;
    const slug = upstreamOfRouting(routing);
    if (!slug) return undefined;
    const { only, ...other } = routing;
    const ignore = Array.isArray(other.ignore) ? other.ignore : [];
    return { ...model, compat: { ...model.compat, openRouterRouting: { ...other, allow_fallbacks: true, ignore: [...new Set([...ignore, slug])] } } };
}
