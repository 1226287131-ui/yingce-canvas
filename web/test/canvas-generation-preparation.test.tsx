import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasNodeData, CanvasConnection } from "../src/types/canvas";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { useConfigStore, defaultConfig, createModelChannel, encodeChannelModel } = await import("../src/stores/use-config-store");
const context = await import("../src/components/canvas/canvas-node-generation");
const textExecution = await import("../src/pages/canvas/canvas-text-generation-executor");
const { skillRuntime } = await import("../src/services/skill-runtime");
const { useCanvasGenerationExecutor } = await import("../src/pages/canvas/use-canvas-generation-executor");
const { createCanvasStateWriter } = await import("../src/lib/canvas/canvas-editor-state");
const { CanvasNodeType } = await import("../src/types/canvas");
const { runGenerationPreparation } = await import("../src/lib/generation-preparation");
const submission = await import("../src/lib/canvas/canvas-generation-submission");
const errorMessage = mock(() => {});
const confirm = mock((options: { onCancel: () => void }) => {
    options.onCancel();
});
const appSpy = spyOn(App, "useApp").mockReturnValue({ message: { error: errorMessage, info: mock(() => {}) }, modal: { confirm } } as unknown as ReturnType<typeof App.useApp>);
const configBefore = useConfigStore.getState().config;
const disposers: (() => Promise<void>)[] = [];
const spies: { mockRestore(): void }[] = [];
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((yes) => {
        resolve = yes;
    });
    return { promise, resolve };
}
const flush = async () => {
    for (let index = 0; index < 30; index++) await Promise.resolve();
};

async function fixture(maxImages = 8, content = "") {
    const channel = createModelChannel({
        id: "vision",
        name: "Vision",
        scope: "system",
        baseUrl: "https://example.com/v1",
        interfaceType: "openai-chat",
        models: ["vision-test"],
        modelCosts: [
            {
                model: "vision-test",
                capability: "text",
                protocol: "openai-chat",
                billingMode: "fixed_request",
                unitPriceMicrocredits: 1,
                capabilityConfig: { version: 1, text: { contextWindowTokens: 128000, maxOutputTokens: 8192, references: { maxImages, maxImageBytes: 20_000_000, maxVideos: 0, maxVideoBytes: 0, promptMaxChars: 100000 } } },
            },
        ],
    });
    const model = encodeChannelModel(channel.id, "vision-test");
    useConfigStore.setState({ config: { ...defaultConfig, channels: [channel], model, textModel: model, models: [model], textModels: [model] } });
    const nodes = {
        current: [
            { id: "image", type: CanvasNodeType.Image, title: "Reference", width: 200, height: 120, position: { x: 0, y: 0 }, metadata: { content: "https://example.com/ref.png", storageKey: "resource:reference", status: "success" } },
            { id: "text", type: CanvasNodeType.Text, title: "Note", width: 240, height: 180, position: { x: 300, y: 0 }, metadata: { content, model, status: "idle" } },
        ] as CanvasNodeData[],
    };
    const connections = { current: [{ id: "connection", fromNodeId: "image", toNodeId: "text" }] as CanvasConnection[] };
    let api!: ReturnType<typeof useCanvasGenerationExecutor>;
    const running = { current: null as string | null };
    const finish = mock(() => {});
    const execute = spyOn(textExecution, "executeTextGeneration").mockImplementation(async () => {});
    spies.push(execute);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const client = new QueryClient();
    function Harness() {
        api = useCanvasGenerationExecutor({
            projectId: "canvas",
            addedSkills: [],
            assets: [],
            nodesRef: nodes,
            connectionsRef: connections,
            setNodes: createCanvasStateWriter(nodes, () => {}),
            setConnections: createCanvasStateWriter(connections, () => {}),
            setSelectedNodeIds: mock(() => {}),
            setSelectedConnectionId: mock(() => {}),
            setDialogNodeId: mock(() => {}),
            setRunningNodeId: createCanvasStateWriter(running, () => {}),
            startGenerationRequest: (_target, _origin, _running, controller) => controller || new AbortController(),
            finishGenerationRequest: finish,
            bindGenerationTask: mock(() => {}),
            applyGenerationTaskResult: mock(async () => {}),
        });
        return null;
    }
    await act(async () =>
        root.render(
            <QueryClientProvider client={client}>
                <Harness />
            </QueryClientProvider>,
        ),
    );
    disposers.push(async () => {
        await act(async () => root.unmount());
        client.clear();
        host.remove();
    });
    return { nodes, running, finish, execute, run: (prompt = "反推图片提示词", controller?: AbortController) => api("text", "text", prompt, { controller }) };
}

afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
    for (const spy of spies.splice(0).reverse()) spy.mockRestore();
    errorMessage.mockClear();
    confirm.mockClear();
});
afterAll(() => {
    appSpy.mockRestore();
    useConfigStore.setState({ config: configBefore });
    dom.happyDOM.abort();
    for (const [key, value] of originals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

test("image-to-text preparation failure ends loading and records the reason on the node", async () => {
    const view = await fixture();
    spies.push(spyOn(context, "hydrateNodeGenerationContext").mockRejectedValue(new Error("参考图片无法读取")));
    await view.run();
    expect(view.nodes.current[1].metadata?.status).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("参考图片无法读取");
    expect(view.execute).not.toHaveBeenCalled();
    expect(view.finish).toHaveBeenCalledTimes(1);
    expect(view.running.current).toBeNull();
});

test("an incompatible model reports its image limit instead of leaving a creating spinner", async () => {
    const view = await fixture(0);
    await view.run();
    expect(view.nodes.current[1].metadata?.status).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("0 张参考图");
    expect(view.execute).not.toHaveBeenCalled();
    expect(view.finish).toHaveBeenCalledTimes(1);
});

test("skill preparation errors use the same node cleanup", async () => {
    const view = await fixture();
    spies.push(spyOn(skillRuntime, "prepare").mockRejectedValue(new Error("技能上下文加载失败")));
    await view.run();
    expect(view.nodes.current[1].metadata?.status).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("技能上下文加载失败");
    expect(view.execute).not.toHaveBeenCalled();
});

test("cancelled preparation settles immediately and late media cannot submit a task", async () => {
    const view = await fixture();
    const gate = deferred<Awaited<ReturnType<typeof context.hydrateNodeGenerationContext>>>();
    spies.push(spyOn(context, "hydrateNodeGenerationContext").mockImplementation(() => gate.promise));
    const controller = new AbortController();
    const pending = view.run(undefined, controller);
    await flush();
    expect(view.nodes.current[1].metadata?.status).toBe("loading");
    expect(view.nodes.current[1].metadata?.taskStage).toBe("正在准备参考素材");
    controller.abort();
    await pending;
    expect(view.nodes.current[1].metadata?.status).toBe("idle");
    expect(view.running.current).toBeNull();
    gate.resolve({} as Awaited<ReturnType<typeof context.hydrateNodeGenerationContext>>);
    await flush();
    expect(view.execute).not.toHaveBeenCalled();
    expect(errorMessage).not.toHaveBeenCalled();
});

test("a preparation timeout ends the real hook and a late result does not resume generation", async () => {
    const view = await fixture();
    const gate = deferred<Awaited<ReturnType<typeof context.hydrateNodeGenerationContext>>>();
    spies.push(spyOn(context, "hydrateNodeGenerationContext").mockImplementation(() => gate.promise));
    const schedule = globalThis.setTimeout;
    spies.push(spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, delay?: number) => schedule(fn, delay === 60_000 ? 5 : delay)) as typeof setTimeout));
    await view.run();
    expect(view.nodes.current[1].metadata?.status).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("准备参考素材超时");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("尚未提交");
    gate.resolve({} as Awaited<ReturnType<typeof context.hydrateNodeGenerationContext>>);
    await flush();
    expect(view.execute).not.toHaveBeenCalled();
    expect(view.finish).toHaveBeenCalledTimes(1);
});

test("existing text results survive a preparation error", async () => {
    const view = await fixture(8, "已有的反推结果");
    spies.push(spyOn(context, "hydrateNodeGenerationContext").mockRejectedValue(new Error("读取失败")));
    await view.run();
    expect(view.nodes.current[1].metadata?.content).toBe("已有的反推结果");
    expect(view.nodes.current[1].metadata?.status).toBe("idle");
    expect(errorMessage).toHaveBeenCalledTimes(1);
});

test("declining a duplicate submission restores an unsubmitted node", async () => {
    const view = await fixture();
    view.nodes.current[1].metadata!.lastGenerationRequestFingerprint = "same-request";
    spies.push(spyOn(submission, "canvasGenerationRequestFingerprint").mockReturnValue("same-request"));
    await view.run();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(view.nodes.current[1].metadata?.status).toBe("idle");
    expect(view.nodes.current[1].metadata?.taskStage).toBeUndefined();
    expect(view.execute).not.toHaveBeenCalled();
    expect(view.finish).toHaveBeenCalledTimes(1);
});

test("an empty prepared prompt shows an error rather than leaving loading active", async () => {
    const view = await fixture();
    const prepare = skillRuntime.prepare.bind(skillRuntime);
    spies.push(spyOn(skillRuntime, "prepare").mockImplementation(async (input) => ({ ...await prepare(input), prompt: "" })));
    await view.run();
    expect(view.nodes.current[1].metadata?.status).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toContain("请输入生成提示词");
    expect(view.execute).not.toHaveBeenCalled();
});

test("cancelling after task binding keeps the accepted task available for observation", async () => {
    const view = await fixture();
    view.execute.mockImplementation(async () => {
        view.nodes.current[1].metadata = { ...view.nodes.current[1].metadata, taskId: "accepted-task", taskStatus: "queued" };
        throw new DOMException("Aborted", "AbortError");
    });
    await view.run();
    expect(view.nodes.current[1].metadata?.taskId).toBe("accepted-task");
    expect(view.nodes.current[1].metadata?.status).toBe("loading");
    expect(errorMessage).not.toHaveBeenCalled();
});

test("resource-backed images reach text execution without fetching their full bytes", async () => {
    const view = await fixture();
    const fetchSpy = spyOn(globalThis, "fetch");
    spies.push(fetchSpy);
    await view.run();
    expect(view.execute).toHaveBeenCalledTimes(1);
    expect(view.execute.mock.calls[0][0].generationContext.referenceImages[0].storageKey).toBe("resource:reference");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(view.finish).toHaveBeenCalledTimes(1);
    expect(view.nodes.current[1].metadata?.taskStage).toBe("正在提交生成任务");
});

test("preparation timeout aborts its IO signal without cancelling the whole generation controller", async () => {
    const controller = new AbortController();
    let ioSignal!: AbortSignal;
    await expect(
        runGenerationPreparation(
            (signal) => {
                ioSignal = signal;
                return new Promise(() => {});
            },
            { signal: controller.signal, stage: "保存参考素材", timeoutMs: 5 },
        ),
    ).rejects.toThrow("保存参考素材超时");
    expect(ioSignal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
});
