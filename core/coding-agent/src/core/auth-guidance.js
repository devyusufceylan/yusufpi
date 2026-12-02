import { join } from "node:path";
import { getDocsPath } from "../config.js";
const UNKNOWN_PROVIDER = "unknown";
export function getProviderLoginHelp() {
    return [
        "Add a provider key in the desktop app (Settings, Provider keys) or set an environment variable such as OPENAI_API_KEY, then run again. `yunuspi doctor` shows what is set up. See:",
        `  ${join(getDocsPath(), "providers.md")}`,
        `  ${join(getDocsPath(), "models.md")}`,
    ].join("\n");
}
export function formatNoModelsAvailableMessage() {
    return `No models available. ${getProviderLoginHelp()}`;
}
export function formatNoModelSelectedMessage() {
    return `No model selected.\n\n${getProviderLoginHelp()}\n\nThen use /model to select a model.`;
}
export function formatNoApiKeyFoundMessage(provider) {
    const providerDisplay = provider === UNKNOWN_PROVIDER ? "the selected model" : provider;
    return `No API key found for ${providerDisplay}.\n\n${getProviderLoginHelp()}`;
}
