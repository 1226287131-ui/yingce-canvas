import { applyKKAPIModelCapabilities, isKKAPIAutoSyncChannel, sanitizeChannelModelCatalogItem } from "@/lib/channel-model-catalog";
import { appQueryClient } from "@/lib/query-client";
import { getActiveUserScope } from "@/lib/user-scope";
import { runGenerationPreparation } from "@/lib/generation-preparation";
import { http } from "@/services/api/request";
import { resolveModelChannel, useConfigStore, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

export const KK_CAPABILITY_REFRESH_INTERVAL = 30_000;

export async function refreshKKAPIModelConfig(config: AiConfig, model: string = config.model, signal?: AbortSignal): Promise<AiConfig> {
    if ((config.taskWorkflowProvider || "model") !== "model" || !isKKAPIAutoSyncChannel(resolveModelChannel(config, model))) return config;
    return refreshKKAPIModelCapabilities(config, signal);
}

export async function refreshKKAPIModelCapabilities(config: AiConfig = useConfigStore.getState().config, signal?: AbortSignal): Promise<AiConfig> {
    signal?.throwIfAborted();
    const user = useUserStore.getState().user;
    if (!user || !config.channels.some(isKKAPIAutoSyncChannel)) return config;
    const scope = getActiveUserScope();
    const request = appQueryClient.fetchQuery({
        queryKey: ["kk-model-capabilities", user.id],
        // Coalesce nested image/video and task entry points within one submission.
        staleTime: 1_000,
        retry: false,
        queryFn: async ({ signal }) => {
            const result = await http.get<{ models: unknown[] }>("/ai/models/kk-capabilities", { signal, timeout: 12_000 });
            if (!Array.isArray(result.models) || !result.models.length) throw new Error("KK 模型参数响应无效，请稍后重试");
            const items = result.models.map(sanitizeChannelModelCatalogItem);
            if (items.some((item) => !item)) throw new Error("KK 模型参数响应无效，请稍后重试");
            return items.filter((item) => item !== null);
        },
    });
    // A caller can cancel its preparation while other callers finish the shared read.
    const catalog = await runGenerationPreparation(() => request, { signal, stage: "同步 KK 模型参数", timeoutMs: 12_000 });
    signal?.throwIfAborted();
    if (useUserStore.getState().user !== user || getActiveUserScope() !== scope) throw new Error("账号已切换，已停止更新模型参数");

    // Re-read the store after I/O so changes to credentials, prices or channels
    // during the request stay attached to the user's current configuration.
    const current = useConfigStore.getState().config;
    const channels = applyKKAPIModelCapabilities(current.channels, catalog);
    if (channels !== current.channels) useConfigStore.getState().updateConfig("channels", channels);
    const requestChannels = applyKKAPIModelCapabilities(config.channels, catalog);
    return requestChannels === config.channels ? config : { ...config, channels: requestChannels };
}
