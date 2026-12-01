type ModelLike = { id: string; provider: string; name?: string };
/** The reason `provider/modelId` is refused (a Claude, GPT or Gemini model off its subscription), or undefined. */
export declare function routeRefusal(provider: string, modelId: string): string | undefined;
export declare function providersFor(models: readonly ModelLike[], modelId: string): string[];
export declare function preferredProvider(models: readonly ModelLike[], modelId: string, modelProviders?: Record<string, string>): string | undefined;
export declare function validateProviderChoice(models: readonly ModelLike[], modelId: string, provider: string): { modelId: string; provider: string };
export declare function validateUpstreamChoice(models: readonly ModelLike[], modelId: string, upstream: string, known?: string[]): { modelId: string; upstream: string };
export declare function upstreamRouting(upstream: string): { only: string[]; allow_fallbacks: false };
export declare function upstreamOfRouting(routing: Record<string, unknown> | undefined): string | undefined;
export interface ChoiceEntry { id: string; name: string; provider: string; providers: string[]; preferred: string | null; upstream: string | null; upstreams: string[] }
export declare function buildChoiceEntries(models: readonly ModelLike[], options?: { modelProviders?: Record<string, string>; openrouterUpstream?: Record<string, string>; upstreamsFor?: (modelId: string) => string[] }): ChoiceEntry[];
export declare function applyUpstreamToModelsJson<T extends Record<string, any>>(json: T, modelId: string, upstream: string | null): T;
/** The slug a model's models.json single pin routes to (any id casing), when there is one. */
export declare function pinnedUpstreamOf(json: Record<string, any>, modelId: string): string | undefined;
export interface UpstreamSettings {
    setOpenrouterUpstreamChoice(modelId: string, upstream: string | null): void;
    getOpenrouterUpstreams(): Record<string, string>;
    flush(): Promise<void>;
    drainErrors(): {
        error: Error;
    }[];
}
export interface UpstreamWriteResult {
    modelId: string;
    upstream: string | null;
    foreignRoutingKept: boolean;
}
/** Write (or clear, with null) one OpenRouter upstream pin in models.json and settings, undoing models.json when settings fail. */
export declare function writeUpstreamPin(options: {
    modelId: string;
    upstream: string | null;
    readModelsJson: () => Record<string, any>;
    writeModelsJson: (json: Record<string, any>) => void;
    settings: UpstreamSettings;
}): Promise<UpstreamWriteResult>;
export {};
