export interface AutoModelOptions {
    role?: "main" | "helper" | "legwork" | "decision";
    paidVendors?: "block" | "allow";
    preferredProvider?: string;
}
export interface AutoModelCandidate {
    provider: string;
    id: string;
    contextWindow?: number;
    cost?: { input?: number; output?: number };
}
export interface AutoModelSelection<T extends AutoModelCandidate> {
    model: T;
    provider: string;
    id: string;
    reason: string;
    estimatedCostPerM: number | null;
}
export declare function isAutoModelSelector(value: unknown): boolean;
export declare function selectAutoModel<T extends AutoModelCandidate>(availableModels: readonly T[], options?: AutoModelOptions): AutoModelSelection<T> | null;
export declare function selectAutoTeamPlan<T extends AutoModelCandidate>(availableModels: readonly T[], options?: Omit<AutoModelOptions, "role">): Record<"main" | "helper" | "legwork" | "decision", AutoModelSelection<T> | null>;
