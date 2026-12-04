import type { AssistantMessage, Model, Api } from "@yunuspi/ai";

export declare function upstreamFailure(message: AssistantMessage, model: Model<Api> | undefined): { immediate: boolean; reason: string } | undefined;
export declare function withoutUpstreamPin(model: Model<Api>): Model<Api> | undefined;
