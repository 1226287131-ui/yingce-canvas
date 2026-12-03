import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import axios from "axios";
import { ImageParameterFields } from "../src/components/image-parameter-fields";
import document from "../../backend/internal/app/testdata/kk_api_models.json";
import { isKKAPIBaseURL, KK_API_BASE_URL, mergeFetchedChannelModelCosts, sanitizeChannelModelCatalogItem, type ChannelModelCatalogItem } from "../src/lib/channel-model-catalog";
import { defaultModelCapabilityConfig, modelCapabilityConfigFor, videoDurationAllowed } from "../src/lib/model-capabilities";
import { imageParameterRequest } from "../src/lib/image-parameters";
import { resolveModelGenerationDefaults } from "../src/lib/model-selection";
import { assertVideoCapability } from "../src/services/api/video-validation";
import { createVideoGenerationTask } from "../src/services/api/video";
import { requestEdit, requestGeneration } from "../src/services/api/image";
import { resolveImageRequestSize } from "../src/services/api/image-validation";
import { http } from "../src/services/api/request";
import { createModelChannel, defaultConfig, encodeChannelModel, resolveModelRequestConfig } from "../src/stores/use-config-store";

const spies: { mockRestore(): void }[] = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

function videoCatalog(): ChannelModelCatalogItem {
    const capabilityConfig = defaultModelCapabilityConfig("kk-api-video", "video-v3");
    capabilityConfig.video!.duration = { selection: "range", min: 5, max: 30, step: 1, default: 5 };
    capabilityConfig.video!.resolutions = ["720p"];
    capabilityConfig.video!.defaultResolution = "720p";
    capabilityConfig.video!.references.maxTotalReferences = 30;
    capabilityConfig.video!.references.maxTotalVideoDurationSeconds = 15;
    capabilityConfig.video!.references.maxVideos = 10;
    return { id: "video-v3", modelType: "video", protocol: "kk-api-video", capabilityConfig, configurationSource: "kk-api" };
}

describe("KK API automatic model setup", () => {
    test("replaces old Seedream limits with documented GPT and Banana image controls", async () => {
        for (const name of ["gpt-image-2.6-sunburst", "Nano Banana 2", "Nano Banana Pro"]) {
            const entry = document.data.find((item) => item.model_name === name)!;
            const protocol = name.startsWith("gpt-") ? "openai-image" : "gemini-image";
            const capabilityConfig = defaultModelCapabilityConfig(protocol, name);
            const image = capabilityConfig.image!;
            const presets = entry.image_capabilities!.size_presets;
            const ratios = [...new Set(presets.map((p) => p.ratio))];
            const resolutions = [...new Set(presets.map((p) => p.resolution.toLowerCase()))];
            image.size = { parameter: "aspect_ratio", values: ratios, default: "1:1", allowCustom: false, defaultTier: "1k", presets: presets.map((p) => ({ tier: p.resolution.toLowerCase(), ratio: p.ratio, size: `${p.width}x${p.height}`, width: p.width, height: p.height })) };
            image.resolution = { supported: true, values: resolutions, default: "1k" };
            image.parameters = [
                { name: "size", label: "画幅比例", type: "string", binding: "aspectRatio", encoding: protocol === "openai-image" ? "pixels" : "ratio", values: ratios, default: "1:1" },
                { name: "imageResolution", label: "分辨率", type: "string", binding: "resolution", values: resolutions, default: "1k" },
            ];
            const item = sanitizeChannelModelCatalogItem({ id: name, modelType: "image", protocol, configurationSource: "kk-api", capabilityConfig })!;
            const channel = createModelChannel({ id: "kk-images", baseUrl: KK_API_BASE_URL, apiKey: "synthetic-key", models: [name], modelCosts: [{ model: name, capability: "image", protocol: "kk-api-seedream", billingMode: "fixed_request", unitPriceMicrocredits: 9, capabilityConfig: defaultModelCapabilityConfig("kk-api-seedream", name) }] });
            channel.modelCosts = mergeFetchedChannelModelCosts(channel, [item]);
            expect(channel.modelCosts[0]!.protocol).toBe(protocol);
            expect(channel.modelCosts[0]!.unitPriceMicrocredits).toBe(9);
            const config = { ...defaultConfig, channels: [channel], model: encodeChannelModel(channel.id, name), size: "16:9", imageResolution: "4k" };
            const profile = modelCapabilityConfigFor(config, config.model).image!;
            expect(profile.size.presets).toHaveLength(presets.length);
            expect(profile.size.values).toEqual(ratios);
            expect(profile.resolution.values).toEqual(["1k", "2k", "4k"]);
            expect(imageParameterRequest(profile, config, true)).toMatchObject({ size: "16:9", imageResolution: "4k" });
            for (const preset of presets) {
                expect(resolveImageRequestSize(profile, preset.resolution.toLowerCase(), preset.ratio)).toEqual(protocol === "openai-image" ? { parameter: "size", value: preset.request_size } : { parameter: "aspect_ratio", value: preset.ratio });
            }
            const markup = renderToStaticMarkup(createElement(ImageParameterFields, { profile, config, onChange: () => {} }));
            for (const ratio of ratios) expect(markup).toContain(`>${ratio}<`);
            expect(markup).toContain(">4K<");
            const response = protocol === "gemini-image" ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "aGVsbG8=" } }] } }] } : { data: [{ url: "https://cdn.example/out.png" }] };
            const send = spyOn(axios, "request").mockResolvedValue({ data: response });
            spies.push(send);
            try {
                await requestGeneration(config, "cup");
                await requestEdit(config, "cup", [{ id: "ref", name: "ref.png", dataUrl: "data:image/png;base64,aGVsbG8=" }]);
                for (const [request] of send.mock.calls) {
                    if (protocol === "gemini-image") {
                        const body = request!.data as { generationConfig: { imageConfig: { aspectRatio: string; imageSize: string } } };
                        expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: "16:9", imageSize: "4K" });
                        expect(new Headers(request!.headers as Record<string, string>).get("X-Canvas-Upstream-URL")).toBe(`https://api.kkone.vip/v1beta/models/${encodeURIComponent(name)}:generateContent`);
                    } else {
                        const body = request!.data;
                        const expectedSize = presets.find((p) => p.resolution === "4K" && p.ratio === "16:9")!.request_size;
                        expect(body instanceof FormData ? body.get("size") : body.size).toBe(expectedSize);
                    }
                }
                expect(send).toHaveBeenCalledTimes(2);
            } finally {
                send.mockRestore();
            }
        }
    });

    test("recognizes only the documented HTTPS gateway", () => {
        expect(isKKAPIBaseURL(KK_API_BASE_URL)).toBe(true);
        expect(isKKAPIBaseURL("https://API.KKONE.VIP/v1/")).toBe(true);
        for (const url of ["http://api.kkone.vip/v1", "https://other.test/v1", "https://api.kkone.vip.evil.test/v1", "https://api.kkone.vip/proxy", "https://api.kkone.vip/v1?key=x"]) expect(isKKAPIBaseURL(url)).toBe(false);
    });

    test("sanitizes full backend capabilities and reconfigures fetched KK models while preserving pricing", () => {
        const item = sanitizeChannelModelCatalogItem(videoCatalog())!;
        const channel = createModelChannel({ baseUrl: KK_API_BASE_URL, models: [item.id], modelCosts: [{ model: item.id, capability: "video", protocol: "legacy-canvas-video-v3", billingMode: "fixed_request", unitPriceMicrocredits: 9 }] });
        const [cost] = mergeFetchedChannelModelCosts(channel, [item]);
        expect(cost!.protocol).toBe("kk-api-video");
        expect(cost!.unitPriceMicrocredits).toBe(9);
        expect(cost!.capabilityConfig!.video!.duration.max).toBe(30);
        expect(cost!.capabilityConfig!.video!.references.maxTotalReferences).toBe(30);
        const profile = modelCapabilityConfigFor({ channels: [{ ...channel, modelCosts: [cost!] }] }, encodeChannelModel(channel.id, item.id)).video!;
        expect(profile.duration.max).toBe(30);
        expect(profile.references.maxTotalVideoDurationSeconds).toBe(15);
        expect(item.capabilityConfig!.video!.references.maxTotalReferences).toBe(30);
    });

    test("does not apply KK protocol IDs to unrelated gateways with the same model name", () => {
        const channel = createModelChannel({ baseUrl: "https://other.test/v1", models: ["video-v3"], modelCosts: [{ model: "video-v3", capability: "video", protocol: "manual-video", billingMode: "fixed_request", unitPriceMicrocredits: 0 }] });
        expect(mergeFetchedChannelModelCosts(channel, [videoCatalog()])[0]!.protocol).toBe("manual-video");
    });

    test("leaves unlisted SKUs available for manual setup and preserves existing manual configuration", () => {
        const existing = { model: "unlisted-sku", capability: "text" as const, protocol: "chat-completion", billingMode: "fixed_request" as const, unitPriceMicrocredits: 0 };
        const channel = createModelChannel({ baseUrl: KK_API_BASE_URL, models: ["unlisted-sku"], modelCosts: [existing] });
        const catalog = [{ id: "unlisted-sku", configurationNotice: "未收录" }, { id: "new-sku", configurationNotice: "未收录" }];
        expect(mergeFetchedChannelModelCosts(channel, catalog)).toEqual([existing]);
    });

    test("keeps discrete Muse durations and enforces combined video reference limits", () => {
        const profile = videoCatalog().capabilityConfig!.video!;
        profile.duration = { selection: "enum", values: [10, 20, 30, 40], default: 10 };
        expect(videoDurationAllowed(profile, 11)).toBe(false);
        expect(videoDurationAllowed(profile, 20)).toBe(true);
        profile.references.maxVideos = 3;
        const videos = ["first", "second"].map((id) => ({ id, name: `${id}.mp4`, type: "video/mp4", url: `https://cdn.example/${id}.mp4`, durationMs: 8000 }));
        expect(() => assertVideoCapability(profile, [], videos, [], "10")).toThrow("参考视频合计时长");
    });

    test("selects the imported model defaults when creating or switching a video node", () => {
        const item = videoCatalog();
        item.id = "muse（按秒计费）";
        item.capabilityConfig!.video!.duration = { selection: "enum", values: [10, 20, 30, 40], default: 10 };
        const channel = createModelChannel({ id: "kk", baseUrl: KK_API_BASE_URL, models: [item.id] });
        channel.modelCosts = mergeFetchedChannelModelCosts(channel, [item]);
        const config = { ...defaultConfig, channels: [channel] };
        const defaults = resolveModelGenerationDefaults(config, encodeChannelModel(channel.id, item.id), "video", {}, { videoSeconds: "5", vquality: "1080" });
        expect(defaults.videoSeconds).toBe("10");
        expect(defaults.vquality).toBe("720");
        expect(defaults.size).toBe(item.capabilityConfig!.video!.defaultRatio);
    });

    test("retains the exact Seedream model ID, resolution tier and tested 2K pixels", () => {
        const capabilityConfig = defaultModelCapabilityConfig("kk-api-seedream", "Seedream 5.5");
        capabilityConfig.image!.size = { parameter: "aspect_ratio", values: ["1:1", "16:9"], default: "1:1", allowCustom: false, defaultTier: "2k", presets: [{ tier: "2k", ratio: "1:1", size: "2048x2048", width: 2048, height: 2048 }, { tier: "2k", ratio: "16:9", size: "2560x1440", width: 2560, height: 1440 }, { tier: "1k", ratio: "1:1", size: "1024x1024", width: 1024, height: 1024 }, { tier: "1k", ratio: "16:9", size: "1424x800", width: 1424, height: 800 }] };
        capabilityConfig.image!.parameters = [{ name: "size", label: "尺寸", type: "string", binding: "aspectRatio", encoding: "pixels", values: ["1:1", "16:9"], default: "1:1" }, { name: "imageResolution", label: "分辨率", type: "string", binding: "resolution", values: ["1k", "2k"], default: "2k" }];
        capabilityConfig.image!.resolution = { supported: true, values: ["1k", "2k"], default: "2k" };
        const item: ChannelModelCatalogItem = { id: "Seedream 5.5", modelType: "image", protocol: "kk-api-seedream", configurationSource: "kk-api", capabilityConfig };
        const channel = createModelChannel({ id: "kk", baseUrl: KK_API_BASE_URL, apiKey: "synthetic-key", models: [item.id] });
        channel.modelCosts = mergeFetchedChannelModelCosts(channel, [item]);
        const config = { ...defaultConfig, channels: [channel], model: "kk::Seedream 5.5" };
        expect(resolveModelRequestConfig(config, config.model).model).toBe("Seedream 5.5");
        const profile = modelCapabilityConfigFor(config, config.model).image!;
        expect(profile.size.presets).toHaveLength(4);
        const defaults = resolveModelGenerationDefaults(config, config.model, "image");
        expect(defaults.size).toBe("1:1");
        expect(defaults.imageResolution).toBe("2k");
        expect(imageParameterRequest(profile, { size: "16:9", imageResolution: "2k" }, true)!.size).toBe("16:9");
        expect(imageParameterRequest(profile, { size: "2560x1440", imageResolution: "2k" }, true)!.size).toBe("16:9");
        expect(imageParameterRequest(profile, { size: "16:9", imageResolution: "1k" }, true)!.size).toBe("16:9");
    });

    test("submits KK videos through the authenticated backend task entry point", async () => {
        const item = videoCatalog();
        const channel = createModelChannel({ id: "kk", baseUrl: KK_API_BASE_URL, apiKey: "synthetic-key", models: [item.id] });
        channel.modelCosts = mergeFetchedChannelModelCosts(channel, [item]);
        const post = spyOn(http, "post").mockResolvedValue({ id: "kk-task", status: "queued" });
        spies.push(post);
        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: () => true } });
        try {
            const task = await createVideoGenerationTask({ ...defaultConfig, channels: [channel], model: "kk::video-v3", videoSeconds: "5" }, "clip");
            expect(task).toEqual({ id: "kk-task", provider: "backend", model: "kk::video-v3" });
            expect(post).toHaveBeenCalledTimes(1);
            const [url, input] = post.mock.calls[0]!;
            expect(url).toBe("/tasks");
            expect((input as { input: { config: { interfaceType: string } } }).input.config.interfaceType).toBe("kk-api-video");
        } finally {
            if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
            else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("submits Seedream generation and reference edits through backend tasks", async () => {
        const capabilityConfig = defaultModelCapabilityConfig("kk-api-seedream", "Seedream 5.5");
        capabilityConfig.image!.references.maxImages = 10;
        const item: ChannelModelCatalogItem = { id: "Seedream 5.5", modelType: "image", protocol: "kk-api-seedream", configurationSource: "kk-api", capabilityConfig };
        const channel = createModelChannel({ id: "kk", baseUrl: KK_API_BASE_URL, apiKey: "synthetic-key", models: [item.id] });
        channel.modelCosts = mergeFetchedChannelModelCosts(channel, [item]);
        const config = { ...defaultConfig, channels: [channel], model: "kk::Seedream 5.5" };
        const images = [{ dataUrl: "", storageKey: "resource:result", width: 2048, height: 2048 }];
        const post = spyOn(http, "post").mockResolvedValue({ id: "kk-image-task", status: "queued" });
        const get = spyOn(http, "get").mockResolvedValue({ id: "kk-image-task", status: "succeeded", resultJson: JSON.stringify({ images }) });
        spies.push(post, get);
        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: () => true } });
        try {
            expect(await requestGeneration(config, "cup")).toEqual(images);
            const reference = { id: "ref", name: "ref.png", type: "image/png", dataUrl: "", url: "https://cdn.example/ref.png" };
            expect(await requestEdit(config, "change color", [reference])).toEqual(images);
            expect(post).toHaveBeenCalledTimes(2);
            expect(get).toHaveBeenCalledTimes(2);
            const [url, input] = post.mock.calls[1]!;
            expect(url).toBe("/tasks");
            const taskInput = (input as { input: { config: { interfaceType: string }; referenceImages: { url?: string }[] } }).input;
            expect(taskInput.config.interfaceType).toBe("kk-api-seedream");
            expect(taskInput.referenceImages[0]!.url).toBe(reference.url);
        } finally {
            if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
            else Reflect.deleteProperty(globalThis, "window");
        }
    });
});
