import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { applyKKAPIModelCapabilities, KK_API_BASE_URL, mergeFetchedChannelModelCosts, type ChannelModelCatalogItem } from "../src/lib/channel-model-catalog";
import { defaultModelCapabilityConfig } from "../src/lib/model-capabilities";
import { appQueryClient } from "../src/lib/query-client";
import { refreshKKAPIModelCapabilities, refreshKKAPIModelConfig } from "../src/services/kk-model-capability-sync";
import { createVideoGenerationTask } from "../src/services/api/video";
import { prepareBackendGenerationTask, submitBackendGenerationTask } from "../src/services/api/generation-task";
import { http } from "../src/services/api/request";
import { createModelChannel, defaultConfig, useConfigStore, type AiConfig } from "../src/stores/use-config-store";
import { useUserStore } from "../src/stores/use-user-store";

const originalConfig = useConfigStore.getState().config;
const originalUser = useUserStore.getState().user;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const spies: Array<{ mockRestore(): void }> = [];

function catalog(maxSeconds = 30): ChannelModelCatalogItem {
    const capabilityConfig = defaultModelCapabilityConfig("kk-api-video", "video-v3");
    capabilityConfig.video!.duration = { selection: "range", min: 5, max: maxSeconds, step: 1, default: 5 };
    return { id: "video-v3", protocol: "kk-api-video", modelType: "video", configurationSource: "kk-api", capabilityConfig };
}

function fixture(): AiConfig {
    const channel = createModelChannel({ id: "kk", baseUrl: KK_API_BASE_URL, apiKey: "private-key", models: ["video-v3", "manual-model"] });
    channel.modelCosts = mergeFetchedChannelModelCosts(channel, [catalog(5)]);
    channel.modelCosts[0]!.unitPriceMicrocredits = 127;
    channel.modelCosts.push({ model: "manual-model", capability: "text", protocol: "chat-completion", billingMode: "fixed_request", unitPriceMicrocredits: 17 });
    return { ...defaultConfig, channels: [channel], model: "kk::video-v3", videoModel: "kk::video-v3", videoSeconds: "20" };
}

beforeEach(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: () => null, setItem: () => {} }, dispatchEvent: () => true } });
    useUserStore.getState().setUser({ id: "kk-sync-user", username: "test", displayName: "Test", role: "user", status: "active" });
    useConfigStore.getState().replaceConfig(fixture());
    appQueryClient.removeQueries({ queryKey: ["kk-model-capabilities"] });
});

afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    appQueryClient.removeQueries({ queryKey: ["kk-model-capabilities"] });
    useUserStore.getState().setUser(originalUser);
    useConfigStore.getState().replaceConfig(originalConfig);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
});

describe("KK documentation capability synchronization", () => {
    test("updates existing model capabilities and preserves model IDs, pricing and manual configuration", () => {
        const config = fixture();
        config.channels[0]!.models[0] = "VIDEO-V3";
        config.channels[0]!.modelCosts![0]!.model = "VIDEO-V3";
        const manual = config.channels[0]!.modelCosts![1];
        const channels = applyKKAPIModelCapabilities(config.channels, [catalog(), { ...catalog(), id: "new-unavailable-model" }]);
        expect(channels[0]!.models).toEqual(["VIDEO-V3", "manual-model"]);
        expect(channels[0]!.apiKey).toBe("private-key");
        expect(channels[0]!.modelCosts![0]).toMatchObject({ model: "VIDEO-V3", unitPriceMicrocredits: 127, capabilityConfig: { video: { duration: { max: 30 } } } });
        expect(channels[0]!.modelCosts![1]).toBe(manual);
        expect(applyKKAPIModelCapabilities(channels, [catalog()])).toBe(channels);
    });

    test("limits automatic updates to active personal KK channels", () => {
        const original = fixture().channels[0]!;
        const channels = [
            { ...original, scope: "system" as const },
            { ...original, enabled: false },
            { ...original, baseUrl: "https://other.example/v1" },
            { ...original, apiFormat: "gemini" as const },
        ];
        expect(applyKKAPIModelCapabilities(channels, [catalog()])).toBe(channels);
        expect(applyKKAPIModelCapabilities([original], [{ ...catalog(), configurationSource: undefined, configurationNotice: "incomplete" }])[0]).toBe(original);
    });

    test("coalesces concurrent refreshes and updates both the live UI and request snapshot", async () => {
        const get = spyOn(http, "get").mockResolvedValue({ models: [catalog()] });
        spies.push(get);
        const config = useConfigStore.getState().config;
        const [first, second] = await Promise.all([refreshKKAPIModelCapabilities(config), refreshKKAPIModelCapabilities(config)]);
        expect(get).toHaveBeenCalledTimes(1);
        expect(get.mock.calls[0]![0]).toBe("/ai/models/kk-capabilities");
        expect(first.channels[0]!.modelCosts![0]!.capabilityConfig!.video!.duration.max).toBe(30);
        expect(second).toEqual(first);
        expect(useConfigStore.getState().config.channels).toEqual(first.channels);
        expect(first.videoSeconds).toBe("20");
    });

    test("merges a delayed response with edits made during synchronization", async () => {
        let resolve!: (value: { models: ChannelModelCatalogItem[] }) => void;
        const get = spyOn(http, "get").mockImplementation(() => new Promise((done) => { resolve = done; }));
        spies.push(get);
        const pending = refreshKKAPIModelCapabilities();
        const current = useConfigStore.getState().config;
        useConfigStore.getState().updateConfig("channels", current.channels.map((channel) => ({ ...channel, apiKey: "new-private-key", modelCosts: channel.modelCosts!.map((cost) => ({ ...cost, unitPriceMicrocredits: 999 })) })));
        resolve({ models: [catalog()] });
        await pending;
        const updated = useConfigStore.getState().config.channels[0]!;
        expect(updated.apiKey).toBe("new-private-key");
        expect(updated.modelCosts![0]!.unitPriceMicrocredits).toBe(999);
        expect(updated.modelCosts![0]!.capabilityConfig!.video!.duration.max).toBe(30);
    });

    test("rejects an account change while a document request is in flight", async () => {
        let resolve!: (value: { models: ChannelModelCatalogItem[] }) => void;
        spies.push(spyOn(http, "get").mockImplementation(() => new Promise((done) => { resolve = done; })));
        const pending = refreshKKAPIModelCapabilities();
        useUserStore.getState().setUser({ ...useUserStore.getState().user!, id: "different-user" });
        const replacement = fixture();
        useConfigStore.getState().replaceConfig(replacement);
        resolve({ models: [catalog()] });
        await expect(pending).rejects.toThrow("账号已切换");
        expect(useConfigStore.getState().config).toBe(replacement);
    });

    test("checks current parameters before video validation and paid submission", async () => {
        const get = spyOn(http, "get").mockResolvedValue({ models: [catalog()] });
        const post = spyOn(http, "post").mockResolvedValue({ id: "fresh-task", status: "queued" });
        spies.push(get, post);
        const task = await createVideoGenerationTask(useConfigStore.getState().config, "video");
        expect(task.id).toBe("fresh-task");
        expect(get).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]![0]).toBe("/tasks");
        expect(post.mock.calls[0]![1]).toMatchObject({ input: { config: { videoSeconds: "20", capabilityConfig: { video: { duration: { max: 30 } } } } } });
    });

    test("surfaces document failure before submitting a new related task", async () => {
        const original = useConfigStore.getState().config;
        const get = spyOn(http, "get").mockRejectedValue(new Error("document unavailable"));
        const post = spyOn(http, "post");
        spies.push(get, post);
        await expect(submitBackendGenerationTask({ mode: "video", prompt: "video", config: original })).rejects.toThrow("document unavailable");
        expect(post).not.toHaveBeenCalled();
        expect(useConfigStore.getState().config).toBe(original);
    });

    test("uses current documentation when preparing creative Agent media for quoting", async () => {
        spies.push(spyOn(http, "get").mockResolvedValue({ models: [catalog()] }));
        const post = spyOn(http, "post");
        spies.push(post);
        const request = await prepareBackendGenerationTask({ mode: "video", prompt: "video", config: useConfigStore.getState().config });
        expect(request).toMatchObject({ input: { config: { capabilityConfig: { video: { duration: { max: 30 } } } } } });
        expect(post).not.toHaveBeenCalled();
    });

    test("allows an unrelated selected model to use its own channel while KK documentation is unavailable", async () => {
        const get = spyOn(http, "get").mockRejectedValue(new Error("document unavailable"));
        spies.push(get);
        const config = fixture();
        config.channels.push(createModelChannel({ id: "other", baseUrl: "https://other.example/v1", models: ["other-video"] }));
        expect(await refreshKKAPIModelConfig(config, "other::other-video")).toBe(config);
        expect(get).not.toHaveBeenCalled();
    });

    test("preserves cancellation while sharing a document read", async () => {
        let resolve!: (value: { models: ChannelModelCatalogItem[] }) => void;
        spies.push(spyOn(http, "get").mockImplementation(() => new Promise((done) => { resolve = done; })));
        const controller = new AbortController();
        const original = useConfigStore.getState().config;
        const pending = refreshKKAPIModelCapabilities(original, controller.signal);
        const shared = refreshKKAPIModelCapabilities(original);
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(useConfigStore.getState().config).toBe(original);
        resolve({ models: [catalog()] });
        expect((await shared).channels[0]!.modelCosts![0]!.capabilityConfig!.video!.duration.max).toBe(30);
    });
});
