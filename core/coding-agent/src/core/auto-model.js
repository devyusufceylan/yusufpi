import { forbiddenPaidRoute } from "./route-policy.js";

const subscriptions = new Set(["openai-codex", "google-gemini-cli", "google-antigravity", "github-copilot"]);
export const isAutoModelSelector = (value) => typeof value === "string" && value.trim().toLowerCase() === "auto";

/** Choose only from configured models; missing price metadata is unknown, not free. */
export function selectAutoModel(availableModels, options = {}) {
    const role = options.role ?? "main";
    const ranked = [];
    for (const model of availableModels ?? []) {
        if (!model || typeof model.provider !== "string" || typeof model.id !== "string" || !model.provider || !model.id) continue;
        const route = `${model.provider}/${model.id}`;
        if (forbiddenPaidRoute(route, { subscription: model.provider === "github-copilot" }) && options.paidVendors !== "allow") continue;
        const name = `${model.provider} ${model.id}`.toLowerCase();
        // Unknown windows remain eligible, behind known sufficient windows.
        const context = Number(model.contextWindow);
        const knownContext = Number.isFinite(context) && context > 0;
        const tooSmall = knownContext && context < (role === "decision" ? 8000 : 32000);
        const unknownContext = !knownContext;
        const input = Number(model.cost?.input), output = Number(model.cost?.output);
        const knownPrice = model.cost?.input != null && model.cost?.output != null && Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0;
        const free = subscriptions.has(model.provider) || (model.provider === "openrouter" && model.id.endsWith(":free"));
        const cost = free ? 0 : knownPrice ? (input * 3 + output) / 4 : null;
        const fast = /flash|chat|mini|haiku|small|lite|fast/i.test(name);
        const capable = /deepseek|codex|kimi|glm|qwen|minimax|devstral|claude|gpt-|gemini/i.test(name);
        // Cost is a signal rather than an absolute: coding roles need a useful model.
        const pricePenalty = cost === null ? 2 : Math.log1p(cost) * 2;
        let score = pricePenalty;
        if (role === "main" || role === "helper") score += capable ? 0 : 2;
        else score += fast ? -1 : 0;
        if (role === "legwork" && model.provider === "openrouter" && model.id.endsWith(":free")) score -= 3;
        if (options.preferredProvider === model.provider) score -= 0.25;
        ranked.push({ model, provider: model.provider, id: model.id, estimatedCostPerM: cost, reason: `${role}: ${free ? "zero marginal token cost" : cost === null ? "price unavailable" : "estimated token cost"}`, contextRank: tooSmall ? 2 : unknownContext ? 1 : 0, score });
    }
    ranked.sort((a, b) => {
        const left = `${a.provider}/${a.id}`, right = `${b.provider}/${b.id}`;
        return a.contextRank - b.contextRank || a.score - b.score || (left < right ? -1 : left > right ? 1 : 0);
    });
    if (!ranked.length) return null;
    const { score, contextRank, ...selection } = ranked[0];
    return selection;
}

export function selectAutoTeamPlan(availableModels, options = {}) {
    return Object.fromEntries(["main", "helper", "legwork", "decision"].map(role => [role, selectAutoModel(availableModels, { ...options, role })]));
}
