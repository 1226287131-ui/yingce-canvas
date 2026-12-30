import type { AgentCustomModel } from "@/services/api/agent";

const connectionFields = new Set(["baseUrl", "apiKey", "secretKey", "headers"]);

export function agentModelRetrySnapshot(models: AgentCustomModel[]): AgentCustomModel[] {
    return models.map((model) => ({
        ...model,
        // Keep field order for the original request digest while stripping all
        // connection values from the durable retry record.
        config: Object.fromEntries(Object.entries(model.config).map(([key, value]) => [key, connectionFields.has(key) ? null : value])),
    }));
}

export function restoreAgentModelRetrySnapshot(snapshot: AgentCustomModel[], current: AgentCustomModel[]): AgentCustomModel[] {
    const byId = new Map(current.map((model) => [model.id, model]));
    return snapshot.map((model) => ({
        ...model,
        config: Object.fromEntries(Object.entries(model.config).map(([key, value]) => [key, connectionFields.has(key) ? byId.get(model.id)?.config[key] : value])),
    }));
}

export async function agentRequestFingerprint(value: unknown) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
